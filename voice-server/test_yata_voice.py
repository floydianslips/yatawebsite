"""Tests for yata_voice.py. Standard library only:

    python3 voice-server/test_yata_voice.py
"""

import hashlib
import http.client
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import yata_voice as yv  # noqa: E402


def frame(kbps=64, rate=48000, mono=True):
    """One MPEG-1 layer III frame of silence-shaped bytes."""
    br_index = yv._BITRATES[1].index(kbps)
    sr_index = yv._RATES[3].index(rate)
    h = (0x7FF << 21) | (3 << 19) | (1 << 17) | (1 << 16) | (br_index << 12) | (sr_index << 10)
    h |= (3 if mono else 0) << 6
    size = 144 * kbps * 1000 // rate
    return h.to_bytes(4, "big") + b"\x00" * (size - 4)


def clip(seconds=5.0, **kw):
    n = int(seconds / (1152 / kw.get("rate", 48000)))
    return frame(**kw) * n


class Store(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        yv.ROOT = Path(self.tmp.name) / "voice"
        yv.LEDGER = Path(self.tmp.name) / "sats.json"
        yv.ensure_dirs()

    def tearDown(self):
        self.tmp.cleanup()

    def ledger(self, messages):
        rows = [{"message": m, "total_sats": 1000, "sender_name": "Sam"} for m in messages]
        yv.LEDGER.write_text(json.dumps({"rows": rows}))


class Mp3Check(Store):
    def test_a_three_minute_64k_mono_clip_passes(self):
        info = yv.mp3_info(clip(180))
        self.assertAlmostEqual(info["seconds"], 180, delta=0.05)
        self.assertLess(len(clip(180)), 1_500_000)

    def test_longer_than_the_limit_is_refused(self):
        with self.assertRaises(ValueError):
            yv.mp3_info(clip(185))

    def test_stereo_and_higher_bitrates_are_refused(self):
        with self.assertRaises(ValueError):
            yv.mp3_info(clip(3, mono=False))
        with self.assertRaises(ValueError):
            yv.mp3_info(clip(3, kbps=128))

    def test_other_files_are_refused(self):
        for junk in (b"", b"\x89PNG\r\n\x1a\n" + b"\x00" * 500, b"hello world" * 100, clip(3) + b"trailing junk!"):
            with self.assertRaises(ValueError):
                yv.mp3_info(junk)

    def test_id3_tags_are_allowed(self):
        id3v2 = b"ID3\x04\x00\x00" + bytes([0, 0, 0, 10]) + b"\x00" * 10
        id3v1 = b"TAG" + b"\x00" * 125
        self.assertGreater(yv.mp3_info(id3v2 + clip(2) + id3v1)["frames"], 0)


class Queue(Store):
    def test_an_upload_waits_in_pending_and_is_not_public(self):
        data = clip(4)
        status, body = yv.store_upload(data)
        sha = hashlib.sha256(data).hexdigest()
        self.assertEqual(status, 201)
        self.assertEqual(body["url"], f"https://voice.youarethealgo.com/{sha}.mp3")
        self.assertEqual(yv.state_of(sha), "pending")
        self.assertFalse((yv.ROOT / "approved" / f"{sha}.mp3").exists())
        self.assertEqual(os.stat(yv.ROOT / "pending").st_mode & 0o777, 0o700)

    def test_a_wrong_claimed_hash_is_refused(self):
        status, _ = yv.store_upload(clip(2), "0" * 64)
        self.assertEqual(status, 400)

    def test_the_same_bytes_twice_is_one_clip(self):
        data = clip(2)
        self.assertEqual(yv.store_upload(data)[0], 201)
        status, body = yv.store_upload(data)
        self.assertEqual((status, body["status"]), (200, "pending"))

    def test_approve_publishes_and_delete_leaves_a_tombstone(self):
        data = clip(2)
        sha = yv.store_upload(data)[1]["sha256"]
        self.assertTrue(yv.approve(sha))
        self.assertEqual(yv.state_of(sha), "approved")
        self.assertEqual(os.stat(yv.ROOT / "approved" / f"{sha}.mp3").st_mode & 0o777, 0o644)
        self.assertTrue(yv.delete(sha))
        self.assertEqual(yv.state_of(sha), "removed")
        self.assertFalse(any((yv.ROOT / d / f"{sha}.mp3").exists() for d in ("pending", "approved")))
        # The same bytes cannot come back.
        self.assertEqual(yv.store_upload(data)[0], 410)
        self.assertFalse(yv.approve(sha))

    def test_the_pending_cap_refuses_new_uploads(self):
        old = yv.PENDING_CAP_BYTES
        yv.PENDING_CAP_BYTES = len(clip(2)) + 10
        try:
            self.assertEqual(yv.store_upload(clip(2))[0], 201)
            self.assertEqual(yv.store_upload(clip(3))[0], 507)
        finally:
            yv.PENDING_CAP_BYTES = old

    def test_purge_deletes_only_old_unpaid_uploads(self):
        paid = yv.store_upload(clip(2))[1]["sha256"]
        unpaid = yv.store_upload(clip(3))[1]["sha256"]
        fresh = yv.store_upload(clip(4))[1]["sha256"]
        old = time.time() - 8 * 86400
        for sha in (paid, unpaid):
            meta = yv.ROOT / "pending" / f"{sha}.json"
            m = json.loads(meta.read_text())
            m["uploaded_at"] = int(old)
            meta.write_text(json.dumps(m))
        self.ledger([f"great show\\nhttps://voice.youarethealgo.com/{paid}.mp3"])
        self.assertEqual(yv.purge(), [unpaid])
        self.assertEqual(yv.state_of(paid), "pending")
        self.assertEqual(yv.state_of(fresh), "pending")
        self.assertIsNone(yv.state_of(unpaid))   # no tombstone: its link was never published

    def test_the_voost_code_in_a_message_names_its_clip(self):
        paid = yv.store_upload(clip(2))[1]["sha256"]
        unpaid = yv.store_upload(clip(3))[1]["sha256"]
        self.ledger([f"great show\\n🎤 Voost! Listen to the next YATA episode to hear nostr:npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj play it. (clip {paid[:12]})"])
        known = yv.ledger_by_hash()
        self.assertIn(paid, known)
        self.assertNotIn(unpaid, known)
        old = time.time() + 8 * 86400
        self.assertEqual(yv.purge(now=old), [unpaid])

    def test_purge_keeps_everything_without_a_ledger(self):
        sha = yv.store_upload(clip(2))[1]["sha256"]
        meta = yv.ROOT / "pending" / f"{sha}.json"
        meta.write_text(json.dumps({"uploaded_at": 0, "bytes": 1}))
        self.assertEqual(yv.purge(), [])
        self.assertEqual(yv.state_of(sha), "pending")

    def test_rate_limit(self):
        now = 1_000_000
        results = [yv.rate_ok("1.2.3.4", now + i) for i in range(yv.UPLOADS_PER_HOUR + 1)]
        self.assertEqual(results.count(False), 1)
        self.assertTrue(yv.rate_ok("1.2.3.4", now + 3601 + yv.UPLOADS_PER_HOUR))
        self.assertTrue(yv.rate_ok("5.6.7.8", now))


class Http(Store):
    def setUp(self):
        super().setUp()
        yv._rate.clear()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), yv.Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        super().tearDown()

    def req(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r, data

    def test_upload_then_the_link_says_awaiting_review_until_approved(self):
        data = clip(3)
        sha = hashlib.sha256(data).hexdigest()
        r, body = self.req("PUT", "/upload", data, {"Content-Type": "audio/mpeg", "X-SHA-256": sha,
                                                    "Origin": "https://youarethealgo.com"})
        self.assertEqual(r.status, 201)
        self.assertEqual(r.getheader("Access-Control-Allow-Origin"), "https://youarethealgo.com")
        self.assertEqual(json.loads(body)["sha256"], sha)
        r, _ = self.req("GET", f"/{sha}.mp3")
        self.assertEqual(r.status, 404)
        self.assertEqual(r.getheader("Access-Control-Allow-Origin"), "*")
        yv.delete(sha)
        r, _ = self.req("HEAD", f"/{sha}.mp3")
        self.assertEqual(r.status, 410)

    def test_other_origins_get_no_cors(self):
        r, _ = self.req("OPTIONS", "/upload", headers={"Origin": "https://evil.test"})
        self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
        r, _ = self.req("OPTIONS", "/upload", headers={"Origin": "https://youarethealgo.com"})
        self.assertEqual(r.getheader("Access-Control-Allow-Origin"), "https://youarethealgo.com")
        self.assertIn("X-SHA-256", r.getheader("Access-Control-Allow-Headers"))

    def test_junk_and_oversize_uploads_are_refused_with_a_reason(self):
        r, _ = self.req("PUT", "/upload", b"<html>not audio</html>")
        self.assertEqual(r.status, 415)
        self.assertIn("not a voice clip", r.getheader("X-Reason"))
        # Refused on the header alone, before the body is read.
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.putrequest("PUT", "/upload")
        c.putheader("Content-Length", str(yv.MAX_BYTES + 1))
        c.endheaders()
        r = c.getresponse()
        self.assertEqual(r.status, 413)
        c.close()

    def test_the_review_pages_need_caddys_mark_and_their_own_origin(self):
        sha = yv.store_upload(clip(2))[1]["sha256"]
        r, _ = self.req("GET", "/review")
        self.assertEqual(r.status, 403)
        r, page = self.req("GET", "/review", headers={yv.REVIEW_HEADER: "1"})
        self.assertEqual(r.status, 200)
        self.assertIn(sha[:12].encode(), page)
        r, _ = self.req("GET", f"/review/clip/{sha}.mp3", headers={yv.REVIEW_HEADER: "1"})
        self.assertEqual(r.status, 200)
        r, _ = self.req("POST", f"/review/approve/{sha}", b"", {yv.REVIEW_HEADER: "1", "Origin": "https://evil.test"})
        self.assertEqual(r.status, 403)
        self.assertEqual(yv.state_of(sha), "pending")
        r, _ = self.req("POST", f"/review/approve/{sha}", b"", {yv.REVIEW_HEADER: "1", "Origin": yv.PUBLIC_BASE})
        self.assertEqual(r.status, 303)
        self.assertEqual(yv.state_of(sha), "approved")

    def test_the_review_page_escapes_the_ledger(self):
        sha = yv.store_upload(clip(2))[1]["sha256"]
        self.ledger([f"<script>alert(1)</script> https://voice.youarethealgo.com/{sha}.mp3"])
        page = yv.review_page()
        self.assertNotIn("<script>alert", page)
        self.assertIn("&lt;script&gt;", page)

    def test_the_rate_limit_answers_429(self):
        old = yv.UPLOADS_PER_HOUR
        yv.UPLOADS_PER_HOUR = 1
        try:
            self.assertEqual(self.req("PUT", "/upload", clip(2), {"X-Real-IP": "9.9.9.9"})[0].status, 201)
            self.assertEqual(self.req("PUT", "/upload", clip(3), {"X-Real-IP": "9.9.9.9"})[0].status, 429)
        finally:
            yv.UPLOADS_PER_HOUR = old


class Alert(Store):
    ENV = {"VOICE_ALERT_TO": "josh@example.test", "VOICE_SMTP_HOST": "smtp.example.test",
           "VOICE_ALERT_DELAY_SECONDS": "0.2", "VOICE_ALERT_MIN_SECONDS": "600"}

    def setUp(self):
        super().setUp()
        self.sent = []
        self.saved_env = {k: os.environ.get(k) for k in self.ENV}
        self.saved_sender = yv.alert_sender
        yv.alert_sender = lambda cfg, msg: self.sent.append(msg)
        yv._alert.update(timer=None, last_sent=0.0)

    def tearDown(self):
        yv.alert_sender = self.saved_sender
        for k, v in self.saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        t = yv._alert["timer"]
        if t:
            t.cancel()
        super().tearDown()

    def test_no_alert_without_configuration(self):
        for k in self.ENV:
            os.environ.pop(k, None)
        yv.store_upload(clip(2))
        time.sleep(0.4)
        self.assertEqual(self.sent, [])
        self.assertIsNone(yv._alert["timer"])

    def test_uploads_close_together_share_one_email_with_no_listener_data(self):
        os.environ.update(self.ENV)
        yv.store_upload(clip(2))
        yv.store_upload(clip(3))
        time.sleep(0.5)
        self.assertEqual(len(self.sent), 1)
        msg = self.sent[0]
        self.assertIn("2 voice boosts are waiting", msg["Subject"])
        body = msg.get_content()
        self.assertIn("https://voice.youarethealgo.com/review", body)
        self.assertNotIn(".mp3", body)

    def test_the_next_alert_waits_for_the_minimum_gap(self):
        os.environ.update(self.ENV)
        yv._alert["last_sent"] = time.time()
        yv.store_upload(clip(2))
        time.sleep(0.4)
        self.assertEqual(self.sent, [])
        self.assertGreater(yv._alert["timer"].interval, 500)

    def test_a_failed_send_never_fails_the_upload(self):
        os.environ.update(self.ENV)
        def boom(cfg, msg):
            raise OSError("smtp down")
        yv.alert_sender = boom
        self.assertEqual(yv.store_upload(clip(2))[0], 201)
        time.sleep(0.4)


if __name__ == "__main__":
    unittest.main(verbosity=1)

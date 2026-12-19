#!/usr/bin/env python3
"""YATA voice boosts: the upload service and the approval queue.

Runs on the show's VPS behind Caddy at voice.youarethealgo.com (see
README.md beside this file). Python standard library only.

The boost forms on youarethealgo.com record a clip, encode it to a 64 kbps
mono MP3 in the browser and PUT it to /upload before any payment; the
clip's link (https://voice.youarethealgo.com/<sha256>.mp3) then rides in the
boost message. Things that fail silently if missed:

- NOTHING IS SERVED UNTIL JOSH APPROVES IT. An upload lands in pending/.
  Caddy serves approved/ only; every other <sha256>.mp3 reaches this
  service, which answers 404 (still in review, or never uploaded) or 410
  (deleted: a tombstone in removed/). The site's player reads that status
  and says "awaiting review" or "removed" (assets/js/voice-player.js).
- A CLIP IS NAMED BY THE SHA-256 OF ITS BYTES, computed here. The browser
  sends the hash it computed (X-SHA-256) and a mismatch is refused, so the
  link in a payment always names exactly the bytes that were reviewed.
- ONLY A SHORT MONO MP3 IS KEPT. Every frame is walked (`mp3_info`): MPEG
  audio layer III, one channel, at most 64 kbps, at most MAX_SECONDS. That
  bounds a clip near 1.45 MB, and anything that is not such a file (an
  image, a video, a long stereo track) is refused before it touches disk.
- A deleted clip cannot come back: its tombstone refuses the same bytes.
- The review pages answer only requests Caddy marked as authenticated
  (X-Voice-Review, set by the basic_auth block and stripped everywhere
  else), and their POSTs only from the review page's own origin.
- Unpaid uploads (pending, older than PURGE_DAYS, and named by no ledger
  row) are deleted by `purge`, run daily by a systemd timer. A pending clip
  the ledger knows is kept until Josh decides.

Commands:
    yata_voice.py serve            run the HTTP service (systemd runs this)
    yata_voice.py list             pending and approved clips, with their boosts
    yata_voice.py approve <hash>   make a clip public
    yata_voice.py delete <hash>    delete a clip for good (pending or approved)
    yata_voice.py purge            delete unpaid uploads older than PURGE_DAYS
    yata_voice.py test-alert       send one alert email now (checks the SMTP login)

Email alert: when VOICE_ALERT_TO and VOICE_SMTP_HOST are set (the unit reads
/etc/yata-voice/alert.env), a new upload sends Josh an email saying how many
clips wait and linking the review page. No clip, message or address of the
listener is in it. Uploads close together share one email: at most one per
VOICE_ALERT_MIN_SECONDS (default 600), sent VOICE_ALERT_DELAY_SECONDS (60)
after the first. A failed send is logged and never fails the upload.
"""

import hashlib
import html
import json
import os
import re
import smtplib
import ssl
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from email.message import EmailMessage
from urllib.parse import urlsplit

# ── Configuration (environment, with the VPS defaults) ─────────────────
ROOT = Path(os.environ.get("VOICE_ROOT", "/srv/yata-voice"))
LEDGER = Path(os.environ.get("VOICE_LEDGER", "/srv/yata-data/sats.json"))
PUBLIC_BASE = os.environ.get("VOICE_PUBLIC_BASE", "https://voice.youarethealgo.com").rstrip("/")
BIND = os.environ.get("VOICE_BIND", "127.0.0.1:8787")
MAX_BYTES = int(os.environ.get("VOICE_MAX_BYTES", str(2_000_000)))
# The widget's VOICE_MAX_SECONDS (180) plus its one second of slack.
MAX_SECONDS = float(os.environ.get("VOICE_MAX_SECONDS", "181"))
MIN_SECONDS = 0.5
MAX_KBPS = 64
UPLOADS_PER_HOUR = int(os.environ.get("VOICE_UPLOADS_PER_HOUR", "10"))
PENDING_CAP_BYTES = int(os.environ.get("VOICE_PENDING_CAP_BYTES", str(500 * 1024 * 1024)))
PURGE_DAYS = float(os.environ.get("VOICE_PURGE_DAYS", "7"))
# Browsers may PUT from the site, its Cloudflare previews (the Pages project
# is assumed to be `yata`; set VOICE_ALLOWED_ORIGIN_RE if not) and localhost. CORS is not a lock
# (curl ignores it); the limits and the approval queue are.
ALLOWED_ORIGIN_RE = re.compile(os.environ.get(
    "VOICE_ALLOWED_ORIGIN_RE",
    r"^https://(www\.)?youarethealgo\.com$|^https://([a-z0-9-]+\.)?yata\.pages\.dev$|^http://localhost(:\d+)?$",
))
REVIEW_HEADER = "X-Voice-Review"

HASH_RE = re.compile(r"^[0-9a-f]{64}$")
CLIP_PATH_RE = re.compile(r"^/([0-9a-f]{64})\.mp3$")


def dirs():
    return ROOT / "pending", ROOT / "approved", ROOT / "removed"


def ensure_dirs():
    pending, approved, removed = dirs()
    for d, mode in ((pending, 0o700), (approved, 0o755), (removed, 0o700)):
        d.mkdir(parents=True, exist_ok=True)
        os.chmod(d, mode)


def clip_url(sha):
    return f"{PUBLIC_BASE}/{sha}.mp3"


# ── The MP3 check ─────────────────────────────────────────────────────
_BITRATES = {  # kbps, layer III
    1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],    # MPEG-1
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],        # MPEG-2 / 2.5
}
_RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def _id3v2_length(data):
    if len(data) >= 10 and data[:3] == b"ID3":
        size = 0
        for b in data[6:10]:
            size = (size << 7) | (b & 0x7F)
        footer = 10 if data[5] & 0x10 else 0
        return 10 + size + footer
    return 0


def mp3_info(data):
    """{seconds, frames, kbps_max} for a mono layer III MP3, or raises ValueError.

    Walks every frame from the first. A trailing ID3v1 tag (128 bytes) is
    allowed; any other byte that is not a frame is a refusal."""
    pos = _id3v2_length(data)
    end = len(data)
    if end - pos >= 128 and data[end - 128:end - 125] == b"TAG":
        end -= 128
    frames = 0
    seconds = 0.0
    kbps_max = 0
    while pos < end:
        if end - pos < 4:
            raise ValueError("the file ends inside a frame header")
        h = int.from_bytes(data[pos:pos + 4], "big")
        if (h >> 21) & 0x7FF != 0x7FF:
            raise ValueError("not an MP3 frame")
        version = (h >> 19) & 0x3       # 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
        layer = (h >> 17) & 0x3         # 1 = layer III
        br_index = (h >> 12) & 0xF
        sr_index = (h >> 10) & 0x3
        padding = (h >> 9) & 0x1
        channel_mode = (h >> 6) & 0x3   # 3 = mono
        if version == 1 or layer != 1 or br_index in (0, 15) or sr_index == 3:
            raise ValueError("not an MPEG layer III frame")
        if channel_mode != 3:
            raise ValueError("not mono")
        kbps = _BITRATES[1 if version == 3 else 2][br_index]
        rate = _RATES[version][sr_index]
        if kbps > MAX_KBPS:
            raise ValueError(f"{kbps} kbps is over {MAX_KBPS}")
        samples = 1152 if version == 3 else 576
        size = (144 if version == 3 else 72) * kbps * 1000 // rate + padding
        if size < 4 or pos + size > end:
            raise ValueError("the file ends inside a frame")
        pos += size
        frames += 1
        seconds += samples / rate
        kbps_max = max(kbps_max, kbps)
        if seconds > MAX_SECONDS:
            raise ValueError("longer than three minutes")
    if frames == 0:
        raise ValueError("no audio")
    return {"seconds": seconds, "frames": frames, "kbps_max": kbps_max}


# ── The store ─────────────────────────────────────────────────────────
_lock = threading.Lock()


def state_of(sha):
    pending, approved, removed = dirs()
    if (removed / sha).exists():
        return "removed"
    if (approved / f"{sha}.mp3").exists():
        return "approved"
    if (pending / f"{sha}.mp3").exists():
        return "pending"
    return None


def pending_bytes():
    pending, _, _ = dirs()
    return sum(p.stat().st_size for p in pending.glob("*.mp3"))


def _write_atomic(path, data, mode):
    tmp = path.with_name(path.name + ".part")
    with open(tmp, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def store_upload(data, claimed_sha=""):
    """(status, body) for an upload's bytes. Status is an HTTP code."""
    if len(data) > MAX_BYTES:
        return 413, {"reason": "the clip is too large"}
    sha = hashlib.sha256(data).hexdigest()
    if claimed_sha and claimed_sha.lower() != sha:
        return 400, {"reason": "the bytes do not match their X-SHA-256"}
    try:
        info = mp3_info(data)
    except ValueError as e:
        return 415, {"reason": f"not a voice clip: {e}"}
    if info["seconds"] < MIN_SECONDS:
        return 415, {"reason": "not a voice clip: shorter than half a second"}
    with _lock:
        state = state_of(sha)
        if state == "removed":
            return 410, {"reason": "this clip was removed"}
        if state in ("approved", "pending"):
            return 200, {"url": clip_url(sha), "sha256": sha, "status": state}
        if pending_bytes() + len(data) > PENDING_CAP_BYTES:
            return 507, {"reason": "the review queue is full; try again later"}
        pending, _, _ = dirs()
        _write_atomic(pending / f"{sha}.mp3", data, 0o600)
        meta = {"uploaded_at": int(time.time()), "bytes": len(data), "seconds": round(info["seconds"], 2)}
        _write_atomic(pending / f"{sha}.json", json.dumps(meta).encode(), 0o600)
    alert_soon()
    return 201, {"url": clip_url(sha), "sha256": sha, "status": "pending"}


# ── The email alert ──────────────────────────────────────────────────
def alert_config():
    env = os.environ
    to = env.get("VOICE_ALERT_TO", "").strip()
    host = env.get("VOICE_SMTP_HOST", "").strip()
    if not to or not host:
        return None
    return {
        "to": to,
        "from": env.get("VOICE_ALERT_FROM", "").strip() or env.get("VOICE_SMTP_USER", "").strip() or to,
        "host": host,
        "port": int(env.get("VOICE_SMTP_PORT", "587")),
        "user": env.get("VOICE_SMTP_USER", "").strip(),
        "password": env.get("VOICE_SMTP_PASSWORD", ""),
        "min_seconds": float(env.get("VOICE_ALERT_MIN_SECONDS", "600")),
        "delay_seconds": float(env.get("VOICE_ALERT_DELAY_SECONDS", "60")),
    }


def alert_message(cfg, waiting):
    msg = EmailMessage()
    noun = "voice boost is" if waiting == 1 else "voice boosts are"
    msg["Subject"] = f"YATA: {waiting} {noun} waiting for review"
    msg["From"] = cfg["from"]
    msg["To"] = cfg["to"]
    msg.set_content(
        f"{waiting} {noun} waiting for your review.\n\n"
        f"Listen and approve or delete: {PUBLIC_BASE}/review\n\n"
        "Nothing plays on the site until you approve it.\n"
    )
    return msg


def smtp_send(cfg, msg):
    ctx = ssl.create_default_context()
    if cfg["port"] == 465:
        with smtplib.SMTP_SSL(cfg["host"], 465, context=ctx, timeout=30) as s:
            if cfg["user"]:
                s.login(cfg["user"], cfg["password"])
            s.send_message(msg)
    else:
        with smtplib.SMTP(cfg["host"], cfg["port"], timeout=30) as s:
            s.starttls(context=ctx)
            if cfg["user"]:
                s.login(cfg["user"], cfg["password"])
            s.send_message(msg)


# Swapped out by the tests.
alert_sender = smtp_send
_alert = {"timer": None, "last_sent": 0.0}
_alert_lock = threading.Lock()


def send_alert_now():
    cfg = alert_config()
    if not cfg:
        return False
    waiting = len(listing("pending"))
    if waiting == 0:
        return False
    try:
        alert_sender(cfg, alert_message(cfg, waiting))
    except Exception as e:      # an alert never fails an upload
        sys.stderr.write(f"alert: send failed: {type(e).__name__}: {e}\n")
        return False
    sys.stderr.write(f"alert: sent ({waiting} waiting)\n")
    return True


def _alert_fire():
    with _alert_lock:
        _alert["timer"] = None
        _alert["last_sent"] = time.time()
    send_alert_now()


def alert_soon(now=None):
    """Schedule one email for this upload and any that follow it closely."""
    cfg = alert_config()
    if not cfg:
        return
    now = now or time.time()
    with _alert_lock:
        if _alert["timer"] is not None:
            return
        wait = max(cfg["delay_seconds"], _alert["last_sent"] + cfg["min_seconds"] - now)
        t = threading.Timer(wait, _alert_fire)
        t.daemon = True
        _alert["timer"] = t
        t.start()


def approve(sha):
    pending, approved, _ = dirs()
    with _lock:
        if state_of(sha) != "pending":
            return False
        src = pending / f"{sha}.mp3"
        os.chmod(src, 0o644)
        os.replace(src, approved / f"{sha}.mp3")
        meta = pending / f"{sha}.json"
        if meta.exists():
            os.replace(meta, approved / f"{sha}.json")
            os.chmod(approved / f"{sha}.json", 0o600)
    return True


def delete(sha, tombstone=True):
    """Delete the clip's bytes wherever they are. A tombstone makes the link
    answer 410 and refuses the same bytes again; `purge` leaves none, since
    an unpaid upload's link was never published."""
    pending, approved, removed = dirs()
    with _lock:
        found = False
        for d in (pending, approved):
            for name in (f"{sha}.mp3", f"{sha}.json"):
                p = d / name
                if p.exists():
                    p.unlink()
                    found = found or name.endswith(".mp3")
        if tombstone:
            (removed / sha).write_text(str(int(time.time())))
    return found


def clip_meta(d, sha):
    try:
        return json.loads((d / f"{sha}.json").read_text())
    except (OSError, ValueError):
        return {}


def listing(state):
    pending, approved, _ = dirs()
    d = pending if state == "pending" else approved
    out = []
    for p in d.glob("*.mp3"):
        sha = p.stem
        if not HASH_RE.match(sha):
            continue
        meta = clip_meta(d, sha)
        meta.setdefault("uploaded_at", int(p.stat().st_mtime))
        meta.setdefault("bytes", p.stat().st_size)
        out.append({"sha256": sha, **meta})
    out.sort(key=lambda m: m["uploaded_at"], reverse=True)
    return out


# ── The ledger: which boost carried a clip ───────────────────────────
CLIP_CODE_LEN = 12


def ledger_by_hash():
    """{sha256: [row, ...]} for every ledger row whose message names a clip
    on this server. An unreadable ledger is an empty one (the review page
    then shows no boosts, and `purge` deletes nothing)."""
    try:
        rows = json.loads(LEDGER.read_text(encoding="utf-8")).get("rows") or []
    except (OSError, ValueError, AttributeError):
        return None
    host = re.escape(urlsplit(PUBLIC_BASE).netloc)
    link = re.compile(rf"https://{host}/([0-9a-f]{{64}})\.mp3")
    # Since lb-v167 the message says "(clip <first 12 hex>)" instead of the
    # link (voostLine in the widget's voiceMessage.js); the code is expanded
    # to the stored clip it starts.
    code = re.compile(rf"\(clip ([0-9a-f]{{{CLIP_CODE_LEN}}})\)")
    stored = [m["sha256"] for m in listing("pending") + listing("approved")]
    out = {}
    for r in rows:
        msg = str(r.get("message") or "")
        shas = set(link.findall(msg))
        for c in set(code.findall(msg)):
            shas.update(s for s in stored if s.startswith(c))
        for sha in shas:
            out.setdefault(sha, []).append(r)
    return out


def purge(now=None):
    """Delete pending clips older than PURGE_DAYS that no ledger row names."""
    now = now or time.time()
    known = ledger_by_hash()
    if known is None:
        return []      # no ledger, no way to tell a paid clip: keep everything
    gone = []
    for m in listing("pending"):
        if now - m["uploaded_at"] < PURGE_DAYS * 86400 or m["sha256"] in known:
            continue
        delete(m["sha256"], tombstone=False)
        gone.append(m["sha256"])
    return gone


# ── The review page ───────────────────────────────────────────────────
def _esc(v):
    return html.escape(str(v if v is not None else ""), quote=True)


def _when(ts):
    return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(ts))


def _boost_lines(rows):
    if not rows:
        return '<p class="muted">No boost in the ledger names this clip yet (unpaid, or the ledger has not caught up).</p>'
    out = []
    for r in rows:
        who = r.get("sender_name") or r.get("sender_npub") or "anonymous"
        ep = f"Ep. {r.get('episode_num')}" if r.get("episode_num") else "Show boost"
        msg = str(r.get("message") or "").replace("\\n", "\n")
        msg = re.sub(r"https://\S+\.mp3|🎤 Voost! .*?\(clip [0-9a-f]+\)", "", msg).strip()
        out.append(
            f"<p><b>{_esc(r.get('total_sats') or r.get('our_sats'))} sats</b> from {_esc(who)}"
            f" · {_esc(ep)} · {_esc(r.get('app'))} · {_esc(r.get('settled_at'))}</p>"
            + (f'<blockquote>{_esc(msg)}</blockquote>' if msg else "")
        )
    return "".join(out)


def review_page(notice=""):
    known = ledger_by_hash() or {}
    def card(m, state):
        sha = m["sha256"]
        buttons = (
            f'<form method="post" action="/review/approve/{sha}"><button class="ok">Approve</button></form>'
            if state == "pending" else
            f'<a href="{_esc(clip_url(sha))}" target="_blank" rel="noopener">Public link</a>'
        )
        return (
            f'<section class="clip"><div class="head"><code>{sha[:12]}…</code>'
            f' <span class="muted">uploaded {_esc(_when(m["uploaded_at"]))} · {_esc(m.get("seconds", "?"))} s · {round(m["bytes"] / 1024)} KB</span></div>'
            f'<audio controls preload="none" src="/review/clip/{sha}.mp3"></audio>'
            f'{_boost_lines(known.get(sha))}'
            f'<div class="actions">{buttons}'
            f'<form method="post" action="/review/delete/{sha}" onsubmit="return confirm(\'Delete this clip for good?\')">'
            f'<button class="bad">Delete</button></form></div></section>'
        )
    pend = listing("pending")
    appr = listing("approved")[:50]
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Voice boosts to review</title><style>
body{{font:16px/1.45 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1d1d1d}}
.clip{{border:1px solid #ccc;border-radius:10px;padding:.8rem 1rem;margin:1rem 0}}
audio{{width:100%;margin:.5rem 0}} .muted{{color:#666;font-size:.9rem}}
.actions{{display:flex;gap:.6rem;align-items:center}} form{{margin:0}}
button{{font:inherit;padding:.35rem .9rem;border-radius:6px;border:1px solid #888;cursor:pointer}}
.ok{{background:#1b7f3b;color:#fff;border-color:#1b7f3b}} .bad{{background:#fff;color:#a01818;border-color:#a01818}}
blockquote{{margin:.3rem 0 .6rem;padding-left:.8rem;border-left:3px solid #ddd;white-space:pre-wrap}}
.notice{{background:#eef6ee;padding:.5rem .8rem;border-radius:6px}}
</style></head><body>
<h1>Voice boosts</h1>
{f'<p class="notice">{_esc(notice)}</p>' if notice else ''}
<h2>Waiting for review ({len(pend)})</h2>
{''.join(card(m, 'pending') for m in pend) or '<p class="muted">Nothing to review.</p>'}
<h2>Approved (newest {len(appr)})</h2>
{''.join(card(m, 'approved') for m in appr) or '<p class="muted">None yet.</p>'}
</body></html>"""


# ── HTTP ──────────────────────────────────────────────────────────────
_rate = {}
_rate_lock = threading.Lock()


def rate_ok(ip, now=None):
    now = now or time.time()
    with _rate_lock:
        hits = [t for t in _rate.get(ip, []) if now - t < 3600]
        if len(hits) >= UPLOADS_PER_HOUR:
            _rate[ip] = hits
            return False
        hits.append(now)
        _rate[ip] = hits
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = "yata-voice"
    sys_version = ""

    def log_message(self, fmt, *args):
        # No client addresses in the log.
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def _cors(self, public=False):
        origin = self.headers.get("Origin", "")
        if public:
            self.send_header("Access-Control-Allow-Origin", "*")
        elif origin and ALLOWED_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "X-Reason")

    def _send(self, status, body=b"", ctype="text/plain; charset=utf-8", public=False, reason="", extra=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(status)
        self._cors(public=public)
        if reason:
            self.send_header("X-Reason", reason)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, obj):
        self._send(status, json.dumps(obj), "application/json", reason=obj.get("reason", ""))

    def _review_allowed(self):
        return self.headers.get(REVIEW_HEADER) == "1"

    def do_OPTIONS(self):
        if self.path != "/upload":
            return self._send(404)
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-SHA-256")
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_PUT(self):
        if self.path != "/upload":
            return self._send(404)
        ip = self.headers.get("X-Real-IP") or self.client_address[0]
        try:
            length = int(self.headers.get("Content-Length") or "-1")
        except ValueError:
            length = -1
        if length < 0:
            return self._json(411, {"reason": "a Content-Length is required"})
        if length > MAX_BYTES:
            return self._json(413, {"reason": "the clip is too large"})
        if not rate_ok(ip):
            return self._json(429, {"reason": "too many uploads; try again in an hour"})
        data = self.rfile.read(length)
        status, body = store_upload(data, self.headers.get("X-SHA-256", ""))
        self._json(status, body)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlsplit(self.path).path
        m = CLIP_PATH_RE.match(path)
        if m:
            # Caddy serves approved clips itself; this answers the rest.
            sha = m.group(1)
            state = state_of(sha)
            if state == "approved":   # only when reached around Caddy
                return self._send(200, (dirs()[1] / f"{sha}.mp3").read_bytes(), "audio/mpeg", public=True)
            if state == "removed":
                return self._send(410, "removed", public=True)
            return self._send(404, "awaiting review", public=True)
        if path.startswith("/review"):
            if not self._review_allowed():
                return self._send(403)
            if path in ("/review", "/review/"):
                return self._send(200, review_page(), "text/html; charset=utf-8",
                                  extra={"Content-Security-Policy": "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"})
            m = re.match(r"^/review/clip/([0-9a-f]{64})\.mp3$", path)
            if m:
                sha = m.group(1)
                for d in dirs()[:2]:
                    p = d / f"{sha}.mp3"
                    if p.exists():
                        return self._send(200, p.read_bytes(), "audio/mpeg")
            return self._send(404)
        if path == "/":
            return self._send(200, "YATA voice boosts.\n")
        return self._send(404)

    def do_POST(self):
        path = urlsplit(self.path).path
        if not path.startswith("/review/") or not self._review_allowed():
            return self._send(403)
        # A form on another site cannot make Josh's browser approve or delete.
        if self.headers.get("Origin") != PUBLIC_BASE:
            return self._send(403, "wrong origin")
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(min(length, 4096))
        m = re.match(r"^/review/(approve|delete)/([0-9a-f]{64})$", path)
        if not m:
            return self._send(404)
        action, sha = m.groups()
        if action == "approve":
            ok = approve(sha)
        else:
            ok = delete(sha)
        sys.stderr.write(f"review: {action} {sha} {'done' if ok else 'nothing to do'}\n")
        self._send(303, "", extra={"Location": "/review"})


def serve():
    ensure_dirs()
    host, port = BIND.rsplit(":", 1)
    httpd = ThreadingHTTPServer((host, int(port)), Handler)
    httpd.daemon_threads = True
    print(f"yata-voice listening on {BIND}, store {ROOT}", file=sys.stderr)
    httpd.serve_forever()


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    cmd, args = argv[0], argv[1:]
    if cmd == "serve":
        serve()
        return 0
    ensure_dirs()
    if cmd == "list":
        known = ledger_by_hash() or {}
        for state in ("pending", "approved"):
            items = listing(state)
            print(f"{state} ({len(items)})")
            for m in items:
                rows = known.get(m["sha256"]) or []
                boost = "; ".join(f"{r.get('total_sats')} sats from {r.get('sender_name') or r.get('sender_npub') or 'anonymous'}" for r in rows) or "no boost in the ledger"
                print(f"  {m['sha256']}  {_when(m['uploaded_at'])}  {m.get('seconds', '?')} s  {boost}")
        return 0
    if cmd in ("approve", "delete"):
        if len(args) != 1 or not HASH_RE.match(args[0]):
            print(f"usage: yata_voice.py {cmd} <64-character sha256>", file=sys.stderr)
            return 2
        ok = approve(args[0]) if cmd == "approve" else delete(args[0])
        print(("done" if ok else f"nothing to {cmd}: the clip is " + str(state_of(args[0]))))
        return 0 if ok else 1
    if cmd == "test-alert":
        cfg = alert_config()
        if not cfg:
            print("no alert configured: set VOICE_ALERT_TO and VOICE_SMTP_HOST", file=sys.stderr)
            return 2
        try:
            alert_sender(cfg, alert_message(cfg, max(1, len(listing("pending")))))
        except Exception as e:
            print(f"send failed: {type(e).__name__}: {e}", file=sys.stderr)
            return 1
        print(f"sent to {cfg['to']}")
        return 0
    if cmd == "purge":
        gone = purge()
        print(f"purged {len(gone)} unpaid upload(s)")
        for sha in gone:
            print(f"  {sha}")
        return 0
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

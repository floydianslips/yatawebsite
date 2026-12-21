"""Tests for the Like'um Jar. Run: python3 -m pytest bots/um-jar/test_um_jar.py
(or plain `python3 bots/um-jar/test_um_jar.py`). No network, no wallet."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shared"))

import um_jar as uj  # noqa: E402


def test_counts_um_family_only():
    text = "Um, so. UMM yeah. uhm. ummmm! um-um. Uh, uhh hmm, umbrella, drum, yum, mum, um's, huh, uh-huh, uh-oh"
    # Um, UMM, uhm, ummmm, um, um (the hyphenated pair), Uh, uhh = 8; um's is a
    # word of its own, and uh-huh / uh-oh are not fillers
    assert uj.count_ums(text) == 8


def test_srt_with_labels_carries_speaker_and_counts_hosts_only():
    srt = (
        "1\n00:00:01,000 --> 00:00:04,000\nPermanerd: Um, welcome back.\n\n"
        "2\n00:00:04,000 --> 00:00:08,000\nso, um, today\n\n"
        "3\n00:01:10,500 --> 00:01:12,000\nGuest Person: Umm, thanks for having me\n\n"
        "4\n00:01:12,000 --> 00:01:15,000\num yeah\n"
    )
    segs = uj.parse_transcript(srt, "srt")
    t = uj.tally(segs, ["Permanerd"])
    assert t["speakers"] is True
    assert t["ums"] == 2 and t["by_speaker"] == {"Permanerd": {"ums": 2, "uhs": 0, "likes": 0, "words": 6}}
    assert t["minutes"] == [0, 0] and t["words"] == 6  # the guest's words are left out


def test_srt_without_labels_counts_everyone():
    srt = "1\n00:00:01,000 --> 00:00:04,000\nUm, hi.\n\n2\n00:02:00,000 --> 00:02:03,000\num um\n"
    t = uj.tally(uj.parse_transcript(srt, "srt"), ["Permanerd"])
    assert t["speakers"] is False and t["ums"] == 3 and t["by_speaker"] == {}
    assert uj._per_minute(t["minutes"]) == {"minute": 2, "fillers": 2}


def test_vtt_voice_tags():
    vtt = (
        "WEBVTT\n\nNOTE a note, um, not counted\n\n"
        "00:00.000 --> 00:02.000\n<v Permanerd>Um, hello</v>\n\n"
        "00:02.000 --> 00:04.000\n<v Oshi>um um</v>\n\n"
        "00:04.000 --> 00:06.000\n<v Permanerd>so &amp; um</v>\n"
    )
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["permanerd"])
    assert t["ums"] == 2 and t["by_speaker"] == {"Permanerd": {"ums": 2, "uhs": 0, "likes": 0, "words": 4}}


def test_json_transcript():
    data = {"version": "1.0.0", "segments": [
        {"speaker": "Permanerd", "startTime": 61.2, "endTime": 62, "body": "Um"},
        {"speaker": "Guest", "startTime": 63, "endTime": 64, "body": "um"},
        {"speaker": "PERMANERD", "startTime": 125, "endTime": 126, "body": "uhm, umm"},
    ]}
    t = uj.tally(uj.parse_transcript(json.dumps(data), "json"), ["Permanerd"])
    assert t["ums"] == 3 and t["minutes"] == [1, 2, 2]


def test_html_transcript():
    h = ("<cite>Permanerd:</cite><time>0:00</time><p>Um, hi there</p>"
         "<cite>Guest:</cite><time>0:05</time><p>um, hello</p>")
    t = uj.tally(uj.parse_transcript(h, "html"), ["Permanerd"])
    assert t["ums"] == 1 and t["by_speaker"] == {"Permanerd": {"ums": 1, "uhs": 0, "likes": 0, "words": 3}}


def test_filler_likes():
    cases = {
        "It was, like, huge": 1,
        "Like, what even is that?": 1,
        "he was like, no way": 1,
        "it's like um the thing": 1,
        "uh like whatever": 1,
        "like like seriously": 1,
        "something like — fifty sats": 1,
        "I like mushrooms": 0,
        "I like, um, mushrooms": 0,
        "I'd like, uh, a coffee": 0,
        "I don’t like, honestly": 0,
        "It looks like a tree": 0,
        "what's it like?": 0,
        "things like soil and sats": 0,
        "she likes it, likely": 0,
        "We would like to thank": 0,
    }
    for text, n in cases.items():
        assert uj.count_likes(text) == n, text


def test_tally_counts_both_words_per_speaker():
    vtt = ("WEBVTT\n\n00:00.000 --> 00:02.000\n<v Permanerd>Um, it was, like, huge</v>\n\n"
           "00:02.000 --> 00:04.000\n<v Guest>like, um, yeah</v>\n")
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["Permanerd"])
    assert (t["ums"], t["likes"]) == (1, 1)
    assert t["by_speaker"] == {"Permanerd": {"ums": 1, "uhs": 0, "likes": 1, "words": 5}}
    assert t["minutes"] == [0, 0]


def test_generic_labels_count_as_unnamed():
    vtt = ("WEBVTT\n\n00:00.000 --> 00:02.000\n<v Unknown> Hi, um, welcome\n\n"
           "00:02.000 --> 00:04.000\nso, like, today\n\n"
           "00:04.000 --> 00:06.000\n<v Eric Veal> um um, like, yes\n\n"
           "00:06.000 --> 00:08.000\n<v Permanerd> um\n\n"
           "00:08.000 --> 00:09.000\n<v Speaker 2> um\n")
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["Permanerd"])
    assert t["speakers"] is True
    assert t["by_speaker"] == {"Permanerd": {"ums": 1, "uhs": 0, "likes": 0, "words": 1}}
    assert t["unnamed"] == {"ums": 2, "uhs": 0, "likes": 1, "words": 7}
    assert (t["ums"], t["likes"]) == (3, 1)


def test_audio_ums_take_the_transcripts_speaker(tmp_path, monkeypatch):
    monkeypatch.setattr(uj, "AUDIO_DIR", tmp_path)
    monkeypatch.setattr(uj, "TRANSCRIPTS_DIR", tmp_path / "none")
    feed_vtt = ("WEBVTT\n\n00:00.000 --> 00:05.000\n<v Permanerd>It was, like, huge\n\n"
                "00:05.000 --> 00:10.000\n<v Eric Veal>Like, sure\n\n"
                "00:10.000 --> 00:15.000\n<v Unknown>okay\n")
    (tmp_path / "yata-ep024.vtt").write_text(
        "WEBVTT\n\n00:01.000 --> 00:02.000\nIt was, um, like, huge\n\n"
        "00:06.000 --> 00:07.000\num, like, sure\n\n"
        "00:12.000 --> 00:13.000\nUmm okay um\n")
    ep = {"num": 24, "transcripts": [("vtt", "https://x/24.vtt")]}
    segs, source = uj.load_episode_transcript(ep, lambda u, n: feed_vtt)
    assert source == "vtt+audio"
    t = uj.tally(segs, ["Permanerd"])
    # ums: Permanerd 1 (audio, 0:01), Eric's skipped, Unknown 2; likes from the feed only: Permanerd 1, Eric's skipped
    # words come from the heard audio only: Permanerd's "It was, um, like, huge" = 5
    assert t["by_speaker"] == {"Permanerd": {"ums": 1, "uhs": 0, "likes": 1, "words": 5}}
    assert t["unnamed"] == {"ums": 2, "uhs": 0, "likes": 0, "words": 3}
    # Without a feed transcript, the audio counts both words.
    segs, source = uj.load_episode_transcript({"num": 24, "transcripts": []}, None)
    assert source == "audio" and uj.tally(segs, [])["likes"] == 2


def test_parse_feed_keeps_the_audio():
    rss = '<item><title>Ep 7</title><enclosure url="https://op3.dev/e/x.mp3" length="1" type="audio/mpeg" /></item>'
    assert uj.parse_feed(rss)[0]["audio"] == "https://op3.dev/e/x.mp3"


def test_labels_are_not_sentences():
    assert uj._split_label("Note: um this") == (None, "Note: um this")
    assert uj._split_label("So what I was saying is this: um") == (None, "So what I was saying is this: um")
    assert uj._split_label("[Permanerd] : um") == ("Permanerd", "um")
    assert uj._split_label("https://example.com um")[0] is None


FEED = """<rss><channel>
<item><title>YATA Ep 24: Mushrooms</title><guid>g24</guid><pubDate>Tue, 15 Dec 2026 12:00:00 GMT</pubDate>
<podcast:episode>24</podcast:episode>
<podcast:transcript url="https://cdn.example.com/24.srt" type="application/srt"/>
<podcast:transcript url="https://cdn.example.com/24.json" type="application/json"/>
</item>
<item><title><![CDATA[023. Soil & Sats]]></title><guid>g23</guid>
<podcast:transcript url="https://cdn.example.com/23.vtt" type="text/vtt" />
</item>
<item><title>A trailer</title><guid>t</guid></item>
</channel></rss>"""


def test_parse_feed_numbers_and_ranks_transcripts():
    eps = uj.parse_feed(FEED)
    assert [e["num"] for e in eps] == [23, 24]
    assert eps[1]["transcripts"][0] == ("json", "https://cdn.example.com/24.json")
    assert eps[1]["date"] == "2026-12-15"
    assert eps[0]["title"] == "023. Soil & Sats"


def test_bolt11_amounts():
    assert uj.bolt11_msat("lnbc210n1pxyz") == 21_000
    assert uj.bolt11_msat("lnbc2u1pxyz") == 200_000
    assert uj.bolt11_msat("lnbc1m1pxyz") == 100_000_000
    assert uj.bolt11_msat("lnbc1pvjluezpp5") is None  # an open amount
    assert uj.bolt11_msat("nope") is None


def _get_json_factory(pr="lnbc210n1fake", comment_allowed=100):
    calls = []

    def get_json(url, host):
        calls.append((url, host))
        if "/.well-known/lnurlp/" in url:
            return {"tag": "payRequest", "callback": "https://getalby.com/lnurlp/umjar/callback",
                    "minSendable": 1000, "maxSendable": 10**10, "commentAllowed": comment_allowed}
        return {"pr": pr}
    return get_json, calls


def test_lnaddress_invoice_checks_amount():
    gj, calls = _get_json_factory()
    assert uj.lnaddress_invoice("umjar@getalby.com", 21, "YATA ep024", gj) == "lnbc210n1fake"
    assert calls[0] == ("https://getalby.com/.well-known/lnurlp/umjar", "getalby.com")
    assert "amount=21000" in calls[1][0] and "comment=YATA%20ep024" in calls[1][0]
    gj, _ = _get_json_factory(pr="lnbc1u1fake")  # 100 sats, not 21
    try:
        uj.lnaddress_invoice("umjar@getalby.com", 21, "", gj)
        assert False, "should refuse a wrong amount"
    except ValueError:
        pass


def test_parse_nwc():
    w, s = "a" * 64, "b" * 64
    assert uj.parse_nwc(f"nostr+walletconnect://{w}?relay=wss%3A%2F%2Frelay.getalby.com%2Fv1&secret={s}") == \
        (w, ["wss://relay.getalby.com/v1"], s)
    for bad in ("", "https://x", f"nostr+walletconnect://{w}?secret={s}"):
        try:
            uj.parse_nwc(bad)
            assert False
        except ValueError:
            pass


def _counts():
    return {23: {"ums": 10, "likes": 2, "words": 2000, "speakers": True,
                 "by_speaker": {"Permanerd": {"ums": 10, "likes": 2, "words": 2000}},
                 "unnamed": {"ums": 0, "likes": 0, "words": 0}, "minutes": [], "source": "vtt"},
            24: {"ums": 3, "likes": 0, "words": 300, "speakers": False, "by_speaker": {},
                 "unnamed": {"ums": 3, "likes": 0, "words": 300}, "minutes": [5, 5, 7], "source": "json"}}


def test_plan_needs_start_episode_and_skips_paid_and_capped():
    eps = uj.parse_feed(FEED)
    cfg = {"UM_JAR_SATS_PER_UM": "21", "UM_JAR_SATS_PER_LIKE": "10"}
    e23, e24 = ("023", {"ums": 10, "likes": 2}, 230), ("024", {"ums": 3, "likes": 0}, 63)
    assert uj.plan_payments(eps, _counts(), {"payments": {}}, cfg) is None
    cfg["UM_JAR_PAY_FROM_EPISODE"] = "23"
    assert uj.plan_payments(eps, _counts(), {"payments": {}}, cfg) == [e23, e24]
    assert uj.plan_payments(eps, _counts(), {"payments": {"023": {"status": "pending"}}}, cfg) == [e24]
    cfg["UM_JAR_MAX_SATS_PER_EPISODE"] = "100"
    assert uj.plan_payments(eps, _counts(), {"payments": {}}, cfg) == [e24]
    cfg["UM_JAR_PAY_FROM_EPISODE"] = "24"
    assert uj.plan_payments(eps, _counts(), {"payments": {}}, cfg) == [e24]


def test_like_rate_defaults_to_um_rate():
    assert uj.rates({"UM_JAR_SATS_PER_UM": "5"}) == (5, 5)
    assert uj.rates({}) == (20, 20)
    assert uj.describe({"ums": 1, "likes": 2}) == "1 um, 2 likes" and uj.describe({}) == "nothing"


def test_pay_records_pending_then_paid(tmp_path, monkeypatch):
    monkeypatch.setattr(uj, "STATE_FILE", tmp_path / "state.json")
    gj, _ = _get_json_factory(pr="lnbc630n1fake")
    cfg = {"UM_JAR_LN_ADDRESS": "umjar@getalby.com", "UM_JAR_PAYER_NWC": "x"}
    seen = {}

    def nwc(uri, method, params):
        seen["pending"] = json.loads((tmp_path / "state.json").read_text())["payments"]["024"]["status"]
        assert method == "pay_invoice" and params == {"invoice": "lnbc630n1fake"}
        return {"preimage": "00" * 32}

    state = {"payments": {}}
    assert uj.pay_episode("024", {"ums": 3, "likes": 0}, 63, cfg, state, gj, nwc=nwc) is True
    assert seen["pending"] == "pending"
    rec = state["payments"]["024"]
    assert rec["status"] == "paid" and rec["sats"] == 63 and rec["ums"] == 3 and "invoice" not in rec and len(rec["payment_hash"]) == 64


def test_pay_failure_stays_pending(tmp_path, monkeypatch):
    monkeypatch.setattr(uj, "STATE_FILE", tmp_path / "state.json")
    gj, _ = _get_json_factory(pr="lnbc630n1fake")
    cfg = {"UM_JAR_LN_ADDRESS": "umjar@getalby.com", "UM_JAR_PAYER_NWC": "x"}

    def nwc(*a):
        raise TimeoutError("lost")

    state = {"payments": {}}
    assert uj.pay_episode("024", {"ums": 3, "likes": 0}, 63, cfg, state, gj, nwc=nwc) is False
    assert state["payments"]["024"]["status"] == "pending"
    eps = uj.parse_feed(FEED)
    cfg["UM_JAR_PAY_FROM_EPISODE"] = "1"
    assert all(k != "024" for k, _, _ in uj.plan_payments(eps, _counts(), state, cfg))


def test_build_output_shape():
    eps = uj.parse_feed(FEED)
    state = {"payments": {"023": {"status": "paid", "sats": 252, "paid_at": "2026-12-20T00:00:00Z"},
                          "024": {"status": "pending", "sats": 63}}}
    out = uj.build_output(eps, _counts(), state, {"UM_JAR_SATS_PER_UM": "21", "UM_JAR_LN_ADDRESS": "umjar@getalby.com"}, 500)
    assert out["totals"] == {"ums": 13, "likes": 2, "uhs": 0, "words": 2300, "episodes": 2, "owed_sats": 315, "paid_sats": 252,
                             "billed": {"ums": 13, "uhs": 0, "likes": 2, "sats": 315}}
    assert out["chipped_in"] is None and out["payers"] == []
    assert out["sats_per_um"] == 21 and out["sats_per_like"] == 21
    assert out["balance_sats"] == 500 and out["lightning_address"] == "umjar@getalby.com"
    assert [r["episode"] for r in out["episodes"]] == ["024", "023"]
    assert out["episodes"][0]["paid_sats"] == 0 and out["episodes"][1]["paid_sats"] == 252
    assert out["episodes"][1]["likes"] == 2 and out["episodes"][1]["words"] == 2000
    assert out["episodes"][1]["by_speaker"] == {"Permanerd": {"ums": 10, "likes": 2, "words": 2000}}
    assert out["episodes"][0]["per_minute"] == {"minute": 5, "fillers": 2}
    assert out["hosts"] == [{"name": "Permanerd", "role": "Host", "pays": False, "paid_in": 0, "ums": 10, "uhs": 0, "likes": 2, "words": 2000, "sats": 252},
                            {"name": None, "ums": 3, "uhs": 0, "likes": 0, "words": 300, "sats": 63}]


def test_nwc_roundtrip_encryption():
    """The request/reply encryption pynostr gives us is symmetric between the
    two keys (what nwc_request relies on). Skipped without pynostr."""
    try:
        from pynostr.key import PrivateKey
    except Exception:
        return
    a, b = PrivateKey(), PrivateKey()
    c = a.encrypt_message('{"method":"get_balance"}', b.public_key.hex())
    assert b.decrypt_message(c, a.public_key.hex()) == '{"method":"get_balance"}'


def test_audio_pass_vtt_roundtrip_and_prompt():
    import audio_pass as ap

    class Seg:
        def __init__(self, a, b, t):
            self.start, self.end, self.text = a, b, t

    class FakeModel:
        def transcribe(self, path, **kw):
            self.kw = kw
            return iter([Seg(0.5, 2.0, " Um, so, like, welcome."), Seg(3661.25, 3662, "  "), Seg(3700, 3701.5, "umm yeah")]), None

    m = FakeModel()
    vtt = ap.to_vtt(ap.hear(m, "x.mp3", decoder=lambda p: "pcm"))
    assert "um" in m.kw["initial_prompt"].lower() and m.kw["condition_on_previous_text"] is False
    assert "01:01:40.000 --> 01:01:41.500" in vtt
    segs = uj.parse_cues(vtt)
    assert [s.text for s in segs] == ["Um, so, like, welcome.", "umm yeah"]
    assert sum(uj.count_ums(s.text) for s in segs) == 2 and segs[1].start == 3700


def test_host_payments_leave_the_chip_ins_and_count_as_paid(tmp_path=None):
    import tempfile
    d = Path(tmp_path or tempfile.mkdtemp())
    f = d / "jar-payments.txt"
    f.write_text("# note\n20740@2026-12-21 = Permanerd  # his tab\nabcdef0123456789 = Oshi\nshort = Nobody\n")
    picks = uj.load_host_payment_picks(f)
    assert picks == [("20740@2026-12-21", "Permanerd"), ("abcdef0123456789", "Oshi")]
    items = [{"sats": 20740, "date": "2026-12-21", "id": "ff00", "via": "tip"},
             {"sats": 500, "date": "2026-12-01", "id": "abcdef0123456789aa", "via": "tip"},
             {"sats": 10, "date": "2026-12-21", "id": "ee11", "via": "tip"}]
    keep, paid = uj.split_host_payments(items, picks)
    assert [k["sats"] for k in keep] == [10]
    assert paid == {"Permanerd": 20740, "Oshi": 500}


def test_load_compare_trims_and_computes_rates():
    import tempfile
    f = Path(tempfile.mkdtemp()) / "compare.json"
    assert uj.load_compare(f) is None
    f.write_text(json.dumps({"generated_at": "2026-12-21T00:00:00Z", "model": "large-v3-turbo", "shows": [
        {"name": "Other Show", "feed": "https://x", "ums": 30, "uhs": 10, "likes": 10, "words": 1000,
         "episodes": [{}, {}]},
        {"name": "No words", "ums": 3, "words": 0}, "junk"]}))
    got = uj.load_compare(f)
    assert got["shows"] == [{"name": "Other Show", "ums": 30, "uhs": 10, "likes": 10, "words": 1000,
                             "episodes": 2, "ums_per_100": 3.0, "fillers_per_100": 4.0}]
    assert "feed" not in got["shows"][0]


if __name__ == "__main__":
    import pytest
    sys.exit(pytest.main([__file__, "-q"]))


CAST_VTT = (
    "WEBVTT\n\n"
    "00:00.000 --> 00:02.000\n<v Permanerd>Um, hello there</v>\n\n"
    "00:02.000 --> 00:04.000\n<v Oshi>um um yes</v>\n\n"
    "00:04.000 --> 00:06.000\n<v Eric Veal>uh so, like, biochar</v>\n\n"
    "00:06.000 --> 00:08.000\n<v Unknown>um okay</v>\n"
)


def test_credits_decide_who_counts():
    segs = uj.parse_transcript(CAST_VTT, "vtt")
    aliases = uj.parse_aliases(uj.DEFAULT_ALIASES)
    # Oshi isn't credited: left out. "Normie Eric" is Eric Veal, a guest host.
    t = uj.tally(segs, ["Permanerd"], [("Permanerd", "Host"), ("Normie Eric", "Guest Host")], aliases)
    assert set(t["by_speaker"]) == {"Permanerd", "Eric Veal"}
    assert t["by_speaker"]["Eric Veal"]["ums"] == 1 and t["by_speaker"]["Eric Veal"]["likes"] == 1
    assert t["roles"] == {"Permanerd": "Host", "Eric Veal": "Guest Host"}
    assert t["unnamed"]["ums"] == 1  # both credited people are named, so Unknown stays unnamed
    # Credited Oshi counts; a guest counts too.
    t = uj.tally(segs, ["Permanerd"], [("Permanerd", "Host"), ("Oshi", "Host"), ("Eric Veal", "Guest")])
    assert t["by_speaker"]["Oshi"]["ums"] == 2 and t["roles"]["Eric Veal"] == "Guest"


def test_unknown_goes_to_the_one_unnamed_credit():
    vtt = "WEBVTT\n\n00:00.000 --> 00:02.000\n<v Unknown>um hi</v>\n"
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["Permanerd"], [("Permanerd", "Host")])
    assert t["by_speaker"] == {"Permanerd": {"ums": 1, "uhs": 0, "likes": 0, "words": 2}} and t["unnamed"]["ums"] == 0
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["Permanerd"], [("Permanerd", "Host"), ("Oshi", "Host")])
    assert t["by_speaker"] == {} and t["unnamed"]["ums"] == 1


def test_feed_credits():
    rss = ('<rss><channel><item><title>Ep 3</title><podcast:episode>3</podcast:episode>'
           '<podcast:person role="Host" group="Cast">Permanerd</podcast:person>'
           '<podcast:person role="Guest">Kade &amp; Co</podcast:person></item></channel></rss>')
    assert uj.parse_feed(rss)[0]["credits"] == [("Permanerd", "Host"), ("Kade & Co", "Guest")]


def test_uhs_counted_apart_inside_ums():
    assert uj.count_uhs("uh, um, uhh, uhm, umm, uh-huh") == 2
    vtt = "WEBVTT\n\n00:00.000 --> 00:02.000\n<v Permanerd>uh so um, uhh, like, yes</v>\n"
    t = uj.tally(uj.parse_transcript(vtt, "vtt"), ["Permanerd"])
    assert t["ums"] == 3 and t["uhs"] == 2 and t["by_speaker"]["Permanerd"]["uhs"] == 2


def test_only_payers_are_billed():
    segs = uj.parse_transcript(CAST_VTT, "vtt")
    credits = [("Permanerd", "Host"), ("Oshi", "Host"), ("Eric Veal", "Guest")]
    t = uj.tally(segs, ["Permanerd"], credits, None, ["Permanerd", "Oshi"])
    # Permanerd 1 um + Oshi 2 ums billed; Eric's um and like and the unnamed um are not
    assert t["billed"]["ums"] == 3 and t["billed"]["likes"] == 0 and t["ums"] == 5
    assert uj.cost(t, {"UM_JAR_SATS_PER_UM": "20"}) == 60
    # When everyone credited pays, the unnamed lines are theirs: billed
    t = uj.tally(segs, ["Permanerd"], credits[:2], None, ["Permanerd", "Oshi"])
    assert t["billed"]["ums"] == 4


def test_chip_ins_from_boosts():
    rows = [
        {"kind": "boost", "sender_name": "Kade", "sender_npub": "npub1kade", "total_sats": 2000,
         "settled_at": "2026-12-19T10:00:00Z", "message": "For Eric's ums! Into the um jar", "payment_hash": "a"},
        {"kind": "boost", "sender_name": "Sam", "total_sats": 500, "settled_at": "2026-12-18T10:00:00Z",
         "message": "like'um jar for everyone", "payment_hash": "b"},
        {"kind": "boost", "sender_name": "Kade", "sender_npub": "npub1kade", "total_sats": 100,
         "settled_at": "2026-12-17T10:00:00Z", "message": "#umjar for Normie", "payment_hash": "c"},
        {"kind": "boost", "sender_name": "Lee", "total_sats": 999, "message": "I like um... soil", "payment_hash": "d"},
        {"kind": "stream", "sender_name": "Lee", "total_sats": 10, "message": "um jar"},
        {"kind": "boost", "sender_name": "Kade", "total_sats": 2000, "message": "For Eric's ums! Into the um jar", "payment_hash": "a"},
    ]
    got = uj.boost_chip_ins(rows)
    assert [g["sats"] for g in got] == [2000, 500, 100, 2000]
    s = uj.summarize_chip_ins(got, ["Permanerd", "Oshi", "Eric Veal"], uj.alias_pairs(uj.DEFAULT_ALIASES))
    assert s["total_sats"] == 2600 and s["count"] == 3  # the repeated payment hash counts once
    assert s["people"][0] == {"name": "Kade", "npub": "npub1kade", "sats": 2100, "count": 2, "for": ["Eric Veal"]}
    assert s["for"] == {"Eric Veal": 2100}
    assert s["recent"][0]["message"].startswith("For Eric")


def test_jar_tips_skip_own_payments_and_hide_comments():
    txs = [
        {"type": "incoming", "amount": 210000, "description": "YATA ep025: 10 ums into the Like'um Jar", "payment_hash": "x"},
        {"type": "incoming", "amount": 300000, "description": "for oshi's ums", "settled_at": 1797800000,
         "metadata": {"payer_data": {"name": "Pat"}}, "payment_hash": "y"},
        {"type": "outgoing", "amount": 5000, "description": "out"},
    ]
    got = uj.jar_tip_chip_ins(txs)
    assert len(got) == 1 and got[0]["sats"] == 300 and got[0]["name"] == "Pat"
    s = uj.summarize_chip_ins(got, ["Permanerd", "Oshi"])
    assert s["for"] == {"Oshi": 300} and "message" not in s["recent"][0]


def test_mentions_jar():
    for m in ("into the um jar", "Like'um Jar!", "#umjar", "um tax", "for Oshi's ums", "for the fillers", "uh jar",
              "Is the like/um jar still filling up", "Destroying their Like & Um count"):
        assert uj.mentions_jar(m), m
    for m in ("I like um soil", "great episode", "jar of pickles"):
        assert not uj.mentions_jar(m), m


def test_jar_boost_picks(tmp_path):
    f = tmp_path / "picks.txt"
    f.write_text("# notes\n0123456789ab   # counts\n-aaaaaaaaaaaa\nshort\n")
    picks = uj.load_jar_boost_picks(f)
    assert picks == (["0123456789ab"], ["aaaaaaaaaaaa"])
    rows = [{"kind": "boost", "total_sats": 50, "message": "nice show", "payment_hash": "0123456789abcdef"},
            {"kind": "boost", "total_sats": 60, "message": "um jar!", "payment_hash": "aaaaaaaaaaaaffff"}]
    assert [g["sats"] for g in uj.boost_chip_ins(rows, picks)] == [50]

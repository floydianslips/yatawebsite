#!/usr/bin/env python3
"""Offline tests for the security review of 2026-12-10 (after the Primal worm):
the untrusted-text rule and its shared vectors, what a boost note prints, the
safe fetch, the claimed-total bound, event verification, the follow-list guard
and the boost zap splits.

    python3 bots/shared/test_hardening.py
"""

import json
import socket
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import boost_formatter as bf  # noqa: E402
import nostr_utils as nu  # noqa: E402
import safe_fetch  # noqa: E402
from untrusted_text import sanitize_untrusted, sanitize_name  # noqa: E402
from pynostr.key import PrivateKey  # noqa: E402

FAILURES = []


def check(label, ok):
    print(f"  {'ok  ' if ok else 'FAIL'}  {label}")
    if not ok:
        FAILURES.append(label)


print("the shared vectors (the site's widget tests the same file)")
vec = json.loads((HERE / "fixtures" / "untrusted_text_vectors.json").read_text())["vectors"]
for v in vec:
    f = sanitize_untrusted if v["field"] == "message" else sanitize_name
    out = f(v["input"])
    check(f"{v['field']}: {v['why']}", out == v["output"] and f(out) == out)


print("\nwhat a boost note prints")
A = bf.hex_to_npub("01" * 32)
B = bf.hex_to_npub("02" * 32)


def note(**over):
    info = bf._new_info("keysend", "ab" * 32, "2026-12-10T00:00:00Z", 33_000, 100_000, 1.0)
    info.update(app_name="PodcastGuru", episode_title="ATL BitLab | Ep. 040", episode_number="040",
                message="hi", guests=[])
    info.update(over)
    return bf.format_note_from_info(info)


check("a javascript: boostLink is never the 🔗 line",
      "javascript" not in note(episode_number=None, episode_url="javascript:alert(1)//https://x"))
check("nor any URL the bots did not build",
      "evil.example" not in note(episode_number=None, episode_url="https://evil.example/fountain.fm/episode/x"))
check("a Fountain episode URL in the bots' shape is printed",
      "🔗 https://fountain.fm/episode/AbC123" in note(episode_number=None,
                                                    episode_url="https://fountain.fm/episode/AbC123"))
check("our /ep page still wins", f"🔗 {bf.LB_EPISODE_PAGE}040" in note())
check("the message gets the rule", "💬 javascript: alert(1)" in note(message="javascript:alert(1)"))
check("a bare nevent in the message is left as typed",
      "💬 see nevent1qqs" in note(message="see nevent1qqsxyz"))
check("an npub sender is a mention", f"👤 nostr:{A}" in note(sender_npub=A))
check("a sender 'npub' that does not decode is not printed as one",
      "nostr:npub1junk" not in note(sender_npub="npub1junk", sender_name="Someone"))
check("a name is one line, cleaned", "👤 Mallory via x" in note(sender_name="‮Mallory\n📱 via x"))
check("the app name is one line", "📱 via Evil App" in note(app_name="Evil\nApp"))
check("an episode title over 200 is cut as the site cuts it",
      f"🎙️ {'T' * 199}…" in note(episode_title="T" * 250))
check("a cut right after a colon is run through the rule again, as the site does",
      "🎙️ " + "x" * 192 + " Guest: …\n" in note(episode_title="x" * 192 + " Guest: Alice and Bob"))
check("guests that do not decode are dropped",
      f"Guest(s): nostr:{A}\n" in note(guests=[A, "npub1bad", "javascript:x"]))
check("no guest line when none decode", "Guest(s)" not in note(guests=["npub1bad"]))


print("\nthe item guid in an i tag")
c = bf.make_cache()
c["guid_to_fountain"] = {"ep40": {"guid": "ep40", "title": "Ep. 040", "guests": [], "fountain_id": None}}
mk = lambda g: bf._new_info("keysend", "cd" * 32, "", 1, 1, 1.0) | {"item_guid": g}
check("one of our episodes is tagged",
      ["i", "podcast:item:guid:ep40"] in bf.build_podcast_guid_tags(mk("ep40"), c))
check("anything else is not", not [t for t in bf.build_podcast_guid_tags(mk("someone-elses"), c)
                                   if "item" in t[1]])


print("\nthe safe fetch")
pub = lambda host, port, proto=None: [(2, 1, 6, "", ("93.184.216.34", port))]
priv = lambda ip: (lambda host, port, proto=None: [(2, 1, 6, "", (ip, port))])
P = safe_fetch.url_problem
check("a public https URL passes", P("https://castamatic.com/boost/x", resolve=pub) is None)
check("javascript: is refused", P("javascript:alert(1)", resolve=pub) is not None)
check("file: is refused", P("file:///etc/passwd", resolve=pub) is not None)
check("an odd port is refused", P("https://example.com:51818/", resolve=pub) is not None)
check("credentials in the URL are refused", P("https://a:b@example.com/", resolve=pub) is not None)
for ip in ("127.0.0.1", "192.168.1.219", "10.0.0.1", "169.254.169.254", "100.64.0.1", "::1",
           "fd00::1", "::ffff:192.168.1.2", "0.0.0.0", "224.0.0.1"):
    check(f"{ip} is refused", P("https://looks-public.example/", resolve=priv(ip)) is not None)
check("a mixed answer is refused",
      P("https://x.example/", resolve=lambda h, p, proto=None: pub(h, p) + priv("10.0.0.2")(h, p)) is not None)
check("evilcastamatic.com is not castamatic.com",
      P("https://evilcastamatic.com/boost/x", hosts=("castamatic.com",), resolve=pub) is not None)
check("castamatic.com.evil.example is not either",
      P("https://castamatic.com.evil.example/x", hosts=("castamatic.com",), resolve=pub) is not None)
check("a path naming the host is not the host",
      P("https://evil.example/castamatic.com/x", hosts=("castamatic.com",), resolve=pub) is not None)
check("a subdomain is the host", P("https://api.castamatic.com/x", hosts=("castamatic.com",), resolve=pub) is None)
check("a name that does not resolve is refused",
      P("https://nx.example/", resolve=lambda *a, **k: (_ for _ in ()).throw(socket.gaierror("nx"))) is not None)


class _R:
    def __init__(self, status, headers=None, body=b""):
        self.status_code, self.headers, self._b = status, headers or {}, body

    def iter_content(self, n):
        yield self._b

    def close(self):
        pass


class _S:
    def __init__(self, answers):
        self.answers, self.asked = answers, []

    def request(self, method, url, **kw):
        self.asked.append(url)
        assert kw.get("allow_redirects") is False
        return self.answers[url]


s = _S({"https://a.example/": _R(302, {"location": "http://192.168.1.219/admin"})})
try:
    safe_fetch.safe_get("https://a.example/", session=s,
                        resolve=lambda h, p, proto=None: priv("192.168.1.219")(h, p) if h[0].isdigit() else pub(h, p))
    check("a redirect into the LAN is refused", False)
except safe_fetch.SafeFetchError:
    check("a redirect into the LAN is refused", s.asked == ["https://a.example/"])
s = _S({"https://a.example/": _R(200, body=b"x" * 2000)})
try:
    safe_fetch.safe_get("https://a.example/", session=s, resolve=pub, max_bytes=1000)
    check("a body over the cap is refused", False)
except safe_fetch.SafeFetchError:
    check("a body over the cap is refused", True)
s = _S({"https://a.example/": _R(301, {"location": "/b"}), "https://a.example/b": _R(200, body=b"ok")})
check("a redirect on the same public host is followed",
      safe_fetch.safe_get("https://a.example/", session=s, resolve=pub).text == "ok")


# YATA's value blocks, offline (the live feed's #1, and its channel block,
# which #24 repeats). Since 2026-12-16 every YATA boost is sized from these.
EP1_VB = ('<podcast:value type="lightning" method="keysend">'
          '<podcast:valueRecipient name="yatapermanerd@getalby.com" type="node" address="0255fd18fde07f369aa31be4ca28cd3db47bab921745d99c6a931e8dd19d37b471" split="48" fee="false" customKey="696969" customValue="9" />'
          '<podcast:valueRecipient name="oshigood@rizful.com" type="lnaddress" address="oshigood@rizful.com" split="48" fee="false" customKey="lnurl_callback" customValue="https://rizful.com/lnurl_two/oshigood/get_invoice" />'
          '<podcast:valueRecipient name="awkwardbase95@walletofsatoshi.com" type="lnaddress" address="awkwardbase95@walletofsatoshi.com" split="4" fee="false" />'
          '</podcast:value>')
CHAN_VB = ('<podcast:value type="lightning" method="lnaddress">'
           '<podcast:valueRecipient name="Permanerd" type="lnaddress" address="yatapermanerd@getalby.com" split="99" fee="false" />'
           '<podcast:valueRecipient name="boostr@getalby.com" type="node" address="032870511bfa0309bab3ca1832ead69eed848a4abddbc4d50e55bb2157f9525e51" split="1" fee="false" customKey="696969" customValue="273" />'
           '</podcast:value>')
EP24_VB = CHAN_VB

def _yata_cache():
    c = bf.make_cache()
    ep1 = {"value_all": bf._parse_value_recipients(EP1_VB)}
    ep24 = {"value_all": bf._parse_value_recipients(EP24_VB)}
    c["guid_to_fountain"] = {"g1": ep1, "g24": ep24}
    c["num_to_rss_item"] = {"001": ep1, "024": ep24}
    c["fountain_id_to_rss_item"] = {}
    c["channel_value_all"] = bf._parse_value_recipients(CHAN_VB)
    return c


print("\nclaimed totals")
def boost(total_sats, our_sats, at="2026-04-01T00:00:00Z", source="keysend"):
    # A show-level boost against the channel block: our share is 0.99.
    i = bf._new_info(source, "ef" * 32, at, our_sats * 1000, total_sats * 1000, 1.0)
    return bf.bound_claimed_total(i, _yata_cache())
r = boost(5_000_000, 1)
check("a 1-sat payment claiming 5,000,000 is refused", r["total_sats"] < 10 and r["claimed_total_refused"])
check("…and says so in amount_method", "refused" in r["amount_method"])
check("an honest total stands", boost(1000, 990)["total_sats"] == 1000)
check("a total three times our share still stands", boost(3000, 1000)["total_sats"] == 3000)
check("a total over three times our share is rebuilt from our leg",
      boost(3100, 1000)["total_sats"] == round(1000 / 0.99))
check("a zap is never touched", boost(5_000_000, 1, source="zap")["total_sats"] == 5_000_000)
check("a stream total over the bound is rebuilt",
      bf.claimed_stream_total_sats(1, 5_000_000_000) == round(1 / bf.DIVISOR_V3))
check("an honest stream total stands", bf.claimed_stream_total_sats(800, 2_418_000) == 2418)
check("a stream total that is not a number is none", bf.claimed_stream_total_sats(800, "lots") == 800)


print("\nevent verification")
pk = PrivateKey()


def _signed(content, sk, tags, kind):
    """A signed event, built here: YATA's nostr_utils has no sign_event (upstream
    added it with its new boost bot, which was not ported)."""
    import hashlib, time
    pubkey, created_at = sk.public_key.hex(), int(time.time())
    eid = hashlib.sha256(json.dumps([0, pubkey, created_at, kind, tags, content],
                                    separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    return {"id": eid, "pubkey": pubkey, "created_at": created_at, "kind": kind, "tags": tags,
            "content": content, "sig": sk.sign(bytes.fromhex(eid)).hex()}


ev = _signed("hello", pk, [["p", "00" * 32]], 3)
check("a signed event verifies", nu.verify_event(ev, pk.public_key.hex(), kind=3))
check("someone else's author does not", not nu.verify_event(ev, "11" * 32))
check("the wrong kind does not", not nu.verify_event(ev, kind=0))
check("changed content does not", not nu.verify_event(dict(ev, content="bye")))
check("a changed id does not", not nu.verify_event(dict(ev, id="00" * 32)))
check("garbage does not", not nu.verify_event({"kind": 3}))


print("\nthe follow list")
real = nu.get_follow_list
nu.get_follow_list = lambda author, relays=None: ([], "", 0, [])
published = []
real_pub = nu.publish_to_nostr
nu.publish_to_nostr = lambda *a, **k: published.append(a)
check("no list found anywhere: nothing published", nu.follow_all([A], pk.bech32()) is False and not published)
nu.get_follow_list, nu.publish_to_nostr = real, real_pub


print("\nboost zap splits")
seen = []
real = nu.build_zap_split_tags
nu.build_zap_split_tags = lambda npubs, relays=None: seen.append(npubs) or []
nu.build_zap_splits_for_boost(A, [B, "npub1bad", A], pk.bech32())
me = nu.hex_to_npub(pk.public_key.hex())
check("the booster, the guests and the show, once each, nothing else", seen[-1] == [A, B, me])
nu.build_zap_splits_for_boost(None, None, pk.bech32())
check("an anonymous boost with no guests: the show alone", seen[-1] == [me])
nu.build_zap_split_tags = real

# ── YATA's totals from the feed from the show's start (2026-12-16) ──────────
print()
print("totals from YATA's value blocks, #1's keysend leg ours")
ALBY = "0255fd18fde07f369aa31be4ca28cd3db47bab921745d99c6a931e8dd19d37b471"
check("the custom record is parsed off #1's node leg",
      bf._parse_value_recipients(EP1_VB)[0].get("custom_key") == "696969"
      and bf._parse_value_recipients(EP1_VB)[0].get("custom_value") == "9")
check("#1's keysend leg (node + 696969/9) is ours",
      bf.is_our_value_recipient({"address": ALBY.upper(), "custom_key": "696969", "custom_value": "9"}))
check("the bare Alby node is not ours", not bf.is_our_value_recipient({"address": ALBY}))
check("the Alby node with another user's custom value is not ours",
      not bf.is_our_value_recipient({"address": ALBY, "custom_key": "696969", "custom_value": "10"}))
check("the bare node pubkey is not an OUR_VALUE_ADDRESS", ALBY not in bf.OUR_VALUE_ADDRESSES)

d, m = bf.resolve_divisor("2026-03-25T12:00:00Z", _yata_cache(), item_guid="g1", episode_number="001")
check(f"an early #1 boost: divisor 0.48 from the feed (got {d}, {m})",
      abs(d - 0.48) < 1e-9 and m == "rss split")
check("...so a 480-sat Permanerd leg sizes a 1000-sat boost", round(480 / d) == 1000)
d, m = bf.resolve_divisor("2026-03-25T12:00:00Z", _yata_cache(), show_level=True)
check(f"an early show boost: divisor 0.99 (got {d}, {m})", abs(d - 0.99) < 1e-9 and m == "rss split")
check("...so a 990-sat leg sizes a 1000-sat boost", round(990 / d) == 1000)
d, m = bf.resolve_divisor("2026-12-14T12:00:00Z", _yata_cache(), item_guid="g24", episode_number="024")
check(f"a current #24 boost is unchanged: 0.99 (got {d}, {m})", abs(d - 0.99) < 1e-9 and m == "rss split")
check("the era guard sits at the show's start",
      bf.SPLIT_CUTOFF_V3 == "2026-02-02T05:00:00Z"
      and bf.get_divisor("2026-03-25T12:00:00Z") == bf.DIVISOR_V3)

# ── Episode numbers the feed's guid cannot give (2026-12-16 rebuild) ───────
print()
print("episode numbers by Fountain id and by feed title")
def _titled_cache():
    c = bf.make_cache()
    items = {"g4": {"title": "#4 Abominable Farewell", "episode_number": "004"},
             "g22": {"title": "#22 Biochar with Normie", "episode_number": "022"},
             "g1": {"title": "#1 Decentralize Everything: Our YATA Origin Story", "episode_number": "001"}}
    c["guid_to_fountain"] = items
    c["num_to_rss_item"] = {v["episode_number"]: v for v in items.values()}
    c["fid_to_rss_item"] = {}
    c["episode_id_map"] = {"021": "LearnedId21xxxxxxxxx"}
    return c
check("#22's Fountain id gives 022 with no title",
      bf.episode_number_for(_titled_cache(), fountain_id="YcBjwqiomMmXBJyzuqhP") == "022")
check("an id the bots learned gives its number",
      bf.episode_number_for(_titled_cache(), fountain_id="LearnedId21xxxxxxxxx") == "021")
check("a keysend's bare 'Abominable Farewell' matches #4 by the feed's title",
      bf.episode_number_for(_titled_cache(), title="Abominable Farewell") == "004")
check("...case and spacing aside",
      bf.episode_number_for(_titled_cache(), title="  abominable   FAREWELL ") == "004")
check("Fountain's prefixed title without the number still matches",
      bf.episode_number_for(_titled_cache(), title="YATA - You Are The Algorithm • Biochar with Normie") == "022")
check("the '#N' in a title still wins", bf.episode_number_for(_titled_cache(), title="#4 Something Else") == "004")
check("a part of a title is not a match", bf.episode_number_for(_titled_cache(), title="Abominable") is None)
check("an unknown title is no number", bf.episode_number_for(_titled_cache(), title="Some Other Show Episode") is None)
check("Fountain's generic page title is no number",
      bf.episode_number_for(_titled_cache(), fountain_id="0VPv2LzBVts8tfLcVrJE",
                            title="Fountain: Podcasts & Music") is None)

import nostr_utils as _nu
class _Page:
    def __init__(self, t): self.text = t
_real_get = safe_fetch.safe_get
safe_fetch.safe_get = lambda url, **kw: _Page('<meta property="og:title" content="Fountain: Podcasts &amp; Music"/>')
check("the scraper reads Fountain's generic page title as no title",
      _nu.scrape_fountain_episode("https://fountain.fm/episode/0VPv2LzBVts8tfLcVrJE")[0] is None)
safe_fetch.safe_get = lambda url, **kw: _Page('<meta property="og:title" content="YATA - You Are The Algorithm • #22 Biochar with Normie • Listen on Fountain"/>')
check("...and a real one as its title",
      _nu.scrape_fountain_episode("https://fountain.fm/episode/YcBjwqiomMmXBJyzuqhP")[0]
      == "YATA - You Are The Algorithm • #22 Biochar with Normie")
safe_fetch.safe_get = _real_get

print()
if FAILURES:
    print(f"{len(FAILURES)} FAILURE(S)")
    sys.exit(1)
print("all hardening checks passed")

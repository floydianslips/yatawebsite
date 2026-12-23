#!/usr/bin/env python3
"""Offline regression test for the feed gate — the check that keeps another
show's boost off the YATA profile.

The node is a shared Lightning value-split recipient, so every incoming-payment
path has to positively identify our feed. That has failed three times, each
time in a different path (see "The feed gate" in bots/CLAUDE.md). This test
pins the two things that fail silently:

  1. the VERDICT SEMANTICS of feed_verdict — one OTHER vote is decisive, a
     missing or placeholder signal abstains rather than mismatching;
  2. the DISPATCH SHAPE of _classify_fountain_boost — every BOLT11 boost-page
     host either has a dedicated reader with its own gate, or goes through the
     generic unknown-host check. A host that reaches neither is the 2026-09-10
     bug (two Chad and Reeds boosts paged at truefans.fm, published as LB).

Since 2026-09-12 it also pins the feed REGISTRY (shared/feeds.py — one
description of a show, and the wallet allowlist that keeps a sub-wallet's
second leg of the same boost from becoming a second note), the UNROUTED log
every drop lands in, and the boost_session index the publisher dedupes legs by.

No network: requests.get is stubbed with canned pages. Run it from anywhere:

    python3 bots/shared/test_feed_gate.py
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import boost_formatter as bf  # noqa: E402
import feeds  # noqa: E402

FAILURES = []


def check(label, cond):
    print(f"  {'ok  ' if cond else 'FAIL'}  {label}")
    if not cond:
        FAILURES.append(label)


# ── 1. feed_verdict semantics ────────────────────────────────────────────────
def test_feed_verdict():
    print("feed_verdict")
    v = bf.lb_feed_verdict
    check("feed guid names LB -> match",
          v({"guid": bf.LB_FEED_GUID}) == bf.FEED_MATCH)
    check("feed id names LB -> match",
          v({"feed_id": bf.LB_FEED_ID}) == bf.FEED_MATCH)
    check("another show's title -> other",
          v({"title": "Chad and Reeds Podcast"}) == bf.FEED_OTHER)
    check("no signal at all -> absent",
          v({}) == bf.FEED_ABSENT)
    check("feedId '0' is absent, not a mismatch",
          v({"feed_id": "0"}) == bf.FEED_ABSENT)
    check("empty title abstains rather than voting other",
          v({"title": ""}) == bf.FEED_ABSENT)
    # OnlyBoosts sends its own episode page as `url` and feedId "0": the page
    # url abstains, so the title decides either way.
    ob = "https://onlyboosts.social/episode/9c2dddfa-47bb-41e0-a0d1-7c223aa91b07"
    check("OnlyBoosts page url + YATA title -> match",
          v(bf._keysend_feed_meta({"podcast": "YATA - You Are The Algorithm",
                                   "feedId": "0", "url": ob})) == bf.FEED_MATCH)
    check("OnlyBoosts page url + another show's title -> other",
          v(bf._keysend_feed_meta({"podcast": "Chad and Reeds Podcast",
                                   "feedId": "0", "url": ob})) == bf.FEED_OTHER)
    check("a real feed url still votes",
          v(bf._keysend_feed_meta({"url": "https://example.com/other.xml"}))
          == bf.FEED_OTHER)
    # Mixed signals are untrustworthy: one OTHER outvotes a MATCH.
    check("LB guid + another show's title -> other",
          v({"guid": bf.LB_FEED_GUID, "title": "Chad and Reeds Podcast"})
          == bf.FEED_OTHER)


# ── 2. host parsing ──────────────────────────────────────────────────────────
def test_host_matching():
    print("boost-page host matching")
    known = bf._is_known_boost_page_host
    check("fountain.fm is known", known("https://fountain.fm/episode/abc"))
    check("castamatic.com is known", known("https://castamatic.com/boost/abc"))
    check("a subdomain of a known host is known",
          known("https://www.castamatic.com/boost/abc"))
    check("truefans.fm is not known", not known("https://truefans.fm/x/y"))
    # A substring test on the URL — which is what the dispatch used to do —
    # lets an arbitrary host borrow a known host's reader AND its gate.
    check("a known host in the PATH does not count as that host",
          not known("https://evil.example/castamatic.com/boost/abc"))
    check("a known host in the QUERY does not count as that host",
          not known("https://evil.example/x?u=fountain.fm"))


# ── 3. the generic unknown-host page check ───────────────────────────────────
class _Resp:
    def __init__(self, text):
        self.text = text

    def raise_for_status(self):
        pass


def test_unknown_host_feed():
    print("unknown-host page check")
    pages = {
        # The real shape of the 2026-09-10 misfile: an app page for another
        # show. Names us nowhere.
        "https://truefans.fm/chad-and-reeds-podcast/6aa20397":
            '<title>TrueFans | Shows | 006.</title>'
            '<script>{"title":"Chad and Reeds Podcast"}</script>',
        # A hypothetical new app paging a genuine LB boost: the show name is
        # on the page, so the boost is ours.
        "https://newapp.example/boost/1":
            '<title>NewApp | Boost</title><h1>YATA - You Are The Algorithm</h1>',
        # Identity by feed guid rather than by name.
        "https://newapp.example/boost/2":
            f'<meta name="podcast-guid" content="{bf.LB_FEED_GUID}">',
    }
    real_get = bf.safe_get

    def fake_get(url, **kw):
        if url in pages:
            return _Resp(pages[url])
        raise OSError("unreachable")

    bf.safe_get = fake_get
    try:
        cache = {}
        f = bf._unknown_host_feed
        check("page for another show -> other",
              f("https://truefans.fm/chad-and-reeds-podcast/6aa20397", cache) == "other")
        check("page naming YATA -> lb",
              f("https://newapp.example/boost/1", cache) == "lb")
        check("page carrying the LB feed guid -> lb",
              f("https://newapp.example/boost/2", cache) == "lb")
        check("unreachable page -> unknown (never silently 'other')",
              f("https://newapp.example/boost/404", cache) == "unknown")
        # One fetch per URL per run: a batch of boosts from one app is cheap.
        calls = []
        bf.safe_get = lambda url, **kw: (calls.append(url), fake_get(url, **kw))[1]
        f("https://newapp.example/boost/1", cache)
        check("a verdict already in the cache is not re-fetched", not calls)
    finally:
        bf.safe_get = real_get


# ── 4. end-to-end: the two misfiled boosts, and a real LB one ────────────────
def test_classify_dispatch():
    print("classify_lb_tx dispatch")
    real_get = bf.safe_get

    def fake_get(url, **kw):
        if url.startswith("https://truefans.fm/"):
            return _Resp('<title>TrueFans | Shows | 006.</title>'
                         '<script>{"title":"Chad and Reeds Podcast"}</script>')
        raise OSError("unreachable")

    bf.safe_get = fake_get
    try:
        # A cache whose RSS index is already built (empty) so nothing reaches
        # the network but the boost page itself.
        cache = bf.make_cache()
        cache["guid_to_fountain"] = {}
        cache["num_to_rss_item"] = {}

        def classify(desc, ph):
            return bf.classify_lb_tx({
                "type": "incoming", "state": "settled", "description": desc,
                "paymentHash": ph, "settledAt": "2026-09-10T03:21:52Z",
                "amount": 527000,
            }, cache)

        tf = ("rss::payment::boost https://truefans.fm/chad-and-reeds-podcast/"
              "6aa20397a90daa0ed6b235cd?payment=50e507b4 Liberty Boost!")
        check("a boost paged on an unrecognized host for another show is dropped",
              classify(tf, "88ed6060" * 8) is None)

        # The stream path is fail-closed by construction — it matches only a
        # fountain.fm URL. Pin that, since it is why the truefans.fm STREAMS on
        # the node were never filed.
        ts = ("rss::payment::stream https://truefans.fm/chad-and-reeds-podcast/"
              "6aa20397a90daa0ed6b235cd")
        check("a stream on an unrecognized host is dropped",
              classify(ts, "ce362322" * 8) is None)
    finally:
        bf.safe_get = real_get


# ── 5. source scan: no BOLT11 host may be dispatched by substring ────────────
def test_no_substring_host_dispatch():
    print("source scan: host dispatch is parsed, not substring")
    src = (Path(bf.__file__).with_suffix(".py")).read_text(encoding="utf-8")
    body = src.split("def _classify_fountain_boost", 1)[1] \
              .split("\ndef _classify_castamatic_boost", 1)[0]
    for host in bf.KNOWN_BOOST_PAGE_HOSTS:
        # `"fountain.fm" in episode_url` matches any URL merely CONTAINING the
        # host, which both mis-routes the reader and skips that reader's gate.
        bad = re.search(rf'["\'][^"\']*{re.escape(host)}[^"\']*["\']\s+in\s+\w*episode_url',
                        body)
        check(f"{host} is not dispatched by a substring test on the URL", not bad)
    check("the unknown-host gate is wired into the BOLT11 boost path",
          "_is_known_boost_page_host" in body and "_unknown_host_feed" in body)
    check("an unreachable unknown host defers rather than publishing",
          "feed_unverified = True" in body)


# ── 6. the registry: one description of a show ──────────────────────────────
def test_registry():
    print("feed registry")
    import feeds
    lb = feeds.LB
    check("the classifier's LB constants are views onto the registry",
          bf.LB_FEED_GUID == lb.guid and bf.LB_FEED_ID == lb.feed_id
          and bf.LB_SHOW_ID == lb.fountain_show_id and bf.RSS_FEED == lb.feed_url
          and bf.LB_SHOW_TITLE == lb.title and bf.LB_PAGE_MARKERS == lb.page_markers)
    m = bf.LB_WEBSITE_RE.match("YATAEp028")
    check("the website comment regex still captures the episode number",
          m is not None and m.group(1) == "028"
          and bf.LB_WEBSITE_RE.match("YATAShow") is not None)
    check("another site's comment prefix is not ours",
          bf.LB_WEBSITE_RE.match("SoloPodEp001") is None)
    ident = feeds.identify_feed
    check("an LB keysend identifies as localbitcoiners",
          ident({"title": "YATA", "feed_id": "7778954"}) == "localbitcoiners")
    check("Chad and Reeds by podhome url with feedId 0",
          ident({"title": "Chad and Reeds Podcast", "feed_id": "0",
                 "feed_url": "https://serve.podhome.fm/rss/7c6f7875-2b73-491e-b32c-e2c8d6e91d53"})
          == "chad-and-reeds")
    check("Chad and Reed's second guid + apostrophe title is the same show",
          ident({"guid": "6ec986d8-5b37-5237-b801-30b1efb5846c",
                 "title": "Chad and Reed's Podcast"}) == "chad-and-reeds")
    check("Bowl After Bowl by guid alone",
          ident({"guid": "2d418249-453a-5714-8abc-5b657570b641"}) == "bowl-after-bowl")
    check("a Fountain show id is decisive on its own",
          ident({"fountain_show_id": "IFLdE3GAAG8B4knvF48F"}) == "chad-and-reeds"
          and ident({"fountain_show_id": lb.fountain_show_id}) == "localbitcoiners"
          and ident({"fountain_show_id": "nope"}) is None)
    check("an unregistered show is nobody's", ident({"title": "Homegrown Hits"}) is None)
    check("no signal is nobody's", ident({}) is None and ident(None) is None)
    check("mixed signals are nobody's (LB guid, Chad and Reeds title)",
          ident({"guid": lb.guid, "title": "Chad and Reeds Podcast"}) is None)
    ours = [f for f in feeds.FEEDS.values() if f.ours]
    check("YATA is the only show these bots publish for",
          [f.slug for f in ours] == ["localbitcoiners"])
    check("no two of our shows share an ingest wallet",
          sum(len(f.ingest_app_ids) for f in ours)
          == len(set().union(*(f.ingest_app_ids for f in ours))))
    check("the yatapermanerd sub-wallet (35) and direct keysends (None) are the ingest wallets",
          {35, None} <= lb.ingest_app_ids)
    check("the lb_v4v sub-wallet (57) is NOT an ingest wallet",
          57 not in lb.ingest_app_ids)


# ── 7. the wallet gate: one boost, two legs, one row ────────────────────────
def _offline_cache():
    cache = bf.make_cache()
    cache["guid_to_fountain"] = {}
    cache["num_to_rss_item"] = {}
    cache["channel_value_all"] = []
    return cache


def _no_network(url, **kw):
    raise OSError(f"test tried to reach the network: {url}")


LB_KEYSEND = {
    "type": "incoming", "state": "settled", "amount": 10_000_000,
    "paymentHash": "ab" * 32, "settledAt": "2026-09-11T21:00:00Z",
    "boostagram": {
        "action": "boost", "podcast": "YATA", "feedId": "7778954",
        "url": "https://serve.podhome.fm/rss/cb8c973f-ed99-4658-b0d8-51524529a31d",
        "episode": "Reducing Friction and Increasing Velocity builds Culture | Ep. 028",
        "message": "great show", "appName": "TestApp", "senderName": "tester",
        "valueMsatTotal": 10_000_000,
    },
}


def test_wallet_gate():
    print("wallet gate (feeds.LB.ingest_app_ids)")
    real_get = bf.safe_get
    bf.safe_get = _no_network
    try:
        cache = _offline_cache()
        on_sub = dict(LB_KEYSEND, appId=57)
        check("an LB boost that settled in the sub-wallet is not classified",
              bf.classify_lb_tx(on_sub, cache) is None)
        rec = cache["unrouted"][-1] if cache["unrouted"] else {}
        check("…and is logged as unrouted on the wallet path, attributed to LB",
              rec.get("path") == "wallet" and rec.get("app_id") == "57"
              and rec.get("feed") == "localbitcoiners" and rec.get("our_sats") == 10_000)
        check("the unrouted record has exactly the documented columns",
              set(rec) == set(bf.UNROUTED_COLUMNS))
        info = bf.classify_lb_tx(dict(LB_KEYSEND, appId=35), cache)
        check("the same boost in the host wallet is classified",
              info is not None and info["source"] == "keysend" and info["total_sats"] == 10_000)
        check("a direct keysend (no appId at all) is classified",
              bf.classify_lb_tx(dict(LB_KEYSEND), cache) is not None)
        n = len(cache["unrouted"])
        bf.classify_lb_tx({"type": "incoming", "state": "settled", "appId": 57,
                           "description": "", "amount": 21000, "paymentHash": "cd" * 32,
                           "settledAt": "2026-09-11T21:00:00Z"}, cache)
        check("a plain payment to the sub-wallet (a zap, a transfer) is not logged",
              len(cache["unrouted"]) == n)
        # The live 2026-09-14 test boost: the website's second leg, 32 sats
        # into the sub-wallet with the LNURL comment and nothing else.
        bf.classify_lb_tx({"type": "incoming", "state": "settled", "appId": 57,
                           "description": "YATAEp028", "amount": 32000,
                           "paymentHash": "ef" * 32, "settledAt": "2026-09-14T12:12:48Z"}, cache)
        rec = cache["unrouted"][-1]
        check("a website leg in the sub-wallet is logged as OUR show's second leg",
              rec["path"] == "wallet" and rec["feed"] == "localbitcoiners" and rec["our_sats"] == 32)
    finally:
        bf.safe_get = real_get


# ── 8. every drop is a record, and a URL-less BOLT11 boost is a drop ────────
def test_unrouted_records():
    print("unrouted records")
    real_get = bf.safe_get
    bf.safe_get = _no_network
    try:
        cache = _offline_cache()
        cr = dict(LB_KEYSEND, appId=35, paymentHash="ef" * 32)
        cr["boostagram"] = dict(LB_KEYSEND["boostagram"], podcast="Chad and Reeds Podcast",
                                feedId="0", url="https://serve.podhome.fm/rss/7c6f7875-2b73-491e-b32c-e2c8d6e91d53")
        check("a Chad and Reeds keysend in our wallet is still dropped by the feed gate",
              bf.classify_lb_tx(cr, cache) is None)
        rec = cache["unrouted"][-1] if cache["unrouted"] else {}
        check("…and the unrouted record names the show it belongs to",
              rec.get("path") == "keysend" and rec.get("feed") == "chad-and-reeds"
              and rec.get("feed_title") == "Chad and Reeds Podcast")

        bare = {"type": "incoming", "state": "settled", "appId": 35, "amount": 5_000_000,
                "description": "rss::payment::boost", "paymentHash": "01" * 32,
                "settledAt": "2026-09-11T21:00:00Z"}
        check("a BOLT11 boost with no boost page URL is dropped, not published empty",
              bf.classify_lb_tx(bare, cache) is None)
        rec = cache["unrouted"][-1] if cache["unrouted"] else {}
        check("…and is logged on the bolt11 path", rec.get("path") == "bolt11"
              and rec.get("payment_hash") == "01" * 32)
        check("record_unrouted with no cache is a harmless no-op",
              bf.record_unrouted(None, bare, "bolt11", "x") is None)

        # The recurring live case: a Chad and Reeds boost that arrives through
        # Fountain. The page gate refuses it; the record should name the show.
        def fountain_page(url, **kw):
            if url.startswith("https://fountain.fm/episode/"):
                return _Resp('<a href="https://fountain.fm/show/IFLdE3GAAG8B4knvF48F">show</a>')
            raise OSError("unreachable")
        bf.safe_get = fountain_page
        cr_fountain = {"type": "incoming", "state": "settled", "appId": 35, "amount": 33000,
                       "description": "rss::payment::boost https://fountain.fm/episode/G8YZMq5ImH5H98L3BMuy hi",
                       "paymentHash": "45" * 32, "settledAt": "2026-09-13T23:12:58Z"}
        check("a Chad and Reeds boost arriving through Fountain is dropped",
              bf.classify_lb_tx(cr_fountain, cache) is None)
        rec = cache["unrouted"][-1] if cache["unrouted"] else {}
        check("…and the record names Chad and Reeds from the page's show id",
              rec.get("path") == "bolt11" and rec.get("feed") == "chad-and-reeds")
        cr_stream = dict(cr_fountain, paymentHash="67" * 32,
                         description="rss::payment::stream https://fountain.fm/episode/G8YZMq5ImH5H98L3BMuy")
        check("the same show's Fountain stream is dropped and named too",
              bf.classify_lb_tx(cr_stream, cache) is None
              and cache["unrouted"][-1].get("feed") == "chad-and-reeds")
    finally:
        bf.safe_get = real_get


# ── 9. a website leg carries its boost_session; sessions index legs ─────────
def test_boost_session():
    print("boost_session on website legs")
    real_get = bf.safe_get
    bf.safe_get = _no_network
    try:
        cache = _offline_cache()
        ph = "23" * 32
        cache["kind_30078"][ph] = {
            "content": "hello from the site",
            "tags": [["d", ph], ["sender", ""], ["amount", "330000"], ["amount_total", "1000000"],
                     ["recipient", "YATA_HOST1_LN_ADDRESS"], ["boost_session", "sess-1"],
                     ["item_guid", "guid-028"], ["episode_title", "Ep. 028"]],
        }
        cache["kind_30078_by_d"]["sess-1"] = []
        tx = {"type": "incoming", "state": "settled", "appId": 35, "amount": 330000,
              "description": "YATAEp028", "paymentHash": ph,
              "settledAt": "2026-09-11T21:00:00Z"}
        info = bf.classify_lb_tx(tx, cache)
        check("a website leg is classified and carries its boost_session",
              info is not None and info["source"] == "website"
              and info.get("boost_session") == "sess-1")

        ev = {}
        bf.record_published_event(ev, "h1", "e1", "2026-09-11T21:00:00Z", boost_session="sess-1")
        bf.record_published_event(ev, "h2", "e1", "2026-09-11T21:00:01Z",
                                  boost_session="sess-1", sibling_of="h1")
        bf.record_published_event(ev, "h3", "e3", "2026-09-11T21:00:02Z")
        check("published_sessions maps a session to the leg whose note was published",
              bf.published_sessions(ev) == {"sess-1": "h1"})
        check("a sibling record keeps the parent's event id",
              ev["h2"]["event_id"] == "e1" and ev["h2"]["sibling_of"] == "h1")
        check("records without a session are unchanged in shape",
              set(ev["h3"]) == {"event_id", "settled_at", "published_at"})
    finally:
        bf.safe_get = real_get


def test_podhome_move():
    """The feed moved to Podhome on 2026-11-25. Both URLs name LB (the old one
    rides every pre-move boostagram), and an item's Fountain id comes from
    contentLink, else a fountain.fm/episode/ <link>, else nothing."""
    print("podhome move")
    lb = bf.LB
    for u in ("https://serve.podhome.fm/rss/cb8c973f-ed99-4658-b0d8-51524529a31d",):
        check(f"feed url {u} → LB",
              bf.feed_verdict({"feed_url": u, "title": "YATA"},
                              lb.identity()) == bf.FEED_MATCH)
        check(f"feed url {u} → identify_feed localbitcoiners",
              bf.identify_feed({"feed_url": u}) == "localbitcoiners")
    for fid in ("7778954",):
        check(f"PI feed id {fid} → LB",
              bf.feed_verdict({"feed_id": fid, "title": "YATA"},
                              lb.identity()) == bf.FEED_MATCH)
    check("primary feed_url is Podhome",
          lb.feed_url == "https://serve.podhome.fm/rss/cb8c973f-ed99-4658-b0d8-51524529a31d")
    fid = bf._item_fountain_id
    check("contentLink wins over <link>",
          fid('<link>https://fountain.fm/episode/BBB</link>'
              '<podcast:contentLink href="https://fountain.fm/episode/AAA">x</podcast:contentLink>') == "AAA")
    check("Fountain <link> alone → its id",
          fid("<link>https://fountain.fm/episode/HNqXnzeY6eLR0cIFPkuz</link>") == "HNqXnzeY6eLR0cIFPkuz")
    check("non-Fountain <link> (Ep. 001's nostree.me) → None",
          fid("<link>https://nostree.me/npub1cvcgs83gw6pc</link>") is None)
    check("site <link> → None", fid("<link>https://youarethealgo.com/</link>") is None)
    check("no link at all → None", fid("<title>x</title>") is None)


def test_episode_page_link():
    """The 🔗 line is the site's /ep### page whenever the episode is known, for
    every source (byte-identical to the site-signed show note), and the boost's
    own URL otherwise."""
    print("episode page link")
    epu = bf.episode_page_url
    check("padded number → /ep038", epu({"episode_number": "038"}) == "https://youarethealgo.com/ep038")
    check("unpadded number → /ep001", epu({"episode_number": "1"}) == "https://youarethealgo.com/ep001")
    check("show-level → None", epu({"episode_number": "038", "show_level": True}) is None)
    check("no number → None", epu({"episode_number": None}) is None)
    check("non-numeric → None", epu({"episode_number": "abc"}) is None)
    check("Ep. 001's Fountain title (no number) → /ep001",
          epu({"episode_number": None, "episode_id": "",
               "episode_title": "YATA • 001. Starting and Growing Meetups"})
          == "https://youarethealgo.com/ep001")
    base = {"message": "", "total_sats": 111, "app_name": "Fountain", "sender_npub": None,
            "sender_name": "", "source": "fountain_boost", "guests": [],
            "episode_title": "YATA • Ep. 038", "legs_failed": 0}
    note = bf.format_note_from_info({**base, "episode_number": "038",
                                     "episode_url": "https://fountain.fm/episode/HNqXnzeY6eLR0cIFPkuz"})
    check("Fountain boost prints the site page, not Fountain",
          "\n🔗 https://youarethealgo.com/ep038\n" in note and "fountain.fm/episode" not in note)
    note = bf.format_note_from_info({**base, "episode_number": "038", "episode_url": None,
                                     "source": "website", "app_name": "youarethealgo.com"})
    check("website boost with no Fountain id still gets the line",
          "\n🔗 https://youarethealgo.com/ep038\n" in note)
    show = bf.LB_SHOW_URL      # what _classify_keysend sets for a show-level boost
    note = bf.format_note_from_info({**base, "episode_number": None, "show_level": True,
                                     "episode_title": "", "episode_url": show})
    check("show-level keeps its URL", f"\n🔗 {show}\n" in note)
    note = bf.format_note_from_info({**base, "episode_number": None, "episode_url": None})
    check("unknown episode with no URL prints no 🔗 line", "🔗" not in note)


# ── YATA titles carry "#N", LB's "Ep. N" / "001." ───────────────────────────
def test_extract_episode_number():
    print("_extract_episode_number")
    cases = [
        ("#14 Microwave Me", "014"),
        ("YATA - You Are The Algorithm \u2022 #14 Microwave Me", "014"),
        ("# 7 Title", "007"),
        ("#123 Three digits", "123"),
        ("Local Bitcoiners \u2022 Austin w/Guest | Ep. 042", "042"),
        ("001. The first one", "001"),
        ("A title with no number", None),
        ("", None),
    ]
    for title, want in cases:
        got = bf._extract_episode_number(title)
        check(f"{title!r} -> {want!r} (got {got!r})", got == want)


# ── the episode number comes from the feed by guid, the title is the fallback ─
def test_episode_number_by_guid():
    print("episode_number_for")
    check("<itunes:episode> read and padded",
          bf._item_episode_tag("<title>x</title><itunes:episode>14</itunes:episode>") == "014")
    check("<podcast:episode> when there is no itunes tag",
          bf._item_episode_tag('<podcast:episode display="x">7</podcast:episode>') == "007")
    check("no episode tag -> None", bf._item_episode_tag("<title>#14 x</title>") is None)
    # The feed's tag wins over a title that says something else.
    rss = ("<rss><channel><title>YATA</title>"
           "<item><title>#14 Microwave Me</title><guid>g-14</guid>"
           "<link>https://fountain.fm/episode/FID14</link>"
           "<itunes:episode>14</itunes:episode></item>"
           "<item><title>Odd title #99</title><guid>g-15</guid>"
           "<link>https://fountain.fm/episode/FID15</link>"
           "<itunes:episode>15</itunes:episode></item>"
           "<item><title>#3 No tag</title><guid>g-3</guid></item>"
           "</channel></rss>")
    real_get = bf.requests.get
    bf.requests.get = lambda url, **kw: _Resp(rss)
    try:
        cache = bf.make_cache()
        f = bf.episode_number_for
        check("guid -> the feed's tag", f(cache, item_guid="g-14") == "014")
        check("guid's tag beats a title naming another number",
              f(cache, item_guid="g-15", title="Odd title #99") == "015")
        check("Fountain id -> the feed's tag", f(cache, fountain_id="FID15") == "015")
        check("item without a tag -> its title", f(cache, item_guid="g-3") == "003")
        check("guid the feed does not list -> title fallback",
              f(cache, item_guid="nope", title="#21 Later") == "021")
        check("no guid, no id -> title", f(cache, title="#8 Eight") == "008")
        check("nothing at all -> None", f(cache) is None)
    finally:
        bf.requests.get = real_get


# ── 10. the site's keysend leg and its richer LNURL comment (2026-12-17) ─────
def _tlv_tx(bg, ph, desc=""):
    import json as _j
    return {"type": "incoming", "state": "settled", "appId": 35, "amount": 330000,
            "description": desc, "paymentHash": ph, "settledAt": "2026-12-17T12:00:00Z",
            # Hub's typed boostagram keeps only the fields it knows
            "boostagram": {"action": "boost", "appName": bg.get("app_name"),
                           "podcast": bg.get("podcast"), "message": bg.get("message"),
                           "senderName": bg.get("sender_name"),
                           "valueMsatTotal": bg.get("value_msat_total")},
            "metadata": {"tlv_records": [
                {"type": 7629169, "value": _j.dumps(bg).encode().hex()},
                {"type": 696969, "value": b"35".hex()}]}}


def test_website_keysend():
    print("website keysend leg + rich comment")
    real_get = bf.safe_get
    bf.safe_get = _no_network
    try:
        m = bf.LB_WEBSITE_RE.match("YATAEp028 | From: Josh | great show")
        check("the rich comment still matches and captures the episode",
              m is not None and m.group(1) == "028")
        check("YATAShow with a suffix matches",
              bf.LB_WEBSITE_RE.match("YATAShow | hi") is not None)
        check("a longer number or a glued word does not match",
              bf.LB_WEBSITE_RE.match("YATAEp0281") is None
              and bf.LB_WEBSITE_RE.match("YATAShowtime") is None)

        bg = {"action": "boost", "app_name": "YATA", "value_msat": 330000,
              "value_msat_total": 1000000, "message": "rss::payment::boost not a url",
              "sender_name": "Josh", "podcast": "YATA - You Are The Algorithm",
              "episode": "Ep. 028", "guid": bf.LB_FEED_GUID, "episode_guid": "guid-028",
              "feedID": 7778954, "url": bf.RSS_FEED, "uuid": "sess-ks",
              "yata_tag": "YATAEp028"}
        check("the raw boostagram is read from metadata.tlv_records",
              bf.raw_boostagram_from_tx(_tlv_tx(bg, "aa" * 32)).get("yata_tag") == "YATAEp028")
        check("junk tlv hex reads as {}",
              bf.raw_boostagram_from_tx({"metadata": {"tlv_records": [{"type": 7629169, "value": "zz"}]}}) == {})
        check("a suffixed yata_tag is refused",
              bf.website_keysend_match({"yata_tag": "YATAEp028 | x"}) is None)

        # with the 30078 on relays
        cache = _offline_cache()
        ph = "45" * 32
        cache["kind_30078"][ph] = {
            "content": "great show",
            "tags": [["d", ph], ["sender", ""], ["amount", "330000"], ["amount_total", "1000000"],
                     ["recipient", "yatapermanerd@getalby.com"], ["boost_session", "sess-ks"],
                     ["item_guid", "guid-028"], ["episode_title", "Ep. 028"]],
        }
        cache["kind_30078_by_d"]["sess-ks"] = []
        info = bf.classify_lb_tx(_tlv_tx(bg, ph, desc=bg["message"]), cache)
        check("a site keysend leg goes down the website path, not keysend or fountain",
              info is not None and info["source"] == "website"
              and info.get("episode_number") == "028"
              and info.get("boost_session") == "sess-ks"
              and info.get("message") == "great show")

        # no 30078: the TLV stands in
        cache = _offline_cache()
        ph2 = "46" * 32
        cache["kind_30078"][ph2] = None
        cache["kind_30078_by_d"]["sess-ks"] = []
        info = bf.classify_lb_tx(_tlv_tx(bg, ph2), cache)
        check("…and with no 30078 it is still a website boost, read from the TLV",
              info is not None and info["source"] == "website"
              and info.get("boost_session") == "sess-ks"
              and info.get("message") == bg["message"]
              and info.get("sender_npub") is None
              and info["total_sats"] == 1000)

        # the invoice leg's comment with the Helipad link after the tag
        cache = _offline_cache()
        ph3 = "48" * 32
        cache["kind_30078"][ph3] = {
            "content": "hi", "tags": [["d", ph3], ["sender", ""], ["amount", "330000"],
                                      ["boost_session", "sess-inv"], ["item_guid", "guid-028"]]}
        cache["kind_30078_by_d"]["sess-inv"] = []
        desc = "YATAEp028 | rss::payment::boost https://tardbox.com/boost/01JX | From: Josh | hi"
        tx = {"type": "incoming", "state": "settled", "appId": 35, "amount": 330000,
              "description": desc, "paymentHash": ph3, "settledAt": "2026-12-17T12:00:00Z"}
        info = bf.classify_lb_tx(tx, cache)
        check("an invoice comment carrying the Helipad link is still a website boost",
              info is not None and info["source"] == "website"
              and info.get("episode_number") == "028")

        # an ordinary app keysend is untouched
        plain = dict(bg)
        plain.pop("yata_tag")
        info = bf.classify_lb_tx(_tlv_tx(plain, "47" * 32), _offline_cache())
        check("a keysend without yata_tag still classifies as keysend",
              info is not None and info["source"] == "keysend")
    finally:
        bf.safe_get = real_get


# ── 11. a QR boost paid whole into the Splits sub-wallet (2026-12-23) ────────
def test_splits_wallet():
    print("splits sub-wallet")
    real_get, real_id = bf.safe_get, feeds.SPLITS_APP_ID
    bf.safe_get = _no_network
    ph = "51" * 32
    desc = "YATAEp028 | rss::payment::boost https://youarethealgo.com/boostagram/" + "a" * 32 + " | From: Josh | hi"
    tx = {"type": "incoming", "state": "settled", "appId": 77, "amount": 1_000_000,
          "description": desc, "paymentHash": ph, "settledAt": "2026-12-23T12:00:00Z"}

    def cache_with(total):
        c = _offline_cache()
        c["kind_30078"][ph] = {"content": "hi", "tags": [
            ["d", ph], ["sender", ""], ["amount", str(total)], ["amount_total", str(total)],
            ["boost_session", "sess-sp"], ["item_guid", "guid-028"]]}
        c["kind_30078_by_d"]["sess-sp"] = []
        return c
    try:
        feeds.SPLITS_APP_ID = None
        check("unregistered: ignored like any other wallet", bf.classify_lb_tx(tx, cache_with(1_000_000)) is None)
        feeds.SPLITS_APP_ID = 77
        info = bf.classify_lb_tx(tx, cache_with(1_000_000))
        check("registered: one website boost, for the whole amount",
              info is not None and info["source"] == "website" and info["total_sats"] == 1000
              and info["our_sats"] == 1000 and info["episode_number"] == "028" and info["message"] == "hi")
        info = bf.classify_lb_tx(tx, cache_with(2_500_000))
        check("a 30078 claiming more than landed is not believed", info["total_sats"] == 1000)
        for d in ("YATA splits, ep 28: the show's share", "", "hello"):
            for app in (35, 77):
                move = dict(tx, appId=app, amount=660_000, description=d, descriptionHash="cd" * 32,
                            paymentHash="52" * 32)
                c = _offline_cache()
                c["kind_30078"]["52" * 32] = None
                check(f"no second boost from {d!r} in wallet {app}", bf.classify_lb_tx(move, c) is None)
    finally:
        bf.safe_get, feeds.SPLITS_APP_ID = real_get, real_id


def main():
    for t in (test_feed_verdict, test_host_matching, test_unknown_host_feed,
              test_classify_dispatch, test_no_substring_host_dispatch,
              test_registry, test_wallet_gate, test_unrouted_records,
              test_boost_session, test_podhome_move,
              test_episode_page_link, test_extract_episode_number,
              test_episode_number_by_guid, test_website_keysend, test_splits_wallet):
        t()
        print()
    if FAILURES:
        print(f"{len(FAILURES)} FAILURE(S):")
        for f in FAILURES:
            print(f"  - {f}")
        return 1
    print("all feed-gate checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())

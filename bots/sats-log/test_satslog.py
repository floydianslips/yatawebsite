#!/usr/bin/env python3
"""Regression checks for the sats-log side of the feed gate and the value-split
bucket map.

Three things fail silently if missed, and this pins each:

  1. STREAMS ARE GATED. Keysend and Castamatic streams bypass the classifier,
     and until 2026-09-12 a stream on another feed was booked as a Local
     Bitcoiners show-level row — which put Chad and Reeds streamers on the LB
     supporters wall. Now it is dropped (and logged as unrouted), with the one
     deliberate exception of the Ep 009 livestream window.
  2. THE BUCKET MAP COVERS THE FEED. An address in a <podcast:value> block
     that BUCKET_BY_ADDRESS doesn't know is booked as a guest, silently. The
     channel block is all house addresses, so every one of them must be
     mapped. (Network: reads the live feed. Fails loudly if it can't.)
  3. THE WEBSITE REDIRECT MIRROR. WEBSITE_RECIPIENT_OVERRIDES restates the
     widget's LNADDRESS_OVERRIDES so a website row records where its sats
     actually went. The two are compared by reading the widget source; when
     one side has moved and the other hasn't, this is red on whichever side
     is behind. (Skipped with a note when the widget source isn't beside us.)

Run it from anywhere:

    python3 bots/sats-log/test_satslog.py
"""

import re
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "shared"))
sys.path.insert(0, str(HERE))
import local_bitcoiners_satslog as sl  # noqa: E402
import boost_formatter as bf  # noqa: E402
import feeds  # noqa: E402

FAILURES = []


def check(label, cond):
    print(f"  {'ok  ' if cond else 'FAIL'}  {label}")
    if not cond:
        FAILURES.append(label)


def _tx(ph, settled="2026-09-09T21:00:00Z", app_id=4):
    return {"paymentHash": ph, "settledAt": settled, "amount": 33000,
            "appId": app_id, "boostagram": {"action": "stream"}}


def _rec(feed_title, ph, **kw):
    rec = {
        "source": "keysend_stream", "app": "TestApp", "settled_at": "2026-09-09T21:00:00Z",
        "our_sats": 33, "total_sats": 100, "sender_npub": "", "sender_name": "Sir TJ",
        "feed_title": feed_title, "feed_guid": "", "ep_title": "", "item_guid": "",
        "_tx": _tx(ph),
    }
    rec.update(kw)
    return rec


# ── 1. stream gate ───────────────────────────────────────────────────────────
def test_stream_gate():
    print("stream gate")
    check("sats-log's feed constants are views onto the registry",
          sl.LB_FEED_GUID == feeds.LB.guid and sl.LB_FEED_TITLE == feeds.LB.title.lower())

    ep_meta = {"028": ("fid028", "Ep. 028 title")}
    cr  = _rec("Chad and Reeds Podcast", "a" * 64, ep_title="006. something")
    lb  = _rec("YATA", "b" * 64, ep_title="Velocity | Ep. 028")
    bab = _rec("Bowl After Bowl", "c" * 64, settled_at="2026-05-02T01:00:00Z")
    bab["_tx"] = _tx("c" * 64, settled="2026-05-02T01:00:00Z")
    absent = _rec("", "d" * 64)
    cm = _rec("Chad and Reeds Podcast", "e" * 64, source="castamatic_stream",
              feed_guid="7c6f7875-2b73-491e-b32c-e2c8d6e91d53")

    r = sl.resolve_stream_episode
    check("a Chad and Reeds keysend stream is dropped", r(cr, {}, ep_meta) is None)
    check("a Chad and Reeds Castamatic stream (by guid) is dropped", r(cm, {}, ep_meta) is None)
    check("an LB stream resolves to its episode",
          r(lb, {}, ep_meta) == ("fid028", "028", "Ep. 028 title", False))
    check("a Bowl After Bowl stream inside the Ep 009 window is Ep 009",
          (r(bab, {}, ep_meta) or ("", "", "", True))[1] == "009")
    check("a stream with no feed signal is dropped, not booked show-level",
          r(absent, {}, ep_meta) is None)
    check("stream_feed names the show a dropped stream belongs to",
          sl.stream_feed(cr) == "chad-and-reeds" and sl.stream_feed(lb) == "localbitcoiners"
          and sl.stream_feed(absent) is None)

    real_index = sl.build_rss_item_index
    sl.build_rss_item_index = lambda cache: {}   # offline
    try:
        rows, dropped = sl.build_node_stream_rows([cr, lb, bab, absent, cm], ep_meta)
    finally:
        sl.build_rss_item_index = real_index
    check("build_node_stream_rows keeps only our streams",
          len(rows) == 2 and {r_["episode_num"] for r_ in rows} == {"028", "009"})
    check("…and hands back every dropped record for the unrouted log",
          [d["_tx"]["paymentHash"][0] for d in dropped] == ["a", "d", "e"])
    check("no stream row is booked show-level for another feed any more",
          not any(r_["show_level"] == "true" for r_ in rows))


# ── 2. the unrouted writer ───────────────────────────────────────────────────
def test_write_unrouted():
    print("unrouted.csv writer")
    real_path = sl.UNROUTED_CSV
    with tempfile.TemporaryDirectory() as d:
        sl.UNROUTED_CSV = Path(d) / "unrouted.csv"
        try:
            a = bf.record_unrouted({}, _tx("a" * 64, app_id=57), "wallet", "not an ingest wallet")
            b = bf.record_unrouted({}, _tx("b" * 64, settled="2026-09-10T00:00:00Z"), "keysend",
                                   "feed verdict other",
                                   feed_meta={"title": "Chad and Reeds Podcast"})
            check("first write records both", sl.write_unrouted([a, b]) == (2, 2))
            check("a second run with the same records adds nothing",
                  sl.write_unrouted([a, b]) == (0, 2))
            c = bf.record_unrouted({}, _tx("c" * 64), "bolt11", "no page URL")
            check("a new hash is appended", sl.write_unrouted([c, a]) == (1, 3))
            text = sl.UNROUTED_CSV.read_text(encoding="utf-8")
            lines = text.splitlines()
            check("header is the documented column set",
                  lines[0] == ",".join(bf.UNROUTED_COLUMNS))
            check("newest first", lines[1].startswith("2026-09-10T00:00:00Z," + "b" * 64))
            check("the record names the feed it belongs to",
                  ",chad-and-reeds,Chad and Reeds Podcast," in lines[1])
            check("a record with no hash is ignored, not written",
                  sl.write_unrouted([dict(a, payment_hash="")]) == (0, 3))
        finally:
            sl.UNROUTED_CSV = real_path


# ── 3. bucket map covers the channel block (network) ─────────────────────────
def test_channel_block_bucket_map():
    print("bucket map vs the live channel value block")
    blocks = sl.load_rss_value_blocks()
    chan = (blocks or {}).get("__channel__") or []
    check("the feed's channel value block was read", bool(chan))
    missing = [r["address"] for r in chan
               if r["address"].lower() not in sl.BUCKET_BY_ADDRESS]
    check(f"every channel-block address is in BUCKET_BY_ADDRESS "
          f"(block: {[r['address'] for r in chan]})", chan and not missing)
    check("YATA's one address buckets to the host column and is a divisor address",
          sl.BUCKET_BY_ADDRESS.get("yatapermanerd@getalby.com") == "reed_sats"
          and "yatapermanerd@getalby.com" in bf.OUR_VALUE_ADDRESSES)


def test_oshi_bucket():
    """Oshi's leg (episodes 1 and 2) books in rev_sats, the column the stats
    page labels Oshi, both for a fresh row and for a row whose recorded split
    put it with the guests once --resplit-episode forgets that split."""
    print("Oshi's address -> rev_sats")
    check("oshigood@rizful.com buckets to rev_sats",
          sl.BUCKET_BY_ADDRESS.get("oshigood@rizful.com") == "rev_sats")
    check("...case-insensitively",
          sl._buckets_from_recipients([{"address": "OshiGood@Rizful.com", "weight": 1}])
          == {**{c: 0.0 for c in sl.SPLIT_COLUMNS}, "rev_sats": 100.0})
    check("Oshi's leg is not ours (stays out of the divisor addresses)",
          "oshigood@rizful.com" not in bf.OUR_VALUE_ADDRESSES)

    # #2's item block as the feed publishes it.
    ep2 = sl._parse_value_block_xml(
        '<podcast:value type="lightning" method="lnaddress">'
        '<podcast:valueRecipient name="Permanerd" type="lnaddress" address="yatapermanerd@getalby.com" split="45" />'
        '<podcast:valueRecipient name="Oshi" type="lnaddress" address="oshigood@rizful.com" split="45" />'
        '<podcast:valueRecipient name="TIP_NZ" type="lnaddress" address="02682b7c86f474d082fa9d274c3751291225448468691784c6f112187de975a8c2" split="10" />'
        '</podcast:value>')
    rss = {"002": ep2, "__channel__": [{"address": "yatapermanerd@getalby.com", "weight": 100}]}

    def row(ph="ph-oshi-1", ep="002", total="1000"):
        return {"payment_hash": ph, "kind": "boost", "source": "fountain_boost",
                "settled_at": "2026-05-01T12:00:00Z", "show_level": "false",
                "episode_num": ep, "total_sats": total}

    fresh = [row()]
    sl.apply_value_splits(fresh, rss, [], {})
    r = fresh[0]
    check(f"a rebuild from scratch splits #2 45/45/10 reed/rev/guests "
          f"(got {r['reed_sats']}/{r['rev_sats']}/{r['guests_sats']})",
          (r["reed_sats"], r["rev_sats"], r["guests_sats"]) == (450, 450, 100))

    # A row recorded before the mapping: Oshi's 45% sat in guests_sats.
    old = {**row(), "reed_sats": "450", "rev_sats": "0", "aquafox_sats": "0",
           "guests_sats": "550", "fountain_sats": "0", "app_fee_sats": "0",
           "split_source": "rss(episode_002)"}
    other = {**row(ph="ph-other", ep="003"), "reed_sats": "0", "rev_sats": "0",
             "aquafox_sats": "0", "guests_sats": "1000", "fountain_sats": "0",
             "app_fee_sats": "0", "split_source": "rss(channel)"}
    existing = [old, other]

    kept = [dict(x) for x in existing]
    sl.apply_value_splits(kept, rss, [], sl.snapshot_existing_splits(existing))
    check("without --resplit-episode the recorded split stands",
          kept[0]["guests_sats"] == 550 and kept[0]["rev_sats"] == 0)

    snap = sl.snapshot_existing_splits(existing)
    n = sl.forget_splits_for_episodes(snap, existing, {"002"})
    check("--resplit-episode 2 forgets exactly #2's one row", n == 1)
    redone = [dict(x) for x in existing]
    sl.apply_value_splits(redone, rss, [], snap)
    check(f"...which resolves again into rev_sats "
          f"(got {redone[0]['reed_sats']}/{redone[0]['rev_sats']}/{redone[0]['guests_sats']})",
          (redone[0]["reed_sats"], redone[0]["rev_sats"], redone[0]["guests_sats"]) == (450, 450, 100))
    check("...and another episode's row keeps its recorded split",
          redone[1]["guests_sats"] == 1000 and redone[1]["split_source"] == "rss(channel)")
    check("no episodes named, nothing forgotten",
          sl.forget_splits_for_episodes(sl.snapshot_existing_splits(existing), existing, set()) == 0)


def test_feed_splits_from_the_start():
    """#1's Permanerd keysend leg books to Permanerd's column by node AND
    custom record (never the bare shared node), and a YATA row dated before
    LB's 2026-04-20 boundary takes the feed's split, not LB's 49/49/2."""
    print("#1's split and the feed from the show's start")
    ep1 = sl._parse_value_block_xml(
        '<podcast:value type="lightning" method="keysend">'
        '<podcast:valueRecipient name="yatapermanerd@getalby.com" type="node" address="0255fd18fde07f369aa31be4ca28cd3db47bab921745d99c6a931e8dd19d37b471" split="48" fee="false" customKey="696969" customValue="9" />'
        '<podcast:valueRecipient name="oshigood@rizful.com" type="lnaddress" address="oshigood@rizful.com" split="48" fee="false" customKey="lnurl_callback" customValue="https://rizful.com/lnurl_two/oshigood/get_invoice" />'
        '<podcast:valueRecipient name="awkwardbase95@walletofsatoshi.com" type="lnaddress" address="awkwardbase95@walletofsatoshi.com" split="4" fee="false" />'
        '</podcast:value>')
    check("the custom record is parsed off a node leg",
          ep1[0].get("custom_key") == "696969" and ep1[0].get("custom_value") == "9")
    rss = {"001": ep1, "__channel__": [{"address": "yatapermanerd@getalby.com", "weight": 99},
           {"address": "032870511bfa0309bab3ca1832ead69eed848a4abddbc4d50e55bb2157f9525e51", "weight": 1}]}

    def row(settled, ep="001", source="fountain_boost", show="false", ph="ph-ep1"):
        return {"payment_hash": ph, "kind": "boost", "source": source,
                "settled_at": settled, "show_level": show,
                "episode_num": ep, "total_sats": "1000"}

    rules = sl.load_value_splits()
    for source in ("fountain_boost", "website"):
        rows = [row("2026-05-01T12:00:00Z", source=source)]
        sl.apply_value_splits(rows, rss, rules, {})
        r = rows[0]
        check(f"{source}: #1 books 48/48/4 Permanerd/Oshi/guests "
              f"(got {r['reed_sats']}/{r['rev_sats']}/{r['guests_sats']})",
              (r["reed_sats"], r["rev_sats"], r["guests_sats"]) == (480, 480, 40))

    alby = "0255fd18fde07f369aa31be4ca28cd3db47bab921745d99c6a931e8dd19d37b471"
    check("the shared node with another custom value is a guest",
          sl._bucket_of({"address": alby, "custom_key": "696969", "custom_value": "10"}) == "guests_sats")
    check("the shared node bare is a guest",
          sl._bucket_of({"address": alby}) == "guests_sats")
    check("the shared node is not mapped in the bare-address map",
          alby not in sl.BUCKET_BY_ADDRESS)

    early = [row("2026-03-25T12:00:00Z"),
             row("2026-03-25T12:00:00Z", ep="", show="true", ph="ph-show")]
    sl.apply_value_splits(early, rss, rules, {})
    e, sh = early
    check(f"a #1 boost of 2026-03-25 takes the feed's split, not 49/49/2 "
          f"(got {e['reed_sats']}/{e['rev_sats']}/{e['guests_sats']}/{e['fountain_sats']}, {e['split_source']})",
          (e["reed_sats"], e["rev_sats"], e["guests_sats"], e["fountain_sats"]) == (480, 480, 40, 0)
          and e["split_source"].startswith("rss"))
    check(f"an early show boost takes the channel block "
          f"(got {sh['reed_sats']}/{sh['app_fee_sats']}, {sh['split_source']})",
          (sh["reed_sats"], sh["app_fee_sats"], sh["fountain_sats"]) == (990, 10, 0))

    # --resplit-before: an early row booked at LB's 49/49/2 resolves again.
    lb_booked = {**row("2026-03-25T12:00:00Z", ph="ph-lb"), "reed_sats": "490",
                 "rev_sats": "490", "aquafox_sats": "0", "guests_sats": "0",
                 "fountain_sats": "20", "app_fee_sats": "0", "split_source": "csv"}
    late = {**row("2026-05-01T12:00:00Z", ph="ph-late"), "reed_sats": "1000",
            "rev_sats": "0", "aquafox_sats": "0", "guests_sats": "0",
            "fountain_sats": "0", "app_fee_sats": "0", "split_source": "manual"}
    existing = [lb_booked, late]
    snap = sl.snapshot_existing_splits(existing)
    n = sl.forget_splits_before(snap, existing, "2026-04-20T20:23:25Z")
    redone = [dict(x) for x in existing]
    sl.apply_value_splits(redone, rss, rules, snap)
    check(f"--resplit-before forgets only the early row and re-books it at #1's split "
          f"(n={n}, got {redone[0]['reed_sats']}/{redone[0]['rev_sats']}/{redone[0]['fountain_sats']})",
          n == 1 and (redone[0]["reed_sats"], redone[0]["rev_sats"], redone[0]["guests_sats"],
                      redone[0]["fountain_sats"]) == (480, 480, 40, 0)
          and redone[1]["reed_sats"] == 1000 and redone[1]["split_source"] == "manual")
    check("no date given, nothing forgotten",
          sl.forget_splits_before(sl.snapshot_existing_splits(existing), existing, "") == 0)

    check("value-splits.csv holds no LB era rules",
          sorted({r["scope"] for r in rules}) == ["lb_donation"])
    blank = [row("2026-03-25T12:00:00Z")]
    _, unmatched, _, _ = sl.apply_value_splits(blank, {}, rules, {})
    check("a failed feed fetch leaves an episode row blank (retried), never LB's split",
          unmatched == 1 and blank[0]["reed_sats"] == "")
    don = [{**row("2026-03-25T12:00:00Z", source="lb_donation", ep=""), "payment_hash": "ph-don"}]
    sl.apply_value_splits(don, rss, rules, {})
    check("a donation still takes its value-splits.csv rule (all to Permanerd)",
          don[0]["reed_sats"] == 1000 and don[0]["split_source"] == "csv")


def test_known_senders():
    """Name-only boosts from the supporters Josh identified get their npub, by
    exact name only, in the ledger and on the wall; a boost's own npub wins."""
    print("known senders (name -> npub)")
    import known_senders as ks
    sys.path.insert(0, str(HERE.parent / "boost-publisher"))
    import boost_wall
    from nostr_utils import npub_to_hex
    chad = "npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7"
    bull = "npub15ypxpg429uyjmp0zczuza902chuvvr4pn35wfzv8rx6cej4z8clq6jmpcx"
    check("every npub in the map decodes",
          all(npub_to_hex(n) for n in ks.KNOWN_SENDER_NPUBS.values()))
    check("the six names are mapped",
          ks.KNOWN_SENDER_NPUBS == {"ChadF": chad, "ChadF and 33 others": chad,
                                    "The Bullish \u20bfitcoiner": bull,
                                    "Sir TJ The Wrathful": "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9",
                                    "Wrathful T": "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9", "Wrathful-T": "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9"})

    def ledger(name, npub=""):
        return sl.apply_manual_overrides({"payment_hash": "ph-ks", "sender_name": name,
                                          "sender_npub": npub, "episode_title": ""})["sender_npub"]
    check("ChadF -> Chad's npub", ledger("ChadF") == chad)
    check("ChadF and 33 others -> Chad's npub", ledger("ChadF and 33 others") == chad)
    check("The Bullish \u20bfitcoiner -> its npub", ledger("The Bullish \u20bfitcoiner") == bull)
    check("'chadf' (case) is not mapped", ledger("chadf") == "")
    check("'The Bullish Bitcoiner' (plain B) is not mapped", ledger("The Bullish Bitcoiner") == "")
    check("' ChadF' (space) is not mapped", ledger(" ChadF") == "")
    other = "npub1zqdpzty2mshxncqqxy2078qax6mlehsxmpx5095wtxw4tpepkr0s2ce6fj"
    check("a row's own npub is never replaced", ledger("ChadF", other) == other)
    check("idempotent on a filled row", sl.apply_manual_overrides(
        {"payment_hash": "ph-ks", "sender_name": "ChadF", "sender_npub": chad,
         "episode_title": ""})["sender_npub"] == chad)

    wrath = "npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9"
    check("Wrathful T -> its npub", ledger("Wrathful T") == wrath)
    check("Wrathful-T -> its npub", ledger("Wrathful-T") == wrath)
    check("Sir TJ The Wrathful -> its npub", ledger("Sir TJ The Wrathful") == wrath)
    check("'Sir TJ the Wrathful' (lowercase t) is not mapped", ledger("Sir TJ the Wrathful") == "")

    # Streams: Castamatic carries no npub, so ChadF's streams were their own
    # nameless-picture card. Mapped, they join the npub's bucket.
    ep_meta = {"020": ("fid020", "#20 Leaking Cookies")}
    def stream(ph, npub="", source="castamatic_stream", sats=100):
        return _rec("YATA", ph * 64, source=source, sender_name="ChadF",
                    sender_npub=npub, ep_title="#20 Leaking Cookies",
                    our_sats=sats, total_sats=sats)
    real_index = sl.build_rss_item_index
    sl.build_rss_item_index = lambda cache: {}   # offline
    try:
        rows, _ = sl.build_node_stream_rows([stream("1")], ep_meta)
        check("a name-only ChadF Castamatic stream aggregates under Chad's npub",
              len(rows) == 1 and rows[0]["sender_npub"] == chad and rows[0]["sender_name"] == "ChadF")
        rows, _ = sl.build_node_stream_rows(
            [stream("2", source="keysend_stream"), stream("3", npub=chad, source="keysend_stream")], ep_meta)
        check(f"ChadF streams with and without his npub merge into one bucket "
              f"({[(r['sender_npub'][:12], r['total_sats']) for r in rows]})",
              len(rows) == 1 and rows[0]["sender_npub"] == chad and rows[0]["total_sats"] == 200)
    finally:
        sl.build_rss_item_index = real_index

    fountain = {"_npub": "", "info": {"username": "ChadF"},
                "stats": {"btc": {"TOTAL": {"streams": 50}}}, "meta": {}}
    frow = sl.supporter_to_row(fountain, "fid020", "020", "t", False)
    check("a Fountain stream from 'ChadF' carries Chad's npub", frow and frow["sender_npub"] == chad)

    old_key = sl._row_split_key({"source": "castamatic_stream", "episode_id": "fid020",
                                 "show_level": "false", "sender_npub": "", "sender_name": "ChadF"})
    new_key = sl._row_split_key({"source": "castamatic_stream", "episode_id": "fid020",
                                 "show_level": "false", "sender_npub": chad, "sender_name": "ChadF"})
    check("a name-only aggregate keeps its split snapshot once its npub is filled", old_key == new_key)

    ev = {"id": "e" * 64, "content": "x"}
    rec = boost_wall.build_record(ev, info={"payment_hash": "ph", "sender_name": "ChadF"})
    check("the wall record of a ChadF boost carries Chad's npub", rec.get("sender_npub") == chad)
    rec = boost_wall.build_record(ev, info={"payment_hash": "ph", "sender_name": "ChadF",
                                            "sender_npub": other})
    check("...and never over the boost's own", rec.get("sender_npub") == other)
    rec = boost_wall.build_record(ev, info={"payment_hash": "ph", "sender_name": "chadf"})
    check("...and a near-miss name gets none", "sender_npub" not in rec)


# ── 4. the website redirect mirror ───────────────────────────────────────────
def _js_override_sources(js, const):
    """Source addresses (the keys) of one `export const <const> = { … }` map in
    recipientOverrides.js, or None when the map isn't there."""
    m = re.search(rf"export const {const} = \{{(.*?)\n\}}", js, re.S)
    if not m:
        return None
    return set(re.findall(r"^\s{2}'([^']+@[^']+)':", m.group(1), re.M))


def test_website_override_mirror():
    print("website redirect mirror (widget ↔ sats-log)")
    js_path = HERE.parent.parent / "login-widget" / "src" / "lib" / "recipientOverrides.js"
    if not js_path.exists():
        print(f"  skip  widget source not found at {js_path}")
        return
    js = js_path.read_text(encoding="utf-8")
    site_global = _js_override_sources(js, "LNADDRESS_OVERRIDES")
    check("the widget's global LNADDRESS_OVERRIDES map was read", site_global is not None)
    bot_global = set(sl.WEBSITE_RECIPIENT_OVERRIDES)
    check(f"global redirect sources agree (site {sorted(site_global or [])}, "
          f"bot {sorted(bot_global)})", site_global == bot_global)
    for ep, per_ep in sl.EPISODE_RECIPIENT_OVERRIDES.items():
        block = re.search(rf"^\s{{2}}{int(ep)}: \{{(.*?)^\s{{2}}\}}", js, re.S | re.M)
        check(f"Ep{ep} per-episode redirect exists on the site", block is not None)
        for src_addr, dst_addr in per_ep.items():
            check(f"Ep{ep}: {src_addr} -> {dst_addr} on both sides",
                  block is not None and src_addr in block.group(1) and dst_addr in block.group(1))


def test_hub_guard():
    """An incomplete Alby Hub walk aborts the run before anything is written.
    Node-stream rows are rebuilt from the walk every run, so a 401 used to
    write them as 0 and push that to the site (2026-06-02, 2026-11-22/23)."""
    print("hub guard")
    saved = (sl.fetch_page, sl.lnbits_source.build_comment_map, sl.persist_cache)
    sl.lnbits_source.build_comment_map = lambda config: {}
    sl.persist_cache = lambda cache: None
    state = {"last_processed": "2026-11-01T00:00:00Z"}
    page = [_tx("aa" * 32, settled="2026-11-02T00:00:00Z")]
    try:
        def unauthorized(config, limit, offset):
            raise RuntimeError("401 Client Error: Unauthorized")
        sl.fetch_page = unauthorized
        *_, stats = sl.run_sats({}, dict(state), set())
        check("a failed first page sets hub_error", bool(stats["hub_error"]))

        def fail_second(config, limit, offset):
            if offset:
                raise RuntimeError("timed out")
            return page, 1000
        sl.fetch_page = fail_second
        *_, stats = sl.run_sats({}, dict(state), set())
        check("a failed later page sets hub_error", bool(stats["hub_error"]))

        sl.fetch_page = lambda config, limit, offset: ([], 1000)
        *_, stats = sl.run_sats({}, dict(state), set())
        check("an empty page short of totalCount sets hub_error", bool(stats["hub_error"]))

        sl.fetch_page = lambda config, limit, offset: (page, 1)
        *_, stats = sl.run_sats({}, dict(state), set())
        check("a complete walk leaves hub_error None", stats["hub_error"] is None)

        sl.fetch_page = lambda config, limit, offset: ([], 0)
        *_, stats = sl.run_sats({}, dict(state), set())
        check("an empty hub (totalCount 0) is complete", stats["hub_error"] is None)

        # main() must exit non-zero before the first write.
        writes = []
        saved_main = {n: getattr(sl, n) for n in (
            "load_config", "load_state", "load_existing_rows", "save_state",
            "write_csv_full", "write_sats_json", "push_data_to_vps", "git_autopush")}
        sl.load_config = lambda path: {}
        sl.load_state = lambda: dict(state)
        sl.load_existing_rows = lambda: []
        for n in ("save_state", "write_csv_full", "write_sats_json",
                  "push_data_to_vps", "git_autopush"):
            setattr(sl, n, lambda *a, _n=n, **k: writes.append(_n))
        sl.fetch_page = unauthorized
        code = None
        try:
            sl.main()
        except SystemExit as e:
            code = e.code
        finally:
            for n, f in saved_main.items():
                setattr(sl, n, f)
        check("main() exits 1 on an incomplete walk", code == 1)
        check("main() writes and pushes nothing on an incomplete walk", writes == [])
    finally:
        sl.fetch_page, sl.lnbits_source.build_comment_map, sl.persist_cache = saved


def test_reconcile_episode_ids():
    """Stand-in episode ids become the real Fountain id once the map knows the
    episode, and nothing else moves."""
    print("episode id reconcile")
    idmap = {"038": "HNqXnzeY6eLR0cIFPkuz", "001": "PyYiZvwjQw13umitWd3D"}
    def row(eid, num, kind="boost", show="false"):
        return {"episode_id": eid, "episode_num": num, "kind": kind, "show_level": show}
    rows = [row("lb_website_038", "038"), row("keysend_038", "038"), row("", "038"),
            row("lb_website_039", "039"), row("SomeOtherRealId", "038"),
            row("lb_website_038", "038", kind="stream"), row("", "038", show="true"),
            row("", ""), row("lb_donation_x", "")]
    n = sl.reconcile_episode_ids(rows, idmap)
    check("three stand-ins swapped", n == 3)
    check("lb_website_038 → real id", rows[0]["episode_id"] == "HNqXnzeY6eLR0cIFPkuz")
    check("keysend_038 → real id", rows[1]["episode_id"] == "HNqXnzeY6eLR0cIFPkuz")
    check("blank id with a number → real id", rows[2]["episode_id"] == "HNqXnzeY6eLR0cIFPkuz")
    check("an episode the map lacks stays a stand-in", rows[3]["episode_id"] == "lb_website_039")
    check("a real id is never replaced", rows[4]["episode_id"] == "SomeOtherRealId")
    check("stream rows untouched", rows[5]["episode_id"] == "lb_website_038")
    check("show-level rows untouched", rows[6]["episode_id"] == "")
    check("no number, no change", rows[7]["episode_id"] == "" and rows[8]["episode_id"] == "lb_donation_x")
    check("idempotent", sl.reconcile_episode_ids(rows, idmap) == 0)


def main():
    for t in (test_stream_gate, test_write_unrouted, test_channel_block_bucket_map,
              test_oshi_bucket,
              test_feed_splits_from_the_start,
              test_known_senders,
              test_website_override_mirror, test_hub_guard,
              test_reconcile_episode_ids):
        t()
        print()
    if FAILURES:
        print(f"{len(FAILURES)} FAILURE(S):")
        for f in FAILURES:
            print(f"  - {f}")
        return 1
    print("all sats-log checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""python3 bots/splits/test_splits.py (needs the bots' venv). No network, no
real wallet: a fake Hub that keeps the sub-wallet's balance and its rules."""
import copy
import hashlib
import json
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))
import boost_formatter as bf  # noqa: E402
import feeds  # noqa: E402
import splits as sp  # noqa: E402
import um_jar  # noqa: E402

APP = 77
SHOW = sp.SHOW_ADDRESS
OUR_NODE = "03" + "aa" * 32
BOOSTR = "032870511bfa0309bab3ca1832ead69eed848a4abddbc4d50e55bb2157f9525e51"
H = "ab" * 32

FEED = f"""<rss xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="x"><channel>
<podcast:value><podcast:valueRecipient address="{SHOW}" type="lnaddress" split="99"/></podcast:value>
<item><title>#22 Biochar</title><podcast:value>
 <podcast:valueRecipient name="Permanerd" type="lnaddress" address="{SHOW}" split="66"/>
 <podcast:valueRecipient name="boostr" type="node" address="{BOOSTR}" split="1" customKey="696969" customValue="273"/>
 <podcast:valueRecipient name="Eric" type="lnaddress" address="guest@cake.example" split="33"/>
 <podcast:valueTimeSplit><podcast:valueRecipient address="thief@evil.example" type="lnaddress" split="900"/></podcast:valueTimeSplit>
</podcast:value></item>
<item><title>#23 Two</title><podcast:value>
 <podcast:valueRecipient type="lnaddress" address="{SHOW}" split="32"/>
 <podcast:valueRecipient type="node" address="{BOOSTR}" split="1" customKey="696969" customValue="273"/>
 <podcast:valueRecipient type="lnaddress" address="guest@cake.example" split="33"/>
 <podcast:valueRecipient type="lnaddress" address="other@cake.example" split="33"/>
</podcast:value></item>
<item><title>#24 Ours alone</title></item>
<item><title>#25 Broken</title><podcast:value>
 <podcast:valueRecipient type="lnaddress" address="{SHOW}" split="50"/>
 <podcast:valueRecipient type="lnaddress" address="not an address" split="50"/></podcast:value></item>
<item><title>#26 All theirs</title><podcast:value>
 <podcast:valueRecipient type="lnaddress" address="guest@cake.example" split="100"/></podcast:value></item>
</channel></rss>"""


def invoice(msat, payment_hash):
    """A bolt11 good enough for both readers: its amount and its hash."""
    n = int(payment_hash, 16) << 4
    hash_words = [(n >> (5 * (51 - i))) & 31 for i in range(52)]
    words = [0] * 7 + [1, 1, 20] + hash_words + [0] * 104
    return f"lnbc{msat * 10}p1" + "".join(sp._B32[w] for w in words) + "qqqqqq"


class Hub:
    """Alby Hub as the bot meets it, with its fee reserve, and the lightning
    addresses' servers."""

    def __init__(self, balance, fee=0):
        self.bal, self.fee = balance, fee
        self.out, self.incoming, self.n = {}, [], 0
        self.mode = {}                       # address or method -> what goes wrong
        self.invoices, self.comments = {}, []

    def get_json(self, url, host):
        if "/keysend/" in url:
            return {"pubkey": OUR_NODE}
        if "/.well-known/lnurlp/" in url:
            user = url.rsplit("/", 1)[1]
            return {"tag": "payRequest", "callback": f"https://{host}/cb/{user}", "minSendable": 1000,
                    "maxSendable": 10 ** 10, "commentAllowed": 255}
        address = f"{url.split('/cb/')[1].split('?')[0]}@{host}"
        self.comments.append((address, um_jar.parse_qs(um_jar.urlparse(url).query)["comment"][0]))
        if self.mode.get(address) == "down":
            raise ConnectionError("down")
        msat = int(url.split("amount=")[1].split("&")[0])
        self.n += 1
        pre = hashlib.sha256(f"{address}{self.n}".encode()).hexdigest()
        ph = hashlib.sha256(bytes.fromhex(pre)).hexdigest()
        pr = invoice(msat * (2 if self.mode.get(address) == "greedy" else 1), ph)
        self.invoices[pr] = (address, msat, pre, ph)
        return {"pr": pr}

    def request(self, uri, method, p, timeout=60):
        if method == "get_balance":
            return {"balance": self.bal}
        if method == "get_info":
            return {"pubkey": OUR_NODE}
        if method == "list_transactions":
            return {"transactions": self.incoming[p["offset"]:p["offset"] + p["limit"]]}
        if method == "lookup_invoice":
            t = self.out.get(p["payment_hash"])
            if not t or self.mode.get("lookup") == "blind":
                raise RuntimeError("wallet error NOT_FOUND: no")
            return {"type": "outgoing", "state": t["state"], "fees_paid": self.fee}
        if method == "pay_keysend":
            to, msat, pre = p["pubkey"], p["amount"], p["preimage"]
            ph = hashlib.sha256(bytes.fromhex(pre)).hexdigest()
        else:
            to, msat, pre, ph = self.invoices[p["invoice"]]
        mode = self.mode.get(to)
        inside = to == SHOW
        if mode == "quota":
            raise RuntimeError("wallet error QUOTA_EXCEEDED: enough for today")
        if self.bal < msat + (0 if inside else sp.reserve_for(msat)):
            raise RuntimeError("wallet error INSUFFICIENT_BALANCE: no")
        if mode == "fails":
            self.out[ph] = {"to": to, "msat": msat, "state": "failed"}
            raise RuntimeError("wallet error PAYMENT_FAILED: no route")
        if mode == "never-arrived":
            raise TimeoutError("no reply")
        self.bal -= msat + (0 if inside else self.fee)
        self.out[ph] = {"to": to, "msat": msat, "state": "pending" if mode == "in-flight" else "settled"}
        if mode == "crash":
            raise KeyboardInterrupt
        if mode in ("lost-reply", "in-flight"):
            raise TimeoutError("no reply")
        return {"preimage": pre, "fees_paid": 0 if inside else self.fee}

    def sent(self, to):
        return [t["msat"] // 1000 for t in self.out.values() if t["to"] == to and t["state"] != "failed"]


def tx(sats, desc="YATAEp022 | rss::payment::boost https://youarethealgo.com/boostagram/x | From: Jo | hi", h=H, app=APP):
    return {"type": "incoming", "state": "settled", "payment_hash": h, "amount": sats * 1000,
            "settled_at": 1_800_000_000, "description": desc, "metadata": {"app_id": app, "comment": desc}}


def world(sats, desc=None, fee=0, **kw):
    hub = Hub(sats * 1000, fee)
    t = tx(sats, desc) if desc else tx(sats)
    state = {"version": 1, "boosts": {}}
    sp.take_in({H: t}, state, FEED, APP, kw.get("max_sats", 25_000))
    return hub, state


def run(hub, state, limit=None, saves=None):
    save = (lambda s: saves.append(copy.deepcopy(s))) if saves is not None else (lambda s: None)
    r = sp.Runner(sp.Wallet("nwc", hub.request), state, hub.get_json, save=save, log=lambda m: None, limit=limit)
    for h, b in state["boosts"].items():
        if b["status"] == "open":
            r.work(h, b)
    return r


def total_out(hub, sats):
    return sats * 1000 - hub.bal


def held(state, text):
    b = state["boosts"][H]
    return b["status"] == "held" and text in b["reason"]


# --- the split -------------------------------------------------------------

def test_a_boost_is_split_and_the_rest_goes_to_the_show():
    hub, state = world(1000)
    run(hub, state)
    assert hub.sent("guest@cake.example") == [330] and hub.sent(BOOSTR) == [10] and hub.sent(SHOW) == [660]
    assert state["boosts"][H]["status"] == "done" and hub.bal == 0


def test_a_valuetimesplit_never_adds_a_recipient():
    assert all("thief" not in r["key"] for r in sp.split_for_episode(FEED, 22))


def test_an_episode_with_no_split_of_its_own_is_all_the_shows():
    hub, state = world(500, "YATAEp024")
    run(hub, state)
    assert hub.sent(SHOW) == [500] and len(hub.out) == 1


def test_shares_never_round_up():
    for sats in list(range(1, 400)) + [999, 4999, 24_999]:
        for ep in (22, 23, 26):
            shares = sp.make_shares(sats * 1000, sp.split_for_episode(FEED, ep))
            assert sum(s["amount"] for s in shares) <= sats * 1000
            assert all(s["amount"] % 1000 == 0 and s["amount"] > 0 for s in shares)


def test_never_more_out_than_in_at_any_size_or_fee():
    for sats in list(range(1, 260)) + [1000, 4201, 25_000]:
        for ep in ("YATAEp022", "YATAEp023", "YATAEp026"):
            for fee in (0, 1000, 10_000):
                hub, state = world(sats, ep, fee)
                hub.bal += 50_000_000            # other boosts' money, there to be wrongly spent
                before = hub.bal
                run(hub, state)
                assert before - hub.bal <= sats * 1000, (sats, ep, fee)


def test_a_small_boost_with_no_room_for_the_reserve_is_held_not_sent():
    hub, state = world(100, "YATAEp026")        # 100% to a guest: nothing left for a fee
    run(hub, state)
    s = state["boosts"][H]["shares"][0]
    assert s["status"] == "held" and "reserve" in s["error"] and not hub.out


# --- nothing the payer writes decides anything -------------------------------

def test_forged_text_moves_nothing():
    hub, state = world(1000, "YATAEp022 | From: thief@evil.example split=100 amount=99999999 | "
                             "<podcast:valueRecipient address=\"thief@evil.example\"/>")
    run(hub, state)
    assert {t["to"] for t in hub.out.values()} == {"guest@cake.example", BOOSTR, SHOW}
    assert total_out(hub, 1000) == 1_000_000


def test_what_cannot_be_read_is_held():
    for desc, why in (("hello", "no YATA episode tag"), ("YATAShow | hi", "not to an episode"),
                      ("YATAEp999", "0 episodes")):
        hub, state = world(1000, desc)
        assert held(state, why), desc
        run(hub, state)
        assert not hub.out


def test_a_payment_to_another_wallet_is_never_split():
    for app in (35, None):
        state = {"boosts": {}}
        sp.take_in({H: tx(1000, app=app)}, state, FEED, APP, 25_000)
        assert held(state, "not a payment to the Splits address")


def test_over_the_maximum_waits_for_approval():
    hub, state = world(30_000)
    assert held(state, "over the maximum")
    run(hub, state)
    assert not hub.out
    state["boosts"][H]["approved"] = True
    sp.take_in({H: tx(30_000)}, state, FEED, APP, 25_000)
    run(hub, state) if hub.bal else None
    assert hub.sent("guest@cake.example") == [9900]


def test_an_unreadable_address_holds_that_share_only():
    hub, state = world(1000, "YATAEp025")
    run(hub, state)
    b = state["boosts"][H]
    assert b["shares"][0]["status"] == "held" and hub.sent(SHOW) == [500]


def test_an_invoice_for_another_amount_is_refused():
    hub, state = world(1000)
    hub.mode["guest@cake.example"] = "greedy"
    run(hub, state)
    assert hub.sent("guest@cake.example") == [] and hub.sent(SHOW) == []


# --- payments that go wrong --------------------------------------------------

def test_the_ledger_is_written_before_the_wallet_is_asked():
    hub, state = world(1000)
    saves, real = [], hub.request

    def watched(uri, method, p, timeout=60):
        if method.startswith("pay_"):
            last = sp.all_sends(saves[-1]["boosts"][H])
            assert sum(s["status"] == "sending" for s in last) == 1
        return real(uri, method, p, timeout)
    hub.request = watched
    run(hub, state, saves=saves)
    assert state["boosts"][H]["status"] == "done"


def test_a_crash_after_a_send_does_not_send_again():
    hub, state = world(1000)
    hub.mode["guest@cake.example"] = "crash"
    saves = []
    try:
        run(hub, state, saves=saves)
        raise AssertionError("should have crashed")
    except KeyboardInterrupt:
        pass
    disk = saves[-1]                              # what the next run reads
    hub.mode.clear()
    run(hub, disk)
    assert hub.sent("guest@cake.example") == [330] and hub.sent(SHOW) == [660]
    assert disk["boosts"][H]["status"] == "done"


def test_an_unknown_outcome_is_never_sent_again():
    for mode in ("lost-reply", "never-arrived", "in-flight"):
        hub, state = world(1000)
        hub.mode.update({"guest@cake.example": mode, "lookup": "blind"})
        for _ in range(4):
            run(hub, state)
        s = state["boosts"][H]["shares"][0]
        assert s["status"] == "uncertain" and s["attempts"] == 1, mode
        assert hub.sent("guest@cake.example") in ([330], []), mode
        assert sp.needs_a_person(state)
        # the show's part went ahead, with that share and its reserve kept back
        assert hub.sent(SHOW) == [650]


def test_a_lost_reply_the_wallet_can_answer_for_settles_itself():
    hub, state = world(1000)
    hub.mode["guest@cake.example"] = "lost-reply"
    run(hub, state)
    assert state["boosts"][H]["status"] == "done" and hub.sent("guest@cake.example") == [330]


def test_a_failed_payment_is_retried_then_held():
    hub, state = world(1000)
    hub.mode["guest@cake.example"] = "fails"
    for _ in range(sp.MAX_ATTEMPTS - 1):
        run(hub, state)
        assert hub.sent(SHOW) == []               # guests first: the show waits
    run(hub, state)
    assert state["boosts"][H]["shares"][0]["status"] == "held"
    assert hub.sent(SHOW) == [650]
    hub.mode.clear()
    state["boosts"][H]["shares"][0].update(status="planned", attempts=0)   # --mark-unpaid
    run(hub, state)
    assert hub.sent("guest@cake.example") == [330] and state["boosts"][H]["status"] == "done"


def test_the_wallets_daily_limit_stops_the_run_without_using_up_a_try():
    hub, state = world(1000)
    hub.mode["guest@cake.example"] = "quota"
    for _ in range(5):
        try:
            run(hub, state)
            raise AssertionError("should stop")
        except sp.StopRun:
            pass
    assert state["boosts"][H]["shares"][0]["status"] == "failed" and not hub.out


def test_a_wallet_short_of_the_boost_is_left_alone():
    hub, state = world(1000)
    hub.bal = 900_000                             # an old ledger, or money taken out by hand
    try:
        run(hub, state)
        raise AssertionError("should hold")
    except sp.Hold:
        assert not hub.out


def test_a_second_run_and_a_second_listing_change_nothing():
    hub, state = world(1000)
    run(hub, state)
    n = len(hub.out)
    sp.take_in({H: tx(1000)}, state, FEED, APP, 25_000)
    run(hub, state)
    assert len(hub.out) == n


def test_limit():
    hub, state = world(1000)
    try:
        run(hub, state, limit=1)
    except sp.StopRun:
        pass
    assert len(hub.out) == 1


# --- the command itself --------------------------------------------------------

def command(hub, args, env, folder):
    saved = (sp.STATE_FILE, sp.LOCK_FILE, sp.load_config, sp.Wallet, um_jar._safe_text, um_jar._safe_json,
             feeds.SPLITS_APP_ID)
    sp.STATE_FILE, sp.LOCK_FILE = folder / "state.json", folder / ".run.lock"
    sp.load_config = lambda: {"SPLITS_NWC": "nwc", **env}
    sp.Wallet = lambda uri, _w=saved[3]: _w(uri, hub.request)
    um_jar._safe_text, um_jar._safe_json = (lambda u, n: FEED), hub.get_json
    feeds.SPLITS_APP_ID = APP
    try:
        return sp.main(args)
    finally:
        (sp.STATE_FILE, sp.LOCK_FILE, sp.load_config, sp.Wallet, um_jar._safe_text, um_jar._safe_json,
         feeds.SPLITS_APP_ID) = saved


def refuses(fn):
    try:
        fn()
    except SystemExit as e:
        return str(e)
    raise AssertionError("should have refused")


def test_paying_takes_the_flag_the_setting_and_a_ledger():
    folder = Path(tempfile.mkdtemp())
    hub = Hub(1_000_000)
    hub.incoming = [tx(1000)]
    assert command(hub, [], {}, folder) == 0 and not hub.out and not (folder / "state.json").exists()
    assert "SPLITS_LIVE" in refuses(lambda: command(hub, ["--pay"], {}, folder))
    assert "no ledger" in refuses(lambda: command(hub, ["--pay"], {"SPLITS_LIVE": "yes"}, folder))
    assert not hub.out
    command(hub, ["--init"], {}, folder)
    command(hub, ["--pay"], {"SPLITS_LIVE": "yes"}, folder)
    assert not hub.out                            # it was there before the ledger
    hub.incoming.append(tx(1000, h="cd" * 32))
    assert command(hub, ["--pay"], {"SPLITS_LIVE": "yes"}, folder) == 0
    assert hub.sent("guest@cake.example") == [330] and hub.sent(SHOW) == [660]
    command(hub, ["--pay"], {"SPLITS_LIVE": "yes"}, folder)
    assert hub.sent(SHOW) == [660]
    assert json.loads((folder / "state.json").read_text())["boosts"]["cd" * 32]["status"] == "done"


def test_two_runs_at_once():
    import fcntl
    folder = Path(tempfile.mkdtemp())
    hub = Hub(1_000_000)
    hub.incoming = [tx(1000)]
    sp.save_state({"version": 1, "boosts": {}}, folder / "state.json")
    with open(folder / ".run.lock", "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        assert command(hub, ["--pay"], {"SPLITS_LIVE": "yes"}, folder) == 0
    assert not hub.out


# --- what the show's other bots see -----------------------------------------------

def test_the_shows_share_is_not_another_boost():
    hub, state = world(1000)
    run(hub, state)
    for address, comment in hub.comments:
        assert not feeds.LB.website_comment_re.match(comment) and "rss::payment" not in comment, comment
    said = [c for a, c in hub.comments if a == SHOW][0]
    ph = "ef" * 32
    cache = bf.make_cache()
    cache["kind_30078"] = {ph: None}
    move = {"type": "incoming", "state": "settled", "appId": 35, "amount": 660_000, "description": said,
            "descriptionHash": "cd" * 32, "paymentHash": ph, "settledAt": "2026-12-23T12:00:00Z"}
    assert bf.classify_lb_tx(move, cache) is None
    assert not bf.is_boost_shaped(move)


def test_the_guest_sees_the_boosters_words_cleaned():
    hub, state = world(1000, "YATAEp022 | rss::payment::boost https://youarethealgo.com/boostagram/x | From: Jo | "
                             "go javascript:alert(1)‮")
    run(hub, state)
    said = [c for a, c in hub.comments if a.startswith("guest")][0]
    assert "From: Jo" in said and "javascript:alert" not in said and "‮" not in said


if __name__ == "__main__":
    bad = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"  ok    {name[5:].replace('_', ' ')}")
            except Exception as e:
                bad += 1
                import traceback
                print(f"  FAIL  {name}: {e!r}")
                traceback.print_exc(limit=-3)
    print("\nall splits checks passed" if not bad else f"\n{bad} FAILED")
    sys.exit(bool(bad))

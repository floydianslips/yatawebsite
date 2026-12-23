#!/usr/bin/env python3
"""Splits: pass on the guests' shares of a boost paid with one QR code.

On an episode that splits its boosts, "Pay with any wallet" pays the whole
boost to the Splits sub-wallet's lightning address (one code, one address).
This bot reads that sub-wallet, pays every other recipient in the episode's
<podcast:value> block their share, and moves what is left to the show address.

⚠️ --pay moves real sats, and only with SPLITS_LIVE=yes in credentials.env as
well. Without both this prints what it would do and changes nothing.

What keeps a mistake, or a stranger, small:
  - The connection is the Splits sub-wallet's own. It cannot reach the show's
    wallet, so the most it can lose is what is in Splits at that moment.
  - WHO is paid and HOW MUCH come from the RSS feed and the wallet's own
    figure for the payment, never from the comment, the kind 30078 or the
    boost record: the payer writes those. The comment's YATAEpNNN tag only
    chooses which episode's published split applies to the payer's own sats.
  - One boost never sends out more than it brought in, fees included. Before
    each send the wallet's fee reserve (max of 1% and 10 sats, Alby Hub's
    rule) must fit in what is left of THAT boost.
  - The ledger (state.json) is on disk before the wallet is asked. A payment
    whose outcome is unknown is asked about again, never sent again.
  - No ledger, no payments: --init writes the first one and leaves every
    payment already in the wallet alone. A lost ledger must not pay twice.

Config, in ~/.config/nostr-bots/credentials.env:
  SPLITS_NWC=nostr+walletconnect://…    # the Splits sub-wallet's own connection
  SPLITS_LIVE=yes                       # only when it should really pay
  SPLITS_MAX_SATS_PER_BOOST=25000       # a bigger boost waits for --approve

And in bots/shared/feeds.py: SPLITS_APP_ID, the sub-wallet's Alby Hub id.

Usage:
  python3 splits.py                     # dry run: what a --pay run would do
  python3 splits.py --init              # once: start the ledger
  python3 splits.py --pay [--limit 1]   # pay (real sats, needs SPLITS_LIVE=yes)
  python3 splits.py --status            # the ledger, and what needs a person
  python3 splits.py --approve HASH      # let one over-the-maximum boost through
  python3 splits.py --ignore HASH       # leave a held payment alone for good
  python3 splits.py --mark-paid HASH KEY    # an uncertain send that DID go out
  python3 splits.py --mark-unpaid HASH KEY  # one that did NOT: it is sent again
  python3 splits.py --drop HASH KEY     # never pay this one; its share stays put
HASH may be the first 8 characters or more. KEY is the recipient as --status prints it.
"""

import argparse
import hashlib
import json
import os
import re
import secrets
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "shared"))
sys.path.insert(0, str(HERE.parent / "um-jar"))

import feeds  # noqa: E402
import um_jar  # noqa: E402  (the jar's NWC and lightning-address code, reused)
from boost_formatter import is_our_value_recipient  # noqa: E402
from untrusted_text import sanitize_untrusted  # noqa: E402

CREDENTIALS_FILE = Path.home() / ".config/nostr-bots/credentials.env"
STATE_FILE = HERE / "state.json"
LOCK_FILE = HERE / ".run.lock"

SHOW_ADDRESS = "yatapermanerd@getalby.com"
SHOW_KEY = "show"
DEFAULT_MAX_SATS = 25_000
MAX_ATTEMPTS = 3            # sends the wallet says failed, before a person looks
PAGE, MAX_PAGES = 50, 40
LOOKBACK_DAYS = 30
BOOSTAGRAM_TLV = 7629169
FEED_MAX_BYTES = 10 * 1024 * 1024

ADDRESS_RE = re.compile(r"^[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}$", re.I)
NODE_RE = re.compile(r"^(0[23][0-9a-f]{64})(?:@.*)?$", re.I)
HEX64 = re.compile(r"^[0-9a-f]{64}$")
# NIP-47 errors that mean the wallet refused before sending anything.
NOT_SENT = {"INSUFFICIENT_BALANCE", "QUOTA_EXCEEDED", "RESTRICTED", "UNAUTHORIZED",
            "NOT_IMPLEMENTED", "RATE_LIMITED"}
# …and the ones no other send in this run would get past either.
STOP_RUN = {"QUOTA_EXCEEDED", "RESTRICTED", "UNAUTHORIZED", "RATE_LIMITED"}


class Hold(Exception):
    """This boost (or share) waits for a person; the text says why."""


class StopRun(Exception):
    """Nothing more can be sent now; try again next run."""


# ---------------------------------------------------------------------------
# The split: from the feed only
# ---------------------------------------------------------------------------

def _local(el):
    return el.tag.rsplit("}", 1)[-1] if isinstance(el.tag, str) else ""


def _podcast(el, name):
    """Direct children in the podcast namespace, so a valueTimeSplit's own
    recipients and an itunes:episode are never mistaken for ours."""
    return [c for c in el if _local(c) == name and "podcastindex" in c.tag]


def _recipients(value_el):
    out = []
    for r in _podcast(value_el, "valueRecipient"):
        try:
            weight = Fraction((r.get("split") or "").strip())
        except (ValueError, ZeroDivisionError):
            raise Hold("the feed has a split that isn't a number")
        if weight <= 0:
            continue
        addr = (r.get("address") or "").strip()
        ck, cv = (r.get("customKey") or "").strip(), (r.get("customValue") or "").strip()
        node = NODE_RE.match(addr)
        kind = "node" if node else "lnaddress" if ADDRESS_RE.match(addr) else "bad"
        if node:
            addr = node.group(1).lower()
        # lnurl_callback and friends are hints to other apps, not TLV records.
        routed = kind == "node" and ck.isdigit() and cv
        rec = {"name": (r.get("name") or addr).strip()[:80], "address": addr, "kind": kind,
               "custom_key": ck if routed else "", "custom_value": cv if routed else "", "weight": weight}
        rec["ours"] = is_our_value_recipient(rec)
        rec["key"] = addr.lower() + (f"#{cv}" if routed else "")
        out.append(rec)
    return out


def split_for_episode(rss, number):
    """The recipients the feed publishes for one episode (else the channel's)."""
    channel = ET.fromstring(rss).find("channel")
    if channel is None:
        raise ValueError("not an RSS feed")
    found = []
    for item in channel.findall("item"):
        title = item.findtext("title") or ""
        tagged = _podcast(item, "episode")
        n = (tagged[0].text or "").strip() if tagged else ""
        n = int(n) if n.isdigit() else um_jar.episode_number("", title)
        if n == number:
            found.append(item)
    if len(found) != 1:
        raise Hold(f"the feed has {len(found)} episodes numbered {number}")
    for el in (found[0], channel):
        for value in _podcast(el, "value"):
            recips = _recipients(value)
            if recips:
                return recips
    raise Hold(f"the feed has no split for episode {number}")


def make_shares(total_msat, recipients):
    """[{key, amount_msat, …}] for everyone but the show, largest first.
    Whole sats, rounded down: every odd sat stays with the show."""
    weight = sum(r["weight"] for r in recipients)
    merged = {}
    for r in recipients:
        if r["ours"]:
            continue
        m = merged.setdefault(r["key"], dict(r, weight=Fraction(0)))
        m["weight"] += r["weight"]
    shares = []
    for r in merged.values():
        sats = int(Fraction(total_msat) * r["weight"] / weight / 1000)
        if sats <= 0:
            continue
        shares.append({"key": r["key"], "name": r["name"], "kind": r["kind"], "address": r["address"],
                       "custom_key": r["custom_key"], "custom_value": r["custom_value"],
                       "amount": sats * 1000, "status": "planned", "attempts": 0})
    return sorted(shares, key=lambda s: -s["amount"])


def reserve_for(msat):
    """What Alby Hub wants left in a sub-wallet for the network fee."""
    return max(10_000, -(-msat // 100))


# ---------------------------------------------------------------------------
# The budget of one boost
# ---------------------------------------------------------------------------
# Every send is in exactly one place: gone (paid), maybe gone (sending,
# uncertain), or not gone (planned, failed, held, dropped).

def spent(boost):
    """The most this boost can have sent out so far, fees included."""
    total = 0
    for s in all_sends(boost):
        if s["status"] == "paid":
            total += s["amount"] + s.get("fee", 0)
        elif s["status"] in ("sending", "uncertain"):
            total += s["amount"] + s.get("reserve", 0)
    return total


def all_sends(boost):
    return boost.get("shares", []) + ([boost["show"]] if boost.get("show") else [])


def left_for_show(boost, internal):
    """What the show gets: the boost, less every share (paid or still owed)
    and the fees those took or may take. `internal` is a payment inside the
    same Hub, which needs no reserve."""
    left = boost["amount"]
    for s in boost["shares"]:
        if s["status"] == "paid":
            left -= s["amount"] + s.get("fee", 0)
        elif s["status"] != "dropped":
            left -= s["amount"] + (reserve_for(s["amount"]) if s["kind"] != "bad" else 0)
    if not internal:
        left = min(left - 10_000, left * 100 // 101)
    return max(0, left // 1000 * 1000)


# ---------------------------------------------------------------------------
# Lightning
# ---------------------------------------------------------------------------

_B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def bolt11_payment_hash(invoice):
    s = (invoice or "").strip().lower()
    sep = s.rfind("1")
    try:
        words = [_B32.index(c) for c in s[sep + 1:-6]]
    except ValueError:
        return None
    i, end = 7, len(words) - 104
    while i + 3 <= end:
        n = words[i + 1] * 32 + words[i + 2]
        if words[i] == 1 and n == 52:
            v = 0
            for w in words[i + 3:i + 3 + n]:
                v = v * 32 + w
            return f"{v >> 4:064x}"
        i += 3 + n
    return None


class Wallet:
    """The Splits sub-wallet over NWC. Nothing here retries."""

    def __init__(self, uri, request=um_jar.nwc_request):
        self.uri, self.request = uri, request

    def call(self, method, params, timeout=60):
        return self.request(self.uri, method, params, timeout=timeout)

    def balance(self):
        return int(self.call("get_balance", {}).get("balance", 0))

    def node_pubkey(self):
        return str(self.call("get_info", {}).get("pubkey") or "").lower()

    def incoming(self, since):
        """Settled incoming payments since `since` (unix), each once."""
        seen = {}
        for page in range(MAX_PAGES):
            got = self.call("list_transactions", {"type": "incoming", "from": int(since), "limit": PAGE,
                                                  "offset": page * PAGE}).get("transactions") or []
            for t in got:
                h = str(t.get("payment_hash") or "").lower()
                state = str(t.get("state") or "settled").lower()
                if (t.get("type", "incoming") == "incoming" and state == "settled"
                        and int(t.get("settled_at") or 0) > 0 and HEX64.match(h)):
                    seen[h] = t
            if len(got) < PAGE:
                return seen
        raise StopRun(f"more than {PAGE * MAX_PAGES} payments in {LOOKBACK_DAYS} days; not reading them all")

    def outcome(self, payment_hash):
        """('settled', fee) / ('failed', 0) / ('unknown', 0). Only the
        wallet's own word counts: not found, or an error, is 'unknown'."""
        try:
            t = self.call("lookup_invoice", {"payment_hash": payment_hash}, timeout=30)
        except Exception:
            return "unknown", 0
        if t.get("type") == "incoming":
            return "unknown", 0
        state = str(t.get("state") or "").lower()
        if state == "failed":
            return "failed", 0
        if state == "settled" or (not state and int(t.get("settled_at") or 0) > 0):
            return "settled", t.get("fees_paid")
        return "unknown", 0


def error_code(e):
    m = re.match(r"wallet error ([A-Z_]+):", str(e))
    return m.group(1) if m else ""


# ---------------------------------------------------------------------------
# The ledger
# ---------------------------------------------------------------------------

def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_state(path=None):
    path = path or STATE_FILE
    return json.loads(path.read_text()) if path.exists() else None


def save_state(state, path=None):
    """On disk before this returns: what the wallet is asked next depends on it."""
    path = path or STATE_FILE
    tmp = path.with_name("state_tmp.json")   # gitignored, like state.json
    with open(tmp, "w") as f:
        json.dump(state, f, indent=1, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


# ---------------------------------------------------------------------------
# One boost
# ---------------------------------------------------------------------------

def comments_of(tx):
    meta = tx.get("metadata") if isinstance(tx.get("metadata"), dict) else {}
    return [str(c).strip() for c in (meta.get("comment"), tx.get("description")) if c]


def read_boost(tx, rss, app_id, max_sats, approved=False):
    """A new ledger entry for one incoming payment, or Hold."""
    meta = tx.get("metadata") if isinstance(tx.get("metadata"), dict) else {}
    # A connection to the wrong wallet would split boosts that were split
    # already, so the payment itself must say it came to the Splits address.
    if str(meta.get("app_id", "")) != str(app_id):
        raise Hold(f"not a payment to the Splits address (wallet {meta.get('app_id', 'not named')}, expected {app_id})")
    match = next((m for c in comments_of(tx) if (m := feeds.LB.website_comment_re.match(c))), None)
    if not match:
        raise Hold("no YATA episode tag, so no telling whose it is")
    if not match.group(1):
        raise Hold("a boost to the show, not to an episode")
    amount = int(tx.get("amount") or 0)
    if amount <= 0:
        raise Hold("no amount")
    if amount > max_sats * 1000 and not approved:
        raise Hold(f"{amount // 1000:,} sats is over the maximum of {max_sats:,}; --approve lets it through")
    number = int(match.group(1))
    comment = match.string.split("|", 1)[1] if "|" in match.string else ""
    return {"amount": amount, "episode": number, "settled_at": int(tx["settled_at"]), "status": "open",
            "note": re.sub(r"rss::payment::\S+\s+\S+\s*\|?", "", comment).strip()[:300],
            "shares": make_shares(amount, split_for_episode(rss, number)), "show": None}


def guest_comment(boost, limit=200):
    """What a guest's wallet shows. The booster's words go through the bots'
    untrusted-text rule; never a tag the show's own bots would read."""
    head = f"Your share of a YATA ep {boost['episode']} boost ({boost['amount'] // 1000:,} sats)"
    return sanitize_untrusted(f"{head}. {boost.get('note', '')}".strip(), single_line=True, limit=limit)


def keysend_records(boost, send):
    record = {"podcast": feeds.LB.title, "guid": feeds.LB.guid, "feedID": int(feeds.LB.feed_id),
              "url": feeds.LB.feed_url, "episode": f"Episode {boost['episode']}", "action": "boost",
              "app_name": "YATA", "name": send["name"], "value_msat": send["amount"],
              "value_msat_total": boost["amount"]}
    records = [{"type": BOOSTAGRAM_TLV, "value": json.dumps(record).encode().hex()}]
    if send["custom_key"]:
        records.append({"type": int(send["custom_key"]), "value": send["custom_value"].encode().hex()})
    return records


class Runner:
    def __init__(self, wallet, state, get_json, save=save_state, log=print, limit=None):
        self.wallet, self.state, self.get_json = wallet, state, get_json
        self.save, self.log, self.limit = save, log, limit
        self.sent = 0
        self._internal = None

    def show_is_internal(self):
        """True when the show address lives on this very Hub (its public
        keysend record names our node). Not sure is no."""
        if self._internal is None:
            try:
                user, _, host = SHOW_ADDRESS.partition("@")
                doc = self.get_json(f"https://{host}/.well-known/keysend/{user}", host)
                pub = str(doc.get("pubkey") or "").lower()
                self._internal = bool(pub) and pub == self.wallet.node_pubkey()
            except Exception:
                self._internal = False
        return self._internal

    # -- one send ----------------------------------------------------------

    def send(self, tag, boost, s, reserve):
        """Send once. Leaves `s` paid, failed (nothing went out), or uncertain."""
        if s["status"] not in ("planned", "failed"):
            raise AssertionError(f"refusing to send a {s['status']} payment")
        if spent(boost) + s["amount"] + reserve > boost["amount"]:
            s.update(status="held", error="too little left of this boost for the network fee reserve")
            self.save(self.state)
            return
        if self.limit is not None and self.sent >= self.limit:
            raise StopRun("reached --limit")

        s["attempts"] = s.get("attempts", 0) + 1
        try:
            if s["kind"] == "node":
                preimage = secrets.token_hex(32)
                payment_hash = hashlib.sha256(bytes.fromhex(preimage)).hexdigest()
                method, params = "pay_keysend", {"amount": s["amount"], "pubkey": s["address"],
                                                 "preimage": preimage, "tlv_records": keysend_records(boost, s)}
            else:
                comment = (f"YATA splits, ep {boost['episode']}: the show's share" if s["key"] == SHOW_KEY
                           else guest_comment(boost))
                invoice = um_jar.lnaddress_invoice(s["address"], s["amount"] // 1000, comment, self.get_json)
                payment_hash = bolt11_payment_hash(invoice)
                if not payment_hash:
                    raise ValueError("unreadable invoice")
                if any(payment_hash in (x.get("payment_hash"), *x.get("old_hashes", ()))
                       for b in self.state["boosts"].values() for x in all_sends(b)):
                    raise ValueError("got an invoice that was already used")
                method, params = "pay_invoice", {"invoice": invoice}
        except Exception as e:
            self.not_sent(s, f"no invoice: {str(e)[:160]}")
            self.log(f"    [not sent] {s['key']}: {s['error']}")
            return

        if s.get("payment_hash"):
            s.setdefault("old_hashes", []).append(s["payment_hash"])
        s.update(status="sending", payment_hash=payment_hash, reserve=reserve, started_at=now_iso())
        s.pop("error", None)
        self.save(self.state)          # before the wallet hears of it
        self.sent += 1
        try:
            res = self.wallet.call(method, params, timeout=90)
        except Exception as e:
            code = error_code(e)
            if code in NOT_SENT:
                if code in STOP_RUN:
                    s["attempts"] -= 1
                self.not_sent(s, f"the wallet refused: {str(e)[:160]}")
                self.log(f"    [not sent] {tag} {s['key']}: {s['error']}")
                if code in STOP_RUN:
                    raise StopRun(f"the wallet refused ({code})")
                return
            s["error"] = f"no confirmation: {str(e)[:160]}"
            self.settle(tag, s)
            return
        preimage = str((res or {}).get("preimage") or "").lower()
        if HEX64.match(preimage):
            actual = hashlib.sha256(bytes.fromhex(preimage)).hexdigest()
            # A wallet may pick its own preimage for a keysend; an invoice's
            # must be the invoice's.
            if actual == payment_hash or s["kind"] == "node":
                s["payment_hash"] = actual
                self.paid(tag, s, res.get("fees_paid"))
                return
        s["error"] = "the wallet answered without proof of payment"
        self.settle(tag, s)

    def not_sent(self, s, why):
        s.update(status="held" if s["attempts"] >= MAX_ATTEMPTS else "failed", error=why)
        self.save(self.state)

    def paid(self, tag, s, fee):
        # No fee from the wallet counts as the whole reserve: never too little.
        fee = int(fee) if isinstance(fee, (int, float)) and fee >= 0 else s.get("reserve", 0)
        s.update(status="paid", fee=fee, paid_at=now_iso())
        s.pop("error", None)
        self.save(self.state)
        self.log(f"    [paid] {tag} {s['key']}: {s['amount'] // 1000:,} sats (fee {fee / 1000:g})")

    def settle(self, tag, s):
        """Ask the wallet what became of a send. Never sends."""
        state, fee = self.wallet.outcome(s["payment_hash"])
        if state == "settled":
            self.paid(tag, s, fee)
        elif state == "failed":
            self.not_sent(s, "the wallet says it failed")
            self.log(f"    [failed] {tag} {s['key']}: nothing was sent")
        else:
            s["status"] = "uncertain"
            self.save(self.state)
            self.log(f"    [UNCERTAIN] {tag} {s['key']}: {s['amount'] // 1000:,} sats, not sent again. "
                     f"Look in the Splits wallet, then --mark-paid or --mark-unpaid")

    # -- one boost ---------------------------------------------------------

    def work(self, h, boost):
        tag = h[:8]
        for s in all_sends(boost):
            if s["status"] in ("sending", "uncertain"):
                self.settle(tag, s)
        if any(s["status"] in ("planned", "failed") for s in all_sends(boost)) or not boost.get("show"):
            need = boost["amount"] - spent(boost)
            have = self.wallet.balance()
            if have < need:
                raise Hold(f"the wallet has {have // 1000:,} sats, less than the {need // 1000:,} "
                           "this boost should still have in it")
        for s in boost["shares"]:
            if s["kind"] == "bad" and s["status"] == "planned":
                s.update(status="held", error="the feed's address for this one is unreadable")
                self.save(self.state)
            elif s["status"] in ("planned", "failed"):
                self.send(tag, boost, s, reserve_for(s["amount"]))
        # A share that may still be tried keeps the show's part waiting, so
        # the guests always come first.
        if any(s["status"] in ("planned", "failed") for s in boost["shares"]):
            return
        internal = self.show_is_internal()
        if not boost.get("show"):
            boost["show"] = {"key": SHOW_KEY, "name": "the show", "kind": "lnaddress", "address": SHOW_ADDRESS,
                             "custom_key": "", "custom_value": "", "amount": 0, "status": "planned", "attempts": 0}
        show = boost["show"]
        if show["status"] in ("planned", "failed"):
            show["amount"] = left_for_show(boost, internal)
            if show["amount"] <= 0:
                show.update(status="dropped", error="nothing left after the shares and fees")
                self.save(self.state)
            else:
                self.send(tag, boost, show, 0 if internal else reserve_for(show["amount"]))
        if all(s["status"] in ("paid", "dropped") for s in all_sends(boost)):
            boost.update(status="done", done_at=now_iso())
            self.save(self.state)


def take_in(txs, state, rss, app_id, max_sats):
    """Add new payments to the ledger; look again at the held ones."""
    for h, tx in sorted(txs.items(), key=lambda kv: int(kv[1].get("settled_at") or 0)):
        old = state["boosts"].get(h)
        if old and not (old["status"] == "held" and not old.get("shares")):
            continue
        approved = bool(old and old.get("approved"))
        try:
            entry = read_boost(tx, rss, app_id, max_sats, approved)
        except Hold as e:
            entry = {"status": "held", "reason": str(e), "amount": int(tx.get("amount") or 0),
                     "settled_at": int(tx.get("settled_at") or 0)}
        if approved:
            entry["approved"] = True
        state["boosts"][h] = entry


def needs_a_person(state):
    out = []
    for h, b in state["boosts"].items():
        if b["status"] == "held":
            out.append(f"{h[:8]}  {b['amount'] // 1000:,} sats held: {b.get('reason', '')}")
        for s in all_sends(b):
            if s["status"] in ("held", "uncertain", "sending"):
                out.append(f"{h[:8]}  {s['key']}  {s['amount'] // 1000:,} sats {s['status']}: {s.get('error', '')}")
        if b["status"] == "open" and b.get("reason"):
            out.append(f"{h[:8]}  waiting: {b['reason']}")
    return out


def describe(h, b):
    lines = [f"  {h[:8]}  ep {b.get('episode', '?')}  {b['amount'] // 1000:,} sats  {b['status']}"
             + (f" ({b['reason']})" if b.get("reason") else "")]
    for s in all_sends(b):
        lines.append(f"      {s['status']:<9} {s['amount'] // 1000:>8,}  {s['key']}  ({s['name']})")
    if b.get("shares") is not None and not b.get("show"):
        lines.append(f"      {'then':<9} {left_for_show(b, True) // 1000:>8,}  {SHOW_ADDRESS}  "
                     "(at least, if every fee takes its whole reserve)")
    return lines


# ---------------------------------------------------------------------------

def load_config(path=None):
    config = um_jar.load_config(path or CREDENTIALS_FILE)
    config.update({k: v for k, v in os.environ.items() if k.startswith("SPLITS_")})
    return config


def find(state, prefix):
    if not re.fullmatch(r"[0-9a-f]{8,64}", prefix or ""):
        raise SystemExit("give at least the first 8 characters of the payment hash")
    hits = [h for h in state["boosts"] if h.startswith(prefix)]
    if len(hits) != 1:
        raise SystemExit(f"{len(hits)} payments start with {prefix}")
    return hits[0]


def by_hand(args, state):
    """The commands a person settles a flag with. True when one ran."""
    if args.approve or args.ignore:
        h = find(state, args.approve or args.ignore)
        b = state["boosts"][h]
        if b["status"] != "held" or b.get("shares"):
            raise SystemExit(f"{h[:8]} is not held")
        if args.approve:
            b["approved"] = True
        else:
            b["status"] = "ignored"
        print(f"{h[:8]}: {'approved' if args.approve else 'ignored'}")
        return True
    for pair, status in ((args.mark_paid, "paid"), (args.mark_unpaid, "planned"), (args.drop, "dropped")):
        if not pair:
            continue
        h = find(state, pair[0])
        b = state["boosts"][h]
        s = next((s for s in all_sends(b) if s["key"] == pair[1]), None)
        allowed = ("planned", "failed", "held") if status == "dropped" else ("sending", "uncertain")
        if status == "planned":
            allowed += ("held",)
        if not s or s["status"] not in allowed:
            raise SystemExit(f"{h[:8]} {pair[1]}: {'is ' + s['status'] if s else 'no such recipient'}")
        if status == "paid":
            s["fee"] = s.get("reserve", 0)
        if status == "planned":
            s["attempts"] = 0
        s["status"] = status
        s.pop("error", None)
        if b["status"] == "done":
            b["status"] = "open"
        print(f"{h[:8]} {pair[1]}: {status}")
        return True
    return False


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--pay", action="store_true", help="REAL SATS: pay the shares (needs SPLITS_LIVE=yes too)")
    ap.add_argument("--limit", type=int, help="with --pay: at most this many payments this run")
    ap.add_argument("--init", action="store_true", help="start the ledger, leaving what is there alone")
    ap.add_argument("--status", action="store_true", help="print the ledger and stop")
    ap.add_argument("--approve", metavar="HASH")
    ap.add_argument("--ignore", metavar="HASH")
    ap.add_argument("--mark-paid", nargs=2, metavar=("HASH", "KEY"))
    ap.add_argument("--mark-unpaid", nargs=2, metavar=("HASH", "KEY"))
    ap.add_argument("--drop", nargs=2, metavar=("HASH", "KEY"))
    args = ap.parse_args(argv)

    import fcntl
    lock = open(LOCK_FILE, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("another run is going; leaving it to that one")
        return 0

    state = load_state()
    manual = args.approve or args.ignore or args.mark_paid or args.mark_unpaid or args.drop
    if args.status or manual:
        if state is None:
            raise SystemExit("no ledger yet (--init)")
        if manual and by_hand(args, state):
            save_state(state)
            return 0
        for h, b in sorted(state["boosts"].items(), key=lambda kv: kv[1].get("settled_at", 0)):
            if b["status"] != "ignored":
                print("\n".join(describe(h, b)))
        flags = needs_a_person(state)
        print("\nNeeds you:\n  " + "\n  ".join(flags) if flags else "\nNothing needs you.")
        return 0

    config = load_config()
    if not config.get("SPLITS_NWC"):
        raise SystemExit("SPLITS_NWC is not set")
    app_id = feeds.SPLITS_APP_ID
    if app_id is None or app_id in feeds.SHOW_APP_IDS:
        raise SystemExit("feeds.SPLITS_APP_ID must be the Splits sub-wallet's own id")
    max_sats = um_jar._int(config, "SPLITS_MAX_SATS_PER_BOOST", DEFAULT_MAX_SATS)
    live = args.pay and str(config.get("SPLITS_LIVE", "")).lower() == "yes"
    if args.pay and not live:
        raise SystemExit("--pay also needs SPLITS_LIVE=yes; nothing was paid")

    wallet = Wallet(config["SPLITS_NWC"])
    since = time.time() - LOOKBACK_DAYS * 86400

    if args.init:
        if state is not None:
            raise SystemExit("there is a ledger already")
        txs = wallet.incoming(since)
        save_state({"version": 1, "started_at": now_iso(), "boosts": {
            h: {"status": "ignored", "reason": "here before the ledger", "amount": int(t.get("amount") or 0),
                "settled_at": int(t["settled_at"])} for h, t in txs.items()}})
        print(f"ledger started; {len(txs)} earlier payment(s) left alone")
        return 0
    if state is None:
        if live:
            raise SystemExit("no ledger. If this is the first run, --init. If there was one, find it before "
                             "paying: without it the bot can't tell what it already paid.")
        state = {"version": 1, "boosts": {}}

    try:
        txs = wallet.incoming(since)
        rss = um_jar._safe_text(feeds.LB.feed_url, FEED_MAX_BYTES)
        if ET.fromstring(rss).find("channel") is None:   # stop before touching anything
            raise ValueError("the feed is not RSS")
    except Exception as e:
        print(f"[STOP] can't read the wallet or the feed: {str(e)[:200]}")
        return 1
    take_in(txs, state, rss, app_id, max_sats)

    open_boosts = [(h, b) for h, b in sorted(state["boosts"].items(), key=lambda kv: kv[1].get("settled_at", 0))
                   if b["status"] == "open"]
    if not live:
        print(f"DRY RUN: {len(open_boosts)} boost(s) to split; nothing is sent or saved")
        for h, b in open_boosts:
            print("\n".join(describe(h, b)))
    else:
        save_state(state)
        runner = Runner(wallet, state, um_jar._safe_json, limit=args.limit)
        for h, b in open_boosts:
            print(f"  {h[:8]} ep {b['episode']}: {b['amount'] // 1000:,} sats")
            b.pop("reason", None)
            try:
                runner.work(h, b)
            except Hold as e:
                b["reason"] = str(e)
                save_state(state)
            except StopRun as e:
                print(f"  [stop] {e}")
                break
            except Exception as e:           # one bad boost must not stop the rest
                b["reason"] = f"unexpected: {str(e)[:160]}"
                save_state(state)
    flags = needs_a_person(state)
    if flags:
        print("\nNeeds you:\n  " + "\n  ".join(flags))
    return 1 if flags else 0


if __name__ == "__main__":
    sys.exit(main())

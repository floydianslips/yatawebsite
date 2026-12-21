"""Tests for the Like'um Jar listener. Run: python3 bots/um-jar/test_jar_listen.py
No network, no wallet."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shared"))

import jar_listen as jl  # noqa: E402

WALLET, ME = "a" * 64, "b" * 64


def ev(kind=23196, pubkey=WALLET, p=ME, content="x"):
    return {"id": "e1", "kind": kind, "pubkey": pubkey, "tags": [["p", p]], "content": content,
            "created_at": 1, "sig": "s"}


def ok(_):
    return True


def test_only_signed_notifications_from_the_wallet_to_us_count():
    assert jl.is_wallet_notification(ev(), WALLET, ME, ok)
    assert jl.is_wallet_notification(ev(kind=23197), WALLET, ME, ok)
    assert not jl.is_wallet_notification(ev(kind=23195), WALLET, ME, ok)   # a reply, not a notification
    assert not jl.is_wallet_notification(ev(pubkey="c" * 64), WALLET, ME, ok)
    assert not jl.is_wallet_notification(ev(p="c" * 64), WALLET, ME, ok)
    assert not jl.is_wallet_notification(ev(), WALLET, ME, lambda e: False)  # bad signature

    def boom(_):
        raise ValueError("bad sig")
    assert not jl.is_wallet_notification(ev(), WALLET, ME, boom)


def test_describe_reads_received_payments_and_skips_the_rest():
    got = {"notification_type": "payment_received", "notification": {"amount": 1_000_000}}
    sent = {"notification_type": "payment_sent", "notification": {"amount": 5000}}
    assert jl.describe_notification(ev(), lambda c: json.dumps(got)) == "payment_received 1,000 sats"
    assert jl.describe_notification(ev(), lambda c: json.dumps(sent)) is None
    # NIP-44 (or unreadable) still means "go look"
    assert jl.describe_notification(ev(kind=23197), lambda c: "") == ""
    assert jl.describe_notification(ev(), lambda c: "not json") == ""


def test_filter_asks_for_both_notification_kinds_to_this_connection():
    f = jl.notify_filter(WALLET, ME, 100)
    assert f == {"kinds": [23196, 23197], "authors": [WALLET], "#p": [ME], "since": 100}


def test_refresher_waits_for_quiet_and_spaces_runs():
    clock = [0.0]
    runs = []
    r = jl.Refresher(lambda: runs.append(clock[0]), now=lambda: clock[0])
    assert not r.tick()                      # nothing poked
    r.poke()
    clock[0] = jl.DEBOUNCE - 1
    assert not r.tick()                      # still in the burst
    r.poke()                                 # another payment: wait again
    clock[0] = jl.DEBOUNCE + 5
    assert not r.tick()
    clock[0] = 2 * jl.DEBOUNCE
    assert r.tick() and runs == [2 * jl.DEBOUNCE]
    assert not r.tick()                      # one run per burst
    r.poke()
    clock[0] += jl.DEBOUNCE                  # quiet again, but too soon after the last run
    assert not r.tick()
    clock[0] = runs[0] + jl.MIN_GAP
    assert r.tick() and len(runs) == 2


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)

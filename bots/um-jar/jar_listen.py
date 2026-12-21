#!/usr/bin/env python3
"""Like'um Jar listener: refresh the jar page the moment sats land in it.

Josh, 2026-12-21: "is there a way to make the wallet ping it when there are
sats added?" Alby Hub sends NIP-47 notifications to a connection that has
"Receive wallet notifications" on. This stays connected to the jar
connection's relay (UM_JAR_NWC, read-only: balance, history, notifications)
and, on a payment_received, reruns um_jar.py without --pay, so the balance and
the chipped-in list on /likeum-jar catch up within about a minute.

It never sends, signs a payment or writes to the wallet. A burst of payments
makes one run (it waits DEBOUNCE seconds for the burst to end), and runs are at
least MIN_GAP seconds apart.

Usage (on the VPS, as yata, from the repo root; normally the
yata-umjar-listen systemd service runs it):
    .venv/bin/python bots/um-jar/jar_listen.py
    .venv/bin/python bots/um-jar/jar_listen.py --once   # refresh now and exit
"""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))

import um_jar  # noqa: E402

# NIP-47: 23196 is a notification with NIP-04 content, 23197 the same with
# NIP-44. Alby Hub sends both; one of either is enough to refresh.
NOTIFY_KINDS = (23196, 23197)
DEBOUNCE = 20       # seconds of quiet before a refresh
MIN_GAP = 60        # seconds between refreshes
IDLE_PING = 120     # ping the relay after this long with no message
MAX_BACKOFF = 300   # longest wait before reconnecting
REFRESH_TIMEOUT = 600


def log(msg):
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}", flush=True)


def notify_filter(wallet, client_pub, since):
    return {"kinds": list(NOTIFY_KINDS), "authors": [wallet], "#p": [client_pub], "since": since}


def is_wallet_notification(ev, wallet, client_pub, verify=None):
    """True when ev is a notification event from the jar wallet to this
    connection, with a valid signature."""
    if not isinstance(ev, dict) or ev.get("kind") not in NOTIFY_KINDS:
        return False
    if ev.get("pubkey") != wallet:
        return False
    if not any(t[:2] == ["p", client_pub] for t in ev.get("tags") or [] if isinstance(t, list)):
        return False
    if verify is None:
        from pynostr.event import Event

        def verify(e):
            return Event.from_dict(e).verify()
    try:
        return bool(verify(ev))
    except Exception:
        return False


def describe_notification(ev, decrypt):
    """'payment_received 1,000 sats' for a NIP-04 notification we can read;
    None when it is something other than a received payment; '' when we
    can't read it (NIP-44), which still counts as a reason to refresh."""
    if ev.get("kind") != 23196:
        return ""
    try:
        body = json.loads(decrypt(ev["content"]))
    except Exception:
        return ""
    kind = body.get("notification_type")
    if kind != "payment_received":
        return None
    n = body.get("notification") or {}
    sats = int(n.get("amount") or 0) // 1000
    return f"payment_received {sats:,} sats"


class Refresher:
    """Debounces notifications into um_jar.py runs."""

    def __init__(self, run, now=time.monotonic):
        self.run, self.now = run, now
        self.due = None
        self.last = None

    def poke(self):
        self.due = self.now() + DEBOUNCE

    def tick(self):
        if self.due is None or self.now() < self.due:
            return False
        if self.last is not None and self.now() - self.last < MIN_GAP:
            self.due = self.last + MIN_GAP
            return False
        self.due = None
        self.last = self.now()
        self.run()
        return True


def run_um_jar():
    """um_jar.py with no --pay: reads the wallet and boosts, publishes the JSON."""
    log("refreshing the jar")
    try:
        p = subprocess.run([sys.executable, str(HERE / "um_jar.py")], cwd=str(HERE.parent.parent),
                           capture_output=True, text=True, timeout=REFRESH_TIMEOUT)
        tail = [line for line in (p.stdout + p.stderr).splitlines() if line.strip()][-4:]
        for line in tail:
            log("  " + line.strip())
        if p.returncode:
            log(f"  um_jar.py exited {p.returncode}")
    except subprocess.TimeoutExpired:
        log("  um_jar.py took too long; left it")


def listen(uri, refresher):
    import websocket
    from pynostr.key import PrivateKey

    wallet, relays, secret = um_jar.parse_nwc(uri)
    key = PrivateKey(bytes.fromhex(secret))
    client_pub = key.public_key.hex()

    def decrypt(content):
        return key.decrypt_message(content, wallet)

    seen = set()
    backoff = 5
    since = int(time.time())
    while True:
        ws = None
        try:
            ws = websocket.create_connection(relays[0], timeout=30)
            ws.send(json.dumps(["REQ", "umjar-listen", notify_filter(wallet, client_pub, since - 60)]))
            log(f"listening on {relays[0]}")
            backoff = 5
            quiet = 0.0
            while True:
                ws.settimeout(5)
                try:
                    msg = json.loads(ws.recv())
                    quiet = 0.0
                except websocket.WebSocketTimeoutException:
                    quiet += 5
                    if quiet >= IDLE_PING:
                        ws.ping()
                        quiet = 0.0
                    refresher.tick()
                    continue
                if msg[:2] == ["EVENT", "umjar-listen"] and len(msg) > 2:
                    ev = msg[2]
                    if ev.get("id") in seen or not is_wallet_notification(ev, wallet, client_pub):
                        continue
                    seen.add(ev.get("id"))
                    since = max(since, int(ev.get("created_at") or 0))
                    what = describe_notification(ev, decrypt)
                    if what is None:
                        continue
                    log(f"wallet says: {what or 'something changed'}")
                    refresher.poke()
                elif msg[:1] == ["CLOSED"]:
                    raise ConnectionError(f"relay closed the subscription: {msg[2:]}")
                refresher.tick()
        except KeyboardInterrupt:
            raise
        except Exception as e:
            log(f"connection lost ({e}); retrying in {backoff}s")
            time.sleep(backoff)
            backoff = min(backoff * 2, MAX_BACKOFF)
            since = int(time.time()) - 60
        finally:
            if ws is not None:
                try:
                    ws.close()
                except Exception:
                    pass


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--once", action="store_true", help="refresh the jar now and exit")
    args = ap.parse_args(argv)
    if args.once:
        run_um_jar()
        return 0
    uri = um_jar.load_config(um_jar.CREDENTIALS_FILE).get("UM_JAR_NWC")
    if not uri:
        raise SystemExit("UM_JAR_NWC is not set in credentials.env")
    listen(uri, Refresher(run_um_jar))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)

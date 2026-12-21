#!/usr/bin/env python3
"""Search the text of every Alby Hub transaction: the description, the
boostagram message (inline or in the raw 7629169 TLV record), and an
LNURL comment. Read-only: it only GETs /api/transactions, the same call the
sats-log bot makes, with the same ALBY_HUB_URL and ALBY_TOKEN.

  python3 bots/tools/search_hub.py like              # any transaction mentioning "like"
  python3 bots/tools/search_hub.py "um ?jar" --in    # a regex, incoming only
"""
import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import requests

CREDENTIALS = Path.home() / ".config/nostr-bots/credentials.env"


def load_config():
    out = {}
    for line in CREDENTIALS.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def texts(tx):
    """Every piece of human text a transaction carries."""
    found = [tx.get("description") or ""]
    bg = tx.get("boostagram") or {}
    if isinstance(bg, dict):
        found += [bg.get("message") or "", bg.get("senderName") or bg.get("sender_name") or ""]
    meta = tx.get("metadata") or {}
    if isinstance(meta, dict):
        found.append(str(meta.get("comment") or ""))
        payer = meta.get("payer_data") or {}
        if isinstance(payer, dict):
            found.append(str(payer.get("name") or ""))
        for rec in meta.get("tlv_records") or []:
            if isinstance(rec, dict) and str(rec.get("type")) == "7629169":
                try:
                    raw = json.loads(bytes.fromhex(rec.get("value") or "").decode("utf-8", "replace"))
                    found += [str(raw.get("message") or ""), str(raw.get("sender_name") or "")]
                except (ValueError, AttributeError):
                    pass
    return [t for t in dict.fromkeys(found) if t]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("pattern", help="text or regex to look for (case ignored)")
    ap.add_argument("--in", dest="incoming", action="store_true", help="incoming payments only")
    args = ap.parse_args()
    rx = re.compile(args.pattern, re.IGNORECASE)
    cfg = load_config()
    url, token = cfg["ALBY_HUB_URL"].rstrip("/"), cfg["ALBY_TOKEN"]
    offset, hits, seen = 0, 0, 0
    while True:
        r = requests.get(f"{url}/api/transactions?limit=100&offset={offset}",
                         headers={"Authorization": f"Bearer {token}"}, timeout=30)
        r.raise_for_status()
        page = r.json().get("transactions") or []
        if not page:
            break
        for tx in page:
            seen += 1
            if args.incoming and tx.get("type") != "incoming":
                continue
            match = [t for t in texts(tx) if rx.search(t)]
            if not match:
                continue
            hits += 1
            when = tx.get("settledAt") or tx.get("createdAt") or ""
            sats = int(tx.get("amount") or 0) // 1000
            print(f"{str(when)[:10]}  {tx.get('type', '?'):8} {sats:>7} sats  " + " | ".join(m.replace("\n", " ")[:200] for m in match))
        offset += len(page)
    print(f"\n{hits} of {seen} transactions match /{args.pattern}/", file=sys.stderr)


if __name__ == "__main__":
    main()

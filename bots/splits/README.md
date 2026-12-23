# Splits

On an episode that shares its boosts, "Pay with any wallet" can only show one
QR code, and a code pays one address. So the whole boost is paid to an Alby Hub
sub-wallet called **Splits**, and `splits.py` passes the shares on: everyone in
the episode's `<podcast:value>` block first, then the rest to
yatapermanerd@getalby.com. The rules and the commands are at the top of
`splits.py`; `python3 bots/splits/test_splits.py` checks them (no network).

## Who sees what

- **The show's bots** read wallet Splits (`SPLITS_APP_ID` in
  `bots/shared/feeds.py`): one boost, one note, one ledger row, for what
  landed. The show's share moving to its own wallet carries no boost tag, so
  it is never a second boost.
- **Helipad** reads the boost from the invoice paid into Splits, which carries
  the same `rss::payment::boost` link as a show boost.

## Setup

Do these in order. The site's button for these episodes stays off until the
last step.

1. **Alby Hub:** make a sub-wallet named "Splits" and give it a lightning
   address. Its id is the `customValue` here:

       curl -s https://getalby.com/.well-known/keysend/NAME

2. **Alby Hub:** make a connection *on that sub-wallet* that may send
   payments, read the balance, read the history and look up invoices. Give it
   a daily limit if the Hub offers one.
3. **Overspend test**, before anything else uses the wallet: move 100 sats in,
   try to pay a 1,000 sat invoice from it, and see it refused. If it is not
   refused, stop: the sub-wallet is not the hard stop this design needs.
4. **Repo:** set `SPLITS_APP_ID` in `feeds.py`, commit, and pull on the server.
   The boost and ledger bots must have it before a boost arrives.
5. **Server,** `~/.config/nostr-bots/credentials.env` (mode 600):

       SPLITS_NWC=nostr+walletconnect://…
       SPLITS_MAX_SATS_PER_BOOST=25000

   then `python3 bots/splits/splits.py --init` and a dry run,
   `python3 bots/splits/splits.py`.
6. **Site:** set `SPLITS_LN_ADDRESS` in
   `login-widget/src/lib/recipientOverrides.js`, rebuild, bump `sw.js`, deploy.
7. **First boost:** pay one, read the dry run, then pay by hand with the
   setting on for that one command:

       SPLITS_LIVE=yes .venv/bin/python bots/splits/splits.py --pay --limit 1

8. **Timer** (the VPS has no cron). As root, two files in `/etc/systemd/system`:

       # yata-splits.service
       [Unit]
       Description=YATA Splits: pay the guests' shares of QR boosts
       Wants=network-online.target
       After=network-online.target
       [Service]
       Type=oneshot
       User=yata
       WorkingDirectory=/home/yata/yatawebsite
       Environment=SPLITS_LIVE=yes
       ExecStart=/home/yata/yatawebsite/.venv/bin/python bots/splits/splits.py --pay

       # yata-splits.timer
       [Unit]
       Description=Run YATA Splits every 5 minutes
       [Timer]
       OnCalendar=*:0/5
       [Install]
       WantedBy=timers.target

   then `systemctl daemon-reload && systemctl enable --now yata-splits.timer`.
   Its log is `journalctl -u yata-splits`. The service shows as "failed" while
   something needs a person (`--status`); the timer goes on running.

To stop all payouts: `systemctl disable --now yata-splits.timer`. To stop new
boosts, empty `SPLITS_LN_ADDRESS` and deploy.

⚠️ `state.json` is the only record of what was paid. It is not in git. Never
delete it and `--init` again while boosts are waiting: the waiting ones would
be left alone, and restoring an old copy could pay a guest twice.

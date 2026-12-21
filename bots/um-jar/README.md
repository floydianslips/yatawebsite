# The Like'um Jar

A swear jar for filler words. Every time a host says "um", or "like" as a
filler, sats go into a jar: an Alby Hub sub-wallet of its own. The page is
[youarethealgo.com/likeum-jar](https://youarethealgo.com/likeum-jar)
(`/um-jar` redirects there).

| File | What it does |
|---|---|
| `um_jar.py` | Counts each episode's ums and filler likes, reads the jar's balance, pays the jar per filler (`--pay` only), writes `data/um-jar.json` |
| `audio_pass.py` | Runs Whisper on each episode's MP3 with the fillers kept, into `audio/yata-ep###.vtt` |
| `test_um_jar.py` | `python3 -m pytest bots/um-jar/test_um_jar.py` |

## Where the words come from

- **Likes** come from Podhome's transcripts in the feed. They keep filler
  likes and name the speakers.
- **Ums** need the audio pass. Podhome's transcripts leave every um out:
  across all 24 episodes, checked 2026-12-20, there isn't one. Once
  `audio_pass.py` has heard an episode, its ums count, each one credited to
  whoever Podhome's transcript says is talking at that moment.
- `UM_JAR_HOSTS` (Permanerd) counts on every episode. Everyone else counts only
  on the episodes the feed credits them on (`<podcast:person>`): Oshi, guest
  hosts and guests alike. `UM_JAR_ALIASES` maps a credit name to the
  transcript's (`Normie Eric=Eric Veal`). Lines labelled "Unknown" go to the
  one credited person the transcript never names, when there is exactly one;
  otherwise they count as "Speaker not named".
- Only `UM_JAR_PAYERS` (Permanerd, Oshi) are billed, 20 sats a filler. Anyone
  else's fillers are shown "on the house"; listeners can cover them from the
  page, and boosts that mention the jar are credited under "Chipped in".
- A "like" counts only when the transcript marks it as a filler: set off by a
  comma ("it was, like, huge"), next to another filler, or doubled. It never
  counts after a subject or modal ("I like", "I'd like"). Both counts are a
  floor.

## Setup

1. **In Alby Hub**, create a sub-wallet named "Like'um Jar" and give it a
   lightning address. Then make two connections:
   - On the jar: a read-only connection with **Read your balance** and
     **Read transaction history** (`get_balance`, `list_transactions`), so
     the page shows the balance and credits listeners' tips.
   - On the wallet that pays in (Permanerd's, or the show's): a connection
     with **Send payments** and a monthly **budget** (for example 25,000
     sats). The budget caps what a bug could ever spend.
2. **Add to `~/.config/nostr-bots/credentials.env`:**

   ```
   UM_JAR_LN_ADDRESS=likeum@getalby.com
   UM_JAR_NWC=nostr+walletconnect://…        # the jar's read-only one
   UM_JAR_PAYER_NWC=nostr+walletconnect://…  # the payer's, with a budget
   UM_JAR_SATS_PER_UM=20
   UM_JAR_SATS_PER_LIKE=20
   UM_JAR_HOSTS=Permanerd
   UM_JAR_PAYERS=Permanerd,Oshi
   UM_JAR_PAY_FROM_EPISODE=25                # the first episode billed
   UM_JAR_MAX_SATS_PER_EPISODE=10000
   ```

3. **Whisper**, in a venv at the repo root:

   ```
   python3 -m venv .venv-whisper
   .venv-whisper/bin/pip install faster-whisper requests nvidia-cublas-cu12 nvidia-cudnn-cu12
   bots/um-jar/run-audio-pass.sh --episode 24
   ```

   `run-audio-pass.sh` puts the NVIDIA libraries on the library path. On a
   machine without a GPU, skip the two `nvidia-` packages and add
   `--device cpu --compute-type int8`. Every episode uses the same model,
   large-v3-turbo (the default): medium.en and smaller drop most ums.
4. **A dry run:** `python3 um_jar.py --dry-run` prints every episode's count
   and what `--pay` would pay, and pays nothing.
5. **The first live payment:** `python3 um_jar.py --pay --limit 1`. This
   moves real sats, so check the jar in Alby Hub afterwards.
6. **On a timer:** run `audio_pass.py` and then `um_jar.py --pay` nightly.

## Running it on the VPS

Neither script needs the LAN: NWC talks to the wallet through a relay. Both
run on the VPS as user `yata`, from `/home/yata/yatawebsite`, with the other
bots. `um_jar.py` pushes `um-jar.json` to localhost as `deploy-yata`, into
`/srv/yata-data/` (`RELAY_VPS_HOST=localhost` in yata's credentials.env), and
reads the boosts from `UM_JAR_BOOSTS_FILE=/srv/yata-data/sats.json`.
`audio/` is gitignored: copy the heard episodes up once from wherever the
backlog was run. Nightly, in yata's crontab:

    0 3 * * * cd $HOME/yatawebsite && .venv/bin/python bots/um-jar/audio_pass.py --device cpu --compute-type int8 --limit 1 >> $HOME/um-jar.log 2>&1; .venv/bin/python bots/um-jar/um_jar.py >> $HOME/um-jar.log 2>&1

## Updating the moment sats land

`jar_listen.py` keeps a connection open to the jar's NWC relay and waits for
Alby Hub's payment notifications (turn on "Receive wallet notifications" for
the jar connection). On a received payment it reruns `um_jar.py` (never with
`--pay`), so the page catches up in about a minute. A burst of payments makes
one run. It runs as the `yata-umjar-listen` systemd service; its log is
`journalctl -u yata-umjar-listen`. `um_jar.py` takes a lock (`.run.lock`), so
a refresh waits for the nightly run instead of racing it.

## Comparing with other podcasts

`compare.py` hears the latest full episodes (3 by default) of each show in
`compare-shows.txt` with the same model, prompt and counting rules as YATA,
and writes `compare.json`, which `um_jar.py` folds into the page's data
("How YATA stacks up"). Run it where there is a GPU:

    bots/um-jar/run-audio-pass.sh compare

then commit `compare.json` and pull on the VPS. What it heard is kept in
`compare-audio/` (gitignored), so a rerun only hears new episodes.

## If a payment is left pending

A payment the wallet didn't confirm (a crash, a lost reply) is saved as
`pending` and never retried. Nothing more is paid until you settle it. Look
in the payer wallet, then run one of these:

    python3 um_jar.py --mark-paid 24      # it went through
    python3 um_jar.py --clear-pending 24  # it did not

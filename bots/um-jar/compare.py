#!/usr/bin/env python3
"""Like'um Jar: how YATA's ums compare with other podcasts.

Josh, 2026-12-21: "is there a way to check against a list of podcasts to
compare?" Each show on compare-shows.txt gets the same treatment as YATA: its
latest full episodes' final MP3s, heard by the same Whisper model with the
same filler prompt (audio_pass.hear), counted with the same rules (um_jar).
Shows' own published transcripts are not used: most are cleaned up, ums cut.

Writes bots/um-jar/compare.json (committed: um_jar.py folds it into
um-jar.json for the page). What it heard is kept in compare-audio/ (git-
ignored), so a rerun only hears new episodes.

Run on a machine with a GPU (a three-hour episode takes minutes there and
hours on the VPS's CPU), from the repo root. run-audio-pass.sh puts the
GPU libraries on the path:
    bots/um-jar/run-audio-pass.sh compare               # 3 latest each
    bots/um-jar/run-audio-pass.sh compare --per-show 5
    bots/um-jar/run-audio-pass.sh compare --count-only  # no listening
"""

import argparse
import hashlib
import json
import re
import sys
import tempfile
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))

import um_jar  # noqa: E402

SHOWS_FILE = HERE / "compare-shows.txt"
HEARD_DIR = HERE / "compare-audio"
OUT_FILE = HERE / "compare.json"
MIN_MINUTES = 20        # trailers, clips and bonus snippets are not a fair sample
FEED_MAX_BYTES = 40 * 1024 * 1024  # some big shows' feeds are tens of MB


def load_shows(path=SHOWS_FILE):
    """[(name, feed_url, how_many)] from 'Name | https://feed' lines, with an
    optional third field: a number of latest episodes, or 'all' (Josh,
    2026-12-21: the small shows' "entire catalogue"). how_many is None
    for --per-show, 0 for all."""
    out = []
    for line in Path(path).read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        parts = [x.strip() for x in line.split("|")]
        if len(parts) < 2 or not parts[0] or not parts[1].startswith("https://"):
            continue
        n = parts[2].lower() if len(parts) > 2 else ""
        how = 0 if n == "all" else int(n) if n.isdigit() and int(n) > 0 else None
        out.append((parts[0], parts[1], how))
    return out


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def duration_minutes(text):
    """itunes:duration as minutes: '3:02:11', '45:10' or '2710' (seconds)."""
    text = (text or "").strip()
    if not text:
        return None
    try:
        parts = [float(p) for p in text.split(":")]
    except ValueError:
        return None
    secs = 0.0
    for p in parts:
        secs = secs * 60 + p
    return secs / 60


def latest_episodes(rss, n, min_minutes=MIN_MINUTES):
    """The n newest (n=0: all) items with audio and at least min_minutes (when the feed
    says how long), newest first: [{key, title, date, audio, minutes}]."""
    eps = []
    for item in re.findall(r"<item\b[^>]*>([\s\S]*?)</item>", rss):
        enc = re.search(r"<enclosure\b[^>]*>", item)
        audio = um_jar._attr(enc.group(0), "url") if enc else None
        if not audio:
            continue
        mins = duration_minutes(um_jar._text_of(item, "itunes:duration"))
        if mins is not None and mins < min_minutes:
            continue
        when = None
        try:
            when = parsedate_to_datetime(um_jar._text_of(item, "pubDate")).astimezone(timezone.utc)
        except Exception:
            pass
        guid = um_jar._text_of(item, "guid") or audio
        eps.append({"key": hashlib.sha1(guid.encode()).hexdigest()[:12],
                    "title": um_jar._text_of(item, "title")[:200],
                    "date": when.strftime("%Y-%m-%d") if when else None,
                    "when": when or datetime.min.replace(tzinfo=timezone.utc),
                    "audio": audio, "minutes": mins})
    eps.sort(key=lambda e: e["when"], reverse=True)
    for e in eps:
        del e["when"]
    return eps[:n] if n else eps


def count_vtt(vtt):
    """Everyone's fillers in one heard episode (no speakers: the whole show)."""
    got = {"ums": 0, "uhs": 0, "likes": 0, "words": 0}
    for s in um_jar.parse_cues(vtt):
        got["ums"] += um_jar.count_ums(s.text)
        got["uhs"] += um_jar.count_uhs(s.text)
        got["likes"] += um_jar.count_likes(s.text)
        got["words"] += um_jar.count_spoken_words(s.text)
    return got


def per100(n, words):
    return round(n / words * 100, 2) if words else None


def summarize(name, feed, episodes):
    """One show's entry: totals over the sampled episodes and each episode."""
    tot = {k: sum(e[k] for e in episodes) for k in ("ums", "uhs", "likes", "words")}
    return {
        "name": name,
        "feed": feed,
        **tot,
        # Ums and uhs per 100 words: the figure the everyday-talk study counted.
        "ums_per_100": per100(tot["ums"], tot["words"]),
        # With the filler likes as well: the Filler-o-meter's figure.
        "fillers_per_100": per100(tot["ums"] + tot["likes"], tot["words"]),
        "episodes": [{k: e[k] for k in ("title", "date", "ums", "uhs", "likes", "words")} for e in episodes],
    }


def keep_earlier(shows, listed, path):
    """A listed show this run could not count (its feed was down, a download
    failed, --count-only with nothing heard) keeps its last numbers instead of
    dropping off the page. A show taken out of compare-shows.txt goes."""
    try:
        before = json.loads(Path(path).read_text(encoding="utf-8")).get("shows") or []
    except (OSError, ValueError):
        return shows
    have = {s["name"] for s in shows}
    kept = [s for s in before if isinstance(s, dict) and s.get("name") in listed and s["name"] not in have]
    for s in kept:
        print(f"{s['name']}: not counted this run, keeping its last numbers")
    return shows + kept


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--per-show", type=int, default=3, help="latest full episodes to hear per show")
    ap.add_argument("--count-only", action="store_true", help="count what is already heard; hear nothing")
    ap.add_argument("--only", action="append", metavar="NAME",
                    help="this show only (repeatable); the others keep their last numbers")
    ap.add_argument("--model", default="large-v3-turbo", help="keep it the same as YATA's audio_pass.py")
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--compute-type", default="auto")
    args = ap.parse_args(argv)

    import requests
    import audio_pass

    model = None
    shows = []
    for name, feed, how_many in load_shows():
        if args.only and name.lower() not in {o.lower() for o in args.only}:
            continue
        print(f"{name}: reading {feed}", flush=True)
        try:
            r = requests.get(feed, timeout=60, headers={"User-Agent": "YATA-Bots/1.0 (+https://youarethealgo.com)"})
            r.raise_for_status()
            rss = r.content[:FEED_MAX_BYTES].decode(r.encoding or "utf-8", errors="replace")
        except Exception as e:
            print(f"  [skip] feed unavailable: {e}")
            continue
        folder = HEARD_DIR / slug(name)
        folder.mkdir(parents=True, exist_ok=True)
        heard = []
        for ep in latest_episodes(rss, args.per_show if how_many is None else how_many):
            vtt_path = folder / f"{ep['key']}.vtt"
            if not vtt_path.exists():
                if args.count_only:
                    continue
                if model is None:
                    model = audio_pass.load_model(args.model, args.device, args.compute_type)
                with tempfile.TemporaryDirectory() as tmp:
                    mp3 = Path(tmp) / "episode.mp3"
                    print(f"  {ep['date']} {ep['title'][:60]}: downloading…", flush=True)
                    try:
                        size = audio_pass.download(ep["audio"], mp3)
                    except Exception as e:
                        print(f"    [skip] {e}")
                        continue
                    print(f"    {size / 1e6:.0f} MB, listening…", flush=True)
                    segs = audio_pass.hear(model, mp3)
                tmp_out = vtt_path.with_suffix(".vtt.tmp")
                tmp_out.write_text(audio_pass.to_vtt(segs), encoding="utf-8")
                tmp_out.replace(vtt_path)
            got = count_vtt(vtt_path.read_text(encoding="utf-8"))
            print(f"  {ep['date']} {ep['title'][:60]}: {got['ums']} ums ({got['uhs']} uhs), "
                  f"{got['likes']} likes, {got['words']} words", flush=True)
            heard.append({**ep, **got})
        if heard:
            s = summarize(name, feed, heard)
            print(f"  → {s['ums_per_100']} ums per 100 words over {len(heard)} episodes")
            shows.append(s)

    shows = keep_earlier(shows, [n for n, *_ in load_shows()], OUT_FILE)
    out = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "model": args.model,
        "per_show": args.per_show,  # the default; a show may ask for more
        "shows": sorted(shows, key=lambda s: s["ums_per_100"] or 0),
    }
    OUT_FILE.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"wrote {OUT_FILE.relative_to(HERE.parent.parent)}: commit it, and the next um_jar.py run shows it")
    return 0


if __name__ == "__main__":
    sys.exit(main())

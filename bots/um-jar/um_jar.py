#!/usr/bin/env python3
"""The Like'um Jar: a swear jar for "um" and filler "like".

Josh's asks (2026-12-20): "create an um jar that links to another alby
subwallet. the jar gets added to every time a host says um. like a swear jar",
then "a like'um jar page that has a breakdown. also the use of 'like' when it
is out of context and used as a filler word" (count_likes has the rule).

Each run:

  1. Reads the YATA feed and, for every episode, its transcript: a repo
     `transcripts/yata-ep###.txt` when one is posted, else the item's
     <podcast:transcript> (JSON, WebVTT, SRT, HTML or plain text, best first).
  2. Counts the ums (`um`, `umm`, `uhm`, `uh`, …; never `hmm`) and filler
     likes (see count_likes) of UM_JAR_HOSTS on every episode and of the
     co-hosts and guests the feed credits on that episode (see tally). When
     the transcript names its speakers, anyone else is left out; when it names none, every um counts and the episode is marked
     `speakers: false` so the page can say so.
  3. Reads the jar sub-wallet's balance over its own read-only NWC connection
     (UM_JAR_NWC, get_balance only).
  4. With --pay, pays UM_JAR_SATS_PER_UM per um for each unpaid episode from
     the payer's NWC connection (UM_JAR_PAYER_NWC, pay_invoice with a budget)
     plus UM_JAR_SATS_PER_LIKE per filler like, to the jar's lightning
     address (UM_JAR_LN_ADDRESS), as a real swear jar.
  5. Writes data/um-jar.json and pushes it to the VPS, where /api/um-jar
     reads it for youarethealgo.com/likeum-jar.

⚠️ --pay moves real sats. Without it nothing is paid (a dry run prints what
it would pay). Payments also refuse to start until UM_JAR_PAY_FROM_EPISODE
is set, so the back catalogue is billed only on purpose. An episode is paid
once: a later change to its transcript never pays it again or tops it up.
A payment that was started but not confirmed (a crash, a lost reply) is held
as `pending` and never retried by the bot: check the wallet, then clear it
with --clear-pending EP.

Config, in ~/.config/nostr-bots/credentials.env (the bots' usual file):

  UM_JAR_LN_ADDRESS=umjar@getalby.com     # the jar sub-wallet's address
  UM_JAR_NWC=nostr+walletconnect://…      # the jar's own, read-only: get_balance, and
                                          # list_transactions to credit tips
  UM_JAR_PAYER_NWC=nostr+walletconnect://…# who pays in: pay_invoice + budget
  UM_JAR_SATS_PER_UM=20
  UM_JAR_SATS_PER_LIKE=20                 # optional; defaults to the um rate
  UM_JAR_PAYERS=Permanerd,Oshi            # whose fillers are billed (the default);
                                          # everyone else's are shown, not billed
  UM_JAR_BOOSTS_FILE=/srv/yata-data/sats.json   # on the VPS; else
                                          # UM_JAR_BOOSTS_URL (default data.youarethealgo.com/sats.json)
  UM_JAR_HOSTS=Permanerd                  # counted on every episode (the default); anyone
                                          # the feed credits on an episode counts there too
  UM_JAR_ALIASES=Normie Eric=Eric Veal    # credit name=transcript name (the default)
  UM_JAR_PAY_FROM_EPISODE=25              # first episode --pay bills
  UM_JAR_MAX_SATS_PER_EPISODE=10000       # a runaway count is refused, not paid

Usage:
  python3 um_jar.py                 # count, read the balance, write + push the JSON
  python3 um_jar.py --dry-run       # print only: no JSON, no push, no state
  python3 um_jar.py --pay           # …and pay the unpaid episodes (real sats)
  python3 um_jar.py --pay --limit 1 # at most one payment this run
  python3 um_jar.py --episode 24    # print one episode's count and its fillers in context
  # On the VPS: runs as user yata from /home/yata/yatawebsite and pushes to
  # localhost as deploy-yata, into /srv/yata-data/ (RELAY_VPS_HOST=localhost).

It needs no LAN access (NWC goes through a relay), so it can run on the VPS
next to audio_pass.py, which is where Whisper fits best.
"""

import argparse
import hashlib
import html
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE.parent / "shared"))

CREDENTIALS_FILE = Path.home() / ".config/nostr-bots/credentials.env"
STATE_FILE = HERE / "state.json"
LOCK_FILE = HERE / ".run.lock"
OUT_JSON = REPO_ROOT / "data" / "um-jar.json"
REMOTE_NAME = "um-jar.json"
VPS_KEY_FILE = Path.home() / ".ssh" / "relay_mynostr_ed25519"
TRANSCRIPTS_DIR = REPO_ROOT / "transcripts"
# What audio_pass.py heard in each episode's MP3, fillers kept (gitignored).
AUDIO_DIR = HERE / "audio"

DEFAULT_SATS_PER_UM = 20  # Josh, 2026-12-20: "it is 20 sats per um"
# The show's host, counted on every episode. Everyone else counts only on the
# episodes the feed credits them on (<podcast:person>): Josh, 2026-12-20,
# "only put oshi on episodes that he is credited on. on other episodes check
# the co host or guest and use them."
DEFAULT_HOSTS = "Permanerd"
# Who pays into the jar for their own fillers (Josh, 2026-12-20: "split out
# just permanerds and oshi fillers. They are the ones that have agreed to
# pay"). Anyone else's fillers are counted and shown, never billed: a
# listener can cover them instead.
DEFAULT_PAYERS = "Permanerd,Oshi"
# Where the show's boosts are (the sats-log bot's sats.json): a boost whose
# message names the jar counts as paid into it. On the VPS, read the file in
# place with UM_JAR_BOOSTS_FILE=/srv/yata-data/sats.json.
DEFAULT_BOOSTS_URL = "https://data.youarethealgo.com/sats.json"
BOOSTS_MAX_BYTES = 16 * 1024 * 1024
# Credit name=transcript name, for a person the feed and Podhome spell apart.
DEFAULT_ALIASES = "Normie Eric=Eric Veal"
DEFAULT_MAX_SATS_PER_EPISODE = 10_000
MAX_PAYMENTS_PER_RUN = 5
TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024
FEED_MAX_BYTES = 10 * 1024 * 1024

# ---------------------------------------------------------------------------
# Counting
# ---------------------------------------------------------------------------

# um, umm, ummmm, uhm, uhmm, and uh, uhh (Josh, 2026-12-20: "use the uhs as
# well") — a whole word only, so "umbrella", "drum", "yum" and "huh" never
# count, nor "hmm", nor the "uh" of "uh-huh" / "uh-oh" (a yes and an oops, not
# fillers). A hyphenated "um-" (a cut-off um) counts once.
UM_RE = re.compile(r"(?<![\w'’])(?:u+h?m+|u+h+)(?![\w'’]|-(?:huh|oh)\b)", re.IGNORECASE)


def count_ums(text):
    return len(UM_RE.findall(text or ""))


def count_uhs(text):
    """How many of count_ums's matches are an uh (uh, uhh; no m). They are
    in the ums count already; this is so the page can show them apart."""
    return sum(1 for m in UM_RE.finditer(text or "") if "m" not in m.group(0).lower())


# "like" as a filler (Josh, 2026-12-20: "the use of 'like' when it is out of
# context and used as a filler word"). Telling it from the verb ("I like
# soil") and the comparison ("looks like a tree") needs grammar we do not
# have, so the rule only counts the likes a transcript marks as filler:
#
#   - set off by a comma or dash after it: "it was, like, huge", "Like, why?",
#     "he was like, no way", "something like, fifty sats";
#   - next to another filler: "like um", "uh like";
#   - said twice: "like like" counts the second;
#
# and never one after a subject, modal or "to" ("I like, um, coffee", "I'd
# like", "don't like", "to like"), which is the verb. A like the transcript
# does not punctuate goes uncounted, so the count is a floor, as for ums.
_TOKEN_RE = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)*|\.{3}|[,.;:!?…—–-]")
_VERB_BEFORE_LIKE = {
    "i", "you", "we", "they", "would", "i'd", "you'd", "we'd", "they'd", "he'd", "she'd",
    "i'll", "you'll", "we'll", "they'll", "do", "does", "did", "don't", "doesn't", "didn't",
    "to", "really", "might", "may", "should", "could", "will", "wouldn't", "not", "also",
    "definitely", "kinda", "gonna",
}
_FILLER_NEIGHBOURS = {"uh", "uhh", "er", "erm", "ah"}
_SETS_OFF = {",", "…", "...", "—", "–", "-"}


def _is_um(tok):
    return bool(UM_RE.fullmatch(tok))


def count_likes(text):
    toks = [t.lower().replace("’", "'") for t in _TOKEN_RE.findall(text or "")]
    n = 0
    for i, tok in enumerate(toks):
        if tok != "like":
            continue
        prev = toks[i - 1] if i else None
        nxt = toks[i + 1] if i + 1 < len(toks) else None
        if prev in _VERB_BEFORE_LIKE:
            continue
        if (nxt in _SETS_OFF or prev == "like"
                or (nxt and (_is_um(nxt) or nxt in _FILLER_NEIGHBOURS))
                or (prev and (_is_um(prev) or prev in _FILLER_NEIGHBOURS))):
            n += 1
    return n


WORDS = ("ums", "likes")


def count_words(text):
    return {"ums": count_ums(text), "likes": count_likes(text)}


class Segment:
    """One stretch of speech. `only` limits what it may count ("ums" or
    "likes"): with an audio pass the ums come from the audio and the likes
    from the feed's transcript, never both from one."""
    __slots__ = ("speaker", "text", "start", "only")

    def __init__(self, speaker, text, start=None, only=None):
        self.speaker, self.text, self.start, self.only = speaker, text, start, only

    def __repr__(self):
        return f"Segment({self.speaker!r}, {self.text!r}, {self.start!r})"


def _ts_seconds(ts):
    """'01:02:03,456' / '02:03.4' / '3.5' → seconds, or None."""
    if ts is None:
        return None
    if isinstance(ts, (int, float)):
        return float(ts)
    m = re.match(r"^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d+))?\s*$", str(ts))
    if not m:
        try:
            return float(ts)
        except (TypeError, ValueError):
            return None
    h, mi, s, frac = m.groups()
    return int(h or 0) * 3600 + int(mi) * 60 + int(s) + (float("0." + frac) if frac else 0.0)


# "Permanerd: well, um" / "[Permanerd] um" / ">> PERMANERD: um" at a line's start.
# A label is a short name, not a sentence: at most four words, no digits-only.
_LABEL_RE = re.compile(r"^\s*(?:>>\s*)?(?:\[([^\]\n]{1,40})\]|([A-Za-z][\w .'’-]{0,39}?))\s*:\s+(.*)$")
_NOT_LABELS = {"note", "edit", "update", "ps", "p.s", "http", "https", "warning", "music", "intro", "outro"}


def _split_label(line):
    """('Speaker', rest) when the line opens with a speaker label, else (None, line)."""
    m = _LABEL_RE.match(line)
    if not m:
        return None, line
    label = (m.group(1) or m.group(2) or "").strip()
    if not label or len(label.split()) > 4 or label.lower() in _NOT_LABELS:
        return None, line
    return label, m.group(3)


def _labelled_lines(lines, start=None, speaker=None):
    """Segments from lines that may carry speaker labels; an unlabelled line
    belongs to the last speaker named (transcripts label a change of speaker,
    not every line). Returns (segments, last_speaker)."""
    segs = []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        label, rest = _split_label(line)
        if label:
            speaker = label
        segs.append(Segment(speaker, rest, start))
    return segs, speaker


def parse_json_transcript(text):
    """Podcasting 2.0 JSON: {"segments": [{"speaker", "startTime", "body"}]}."""
    data = json.loads(text)
    rows = data.get("segments") if isinstance(data, dict) else data
    segs = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        body = row.get("body") or row.get("text") or ""
        segs.append(Segment((row.get("speaker") or None), str(body), _ts_seconds(row.get("startTime"))))
    return segs


_CUE_TIME_RE = re.compile(r"^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)")
_VOICE_RE = re.compile(r"<v(?:\.[^ >]*)?\s+([^>]+)>")
_TAG_RE = re.compile(r"<[^>]+>")


def parse_cues(text):
    """WebVTT or SRT. A VTT <v Name> voice names the speaker; otherwise a
    'Name:' label at a line's start does, carried to the following cues."""
    segs, speaker = [], None
    for block in re.split(r"\r?\n\s*\r?\n", text.replace("\ufeff", "")):
        lines = block.strip().splitlines()
        start, body = None, []
        for i, line in enumerate(lines):
            m = _CUE_TIME_RE.match(line)
            if m:
                start = _ts_seconds(m.group(1))
                body = lines[i + 1:]
                break
        if start is None:
            continue  # WEBVTT header, NOTE, STYLE, or a stray block
        for line in body:
            v = _VOICE_RE.search(line)
            if v:
                speaker = v.group(1).strip()
                line = _VOICE_RE.sub("", line)
            line = html.unescape(_TAG_RE.sub("", line))
            got, speaker = _labelled_lines([line], start, speaker)
            segs.extend(got)
    return segs


def parse_html_transcript(text):
    """Podcasting 2.0 HTML: <cite>Speaker:</cite> <time>..</time> <p>text</p>."""
    text = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", text)
    text = re.sub(r"(?is)<cite[^>]*>\s*(.*?)\s*</cite>", lambda m: "\n" + _TAG_RE.sub("", m.group(1)).rstrip(":") + ": ", text)
    text = re.sub(r"(?is)<time[^>]*>.*?</time>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", text)
    text = html.unescape(_TAG_RE.sub("", text))
    # A <cite> line followed by its paragraph on the next line: join them.
    text = re.sub(r"(?m)^([^\n:]{1,40}):\s*\n+", r"\1: ", text)
    return _labelled_lines(text.splitlines())[0]


def parse_text_transcript(text):
    return _labelled_lines(text.splitlines())[0]


def parse_transcript(text, kind):
    """kind: 'json' | 'vtt' | 'srt' | 'html' | 'text'."""
    if kind == "json":
        return parse_json_transcript(text)
    if kind in ("vtt", "srt"):
        return parse_cues(text)
    if kind == "html":
        return parse_html_transcript(text)
    return parse_text_transcript(text)


def _norm_name(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


# Labels that name no one: Podhome labels most of a solo episode "Unknown".
_GENERIC_SPEAKER_RE = re.compile(r"^(unknown|unidentified|speaker|spk)?[\s_-]*\d*$", re.IGNORECASE)


def _named(speaker):
    """The speaker's name, or None for no label or a generic one."""
    s = (speaker or "").strip()
    return None if not s or _GENERIC_SPEAKER_RE.fullmatch(s) else s


_WORD_RE = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z]+)*")


def count_spoken_words(text):
    return len(_WORD_RE.findall(text or ""))


def alias_pairs(text):
    """'A=B,C=D' -> [('A', 'B'), ...], spelled as written."""
    return [tuple(x.strip() for x in pair.split("=", 1)) for pair in (text or "").split(",")
            if "=" in pair and all(x.strip() for x in pair.split("=", 1))]


def parse_aliases(text):
    """'A=B,C=D' -> {norm(A): 'B', ...}: credit names to the transcript's."""
    out = {}
    for pair in (text or "").split(","):
        if "=" in pair:
            a, b = (x.strip() for x in pair.split("=", 1))
            if _norm_name(a) and b:
                out[_norm_name(a)] = b
    return out


ROLE_RANK = {"host": 0, "guest host": 1, "co-host": 1, "cohost": 1, "guest": 2}


def cast_for(hosts, credits, aliases=None):
    """{norm name: (display name, role)} of who counts on one episode: the
    always-counted hosts, plus each person the episode credits."""
    aliases = aliases or {}
    cast = {}
    for h in hosts:
        if _norm_name(h):
            cast[_norm_name(h)] = (h, "Host")
    for name, role in credits or ():
        shown = aliases.get(_norm_name(name), name)
        k = _norm_name(shown)
        if not k:
            continue
        if k in cast:  # keep the always-counted host's own spelling
            cast[k] = (cast[k][0], cast[k][1] if k in {_norm_name(h) for h in hosts} else role)
        else:
            cast[k] = (shown, role or "Guest")
    return cast


def tally(segments, hosts, credits=None, aliases=None, payers=None):
    """{'ums', 'likes', 'words', 'speakers', 'by_speaker': {name: {'ums',
    'likes', 'words'}}, 'unnamed': {…}, 'minutes'}.

    words (Josh, 2026-12-20: "show the total words and percentage of words
    that are fillers"): what the hosts and the unnamed lines said, fillers
    included, from the audio when it was heard (the fuller text), else the
    transcript; a guest's words are left out like a guest's fillers.

    speakers: True when the transcript names anyone. A named speaker counts
    only when a host (UM_JAR_HOSTS); a line with no label or a generic one
    ("Unknown", "Speaker 2") always counts, in the `unnamed` bucket, since it
    is most often the host (Podhome's solo episodes are all "Unknown").
    minutes: the start minute of each counted filler's segment, when known.

    credits: [(name, role)] the feed gives this episode. With credits, the
    hosts plus the credited people count (co-hosts and guests too), and a
    named speaker the episode doesn't credit (Oshi on an episode he isn't on)
    is left out. The "Unknown" lines go to the one credited person the
    transcript never names, when there is exactly one; else to `unnamed`.
    roles: {name: role} of everyone counted by name.

    billed: the part of the count the jar bills, the fillers of `payers`
    (default: everyone counted) plus the unnamed lines when everyone the
    episode credits is a payer (so they can only be a payer's)."""
    cast = cast_for(hosts, credits, aliases)
    named = any(_named(s.speaker) for s in segments)
    by_speaker, minutes, roles = {}, [], {}
    fresh = lambda: {"ums": 0, "uhs": 0, "likes": 0, "words": 0}  # noqa: E731
    total, unnamed = fresh(), fresh()
    heard = {_norm_name(_named(s.speaker)) for s in segments if _named(s.speaker)}
    left = [k for k in cast if k not in heard]
    unknown_to = cast[left[0]] if credits and len(left) == 1 else None
    for s in segments:
        who = _named(s.speaker)
        if who is None and unknown_to:
            who = unknown_to[0]
        if who is None:
            bucket = unnamed
        elif _norm_name(who) in cast:
            role = cast[_norm_name(who)][1]
            shown = who  # the transcript's spelling
            bucket = by_speaker.setdefault(shown, fresh())
            roles[shown] = role
        else:
            continue  # not credited on this episode
        if s.only != "likes":  # beside heard audio, the transcript's words would count twice
            n_words = count_spoken_words(s.text)
            bucket["words"] += n_words
            total["words"] += n_words
        got = count_words(s.text)
        if s.only:
            got = {w: (got[w] if w == s.only else 0) for w in WORDS}
        n = sum(got.values())
        if not n:
            continue
        for w in WORDS:
            bucket[w] += got[w]
            total[w] += got[w]
        if got["ums"]:
            uhs = count_uhs(s.text)
            bucket["uhs"] += uhs
            total["uhs"] += uhs
        if s.start is not None:
            minutes.extend([int(s.start // 60)] * n)
    payer_keys = None if payers is None else {_norm_name(p) for p in payers if _norm_name(p)}
    billed = fresh()
    for name, got in by_speaker.items():
        if payer_keys is None or _norm_name(name) in payer_keys:
            for w in billed:
                billed[w] += got[w]
    if payer_keys is None or all(k in payer_keys for k in cast):
        for w in billed:
            billed[w] += unnamed[w]
    return {**total, "speakers": named, "by_speaker": by_speaker, "unnamed": unnamed,
            "minutes": minutes, "roles": roles, "billed": billed}


# ---------------------------------------------------------------------------
# The feed
# ---------------------------------------------------------------------------

_TYPE_RANK = [
    ("json", ("application/json",)),
    ("vtt", ("text/vtt",)),
    ("srt", ("application/srt", "application/x-subrip", "text/srt")),
    ("html", ("text/html",)),
    ("text", ("text/plain",)),
]


def _kind_of(mime, url):
    mime = (mime or "").lower().split(";")[0].strip()
    for kind, mimes in _TYPE_RANK:
        if mime in mimes:
            return kind
    path = urlparse(url or "").path.lower()
    for ext, kind in ((".json", "json"), (".vtt", "vtt"), (".srt", "srt"), (".html", "html"), (".txt", "text")):
        if path.endswith(ext):
            return kind
    return None


def _attr(tag, name):
    m = re.search(r'\b' + name + r'\s*=\s*"([^"]*)"', tag) or re.search(r"\b" + name + r"\s*=\s*'([^']*)'", tag)
    return html.unescape(m.group(1)) if m else None


def _text_of(item_xml, tag):
    m = re.search(r"<" + tag + r"\b[^>]*>([\s\S]*?)</" + tag + r">", item_xml)
    if not m:
        return ""
    v = m.group(1).strip()
    c = re.match(r"^<!\[CDATA\[([\s\S]*)\]\]>$", v)
    return (c.group(1) if c else html.unescape(v)).strip()


_EP_TITLE_RES = (
    re.compile(r"\bep(?:isode)?\.?\s*#?\s*(\d{1,4})\b", re.IGNORECASE),
    re.compile(r"(?<!\d)(\d{1,4})\.\s+\S"),
    re.compile(r"#(\d{1,4})\b"),
)


def episode_number(item_xml, title):
    m = re.search(r"<podcast:episode\b[^>]*>\s*(\d+)(?:\.\d+)?\s*</podcast:episode>", item_xml)
    if m:
        return int(m.group(1))
    for rx in _EP_TITLE_RES:
        m = rx.search(title or "")
        if m:
            return int(m.group(1))
    return None


def parse_feed(rss):
    """[{num, title, guid, date, transcripts: [(kind, url)] best first}]."""
    eps = []
    for item in re.findall(r"<item\b[^>]*>([\s\S]*?)</item>", rss):
        title = _text_of(item, "title")
        num = episode_number(item, title)
        if num is None:
            continue
        found = []
        for tag in re.findall(r"<podcast:transcript\b[^>]*/?>", item):
            url, kind = _attr(tag, "url"), _kind_of(_attr(tag, "type"), _attr(tag, "url"))
            if url and kind:
                found.append((kind, url))
        order = [k for k, _ in _TYPE_RANK]
        found.sort(key=lambda kv: order.index(kv[0]))
        date = None
        pub = _text_of(item, "pubDate")
        if pub:
            try:
                from email.utils import parsedate_to_datetime
                date = parsedate_to_datetime(pub).astimezone(timezone.utc).strftime("%Y-%m-%d")
            except Exception:
                date = None
        enc = re.search(r"<enclosure\b[^>]*>", item)
        credits = [(html.unescape(n.strip()), _attr(a, "role") or "Guest")
                   for a, n in re.findall(r"<podcast:person\b([^>]*)>([^<]*)</podcast:person>", item) if n.strip()]
        eps.append({"num": num, "title": title, "guid": _text_of(item, "guid"),
                    "date": date, "transcripts": found, "audio": _attr(enc.group(0), "url") if enc else None,
                    "credits": credits})
    eps.sort(key=lambda e: e["num"])
    return eps


def label_by_time(audio_segs, labelled_segs):
    """Give each audio segment the speaker the labelled transcript has at
    that moment (the audio pass cannot tell voices apart; Podhome can)."""
    marks = sorted((s.start, s.speaker) for s in labelled_segs if s.start is not None)
    if not marks:
        return audio_segs
    starts = [m[0] for m in marks]
    import bisect
    for a in audio_segs:
        if a.start is None:
            continue
        i = bisect.bisect_right(starts, a.start + 0.5) - 1
        a.speaker = marks[max(i, 0)][1]
    return audio_segs


def load_episode_transcript(ep, fetch):
    """(segments, source) for one episode, or (None, None) when it has none.

    Podhome's transcripts leave every um out (checked on all 24 episodes,
    2026-12-20) but keep filler likes. So when audio_pass.py has heard the
    episode (audio/yata-ep###.vtt), its ums count, each given the speaker
    the transcript has at that moment, and the likes still come from the
    transcript."""
    segs, source = _load_text_transcript(ep, fetch)
    heard = AUDIO_DIR / f"yata-ep{ep['num']:03d}.vtt"
    if not heard.exists():
        return segs, source
    audio = parse_cues(heard.read_text(encoding="utf-8", errors="replace"))
    if segs is None:
        return audio, "audio"
    for s in segs:
        s.only = "likes"
    for a in label_by_time(audio, segs):
        a.only = "ums"
    return segs + audio, f"{source}+audio"


def _load_text_transcript(ep, fetch):
    """A posted repo transcript wins over the feed's, as on the site."""
    local = TRANSCRIPTS_DIR / f"yata-ep{ep['num']:03d}.txt"
    if local.exists():
        return parse_transcript(local.read_text(encoding="utf-8", errors="replace"), "text"), f"transcripts/{local.name}"
    for kind, url in ep["transcripts"]:
        try:
            text = fetch(url, TRANSCRIPT_MAX_BYTES)
        except Exception as e:
            print(f"  [warn] ep{ep['num']:03d}: transcript {url[:80]} failed: {e}")
            continue
        try:
            return parse_transcript(text, kind), kind
        except Exception as e:
            print(f"  [warn] ep{ep['num']:03d}: {kind} transcript did not parse: {e}")
    return None, None


# ---------------------------------------------------------------------------
# Lightning: the jar's address and NWC
# ---------------------------------------------------------------------------

_BOLT11_AMT_RE = re.compile(r"^ln(?:bc|tb|bcrt|tbs)(\d+)([munp]?)1", re.IGNORECASE)


def bolt11_msat(invoice):
    """The amount a BOLT11 invoice asks for, in msat; None for an open amount."""
    m = _BOLT11_AMT_RE.match((invoice or "").strip())
    if not m:
        return None
    n, mult = int(m.group(1)), m.group(2).lower()
    per_btc_msat = 100_000_000_000
    return {"": n * per_btc_msat, "m": n * per_btc_msat // 1000, "u": n * per_btc_msat // 1_000_000,
            "n": n * per_btc_msat // 1_000_000_000, "p": n * per_btc_msat // 1_000_000_000_000}[mult]


def lnaddress_invoice(address, sats, comment, get_json):
    """A BOLT11 for `sats` from a lightning address (LUD-16 → LUD-06), checked
    to ask for exactly that amount."""
    user, _, domain = (address or "").strip().partition("@")
    if not user or not domain or "/" in domain:
        raise ValueError(f"not a lightning address: {address!r}")
    meta = get_json(f"https://{domain}/.well-known/lnurlp/{quote(user)}", domain)
    if meta.get("tag") != "payRequest" or not meta.get("callback"):
        raise ValueError(f"{address} is not a pay request")
    msat = sats * 1000
    if not (int(meta.get("minSendable", 0)) <= msat <= int(meta.get("maxSendable", 0))):
        raise ValueError(f"{sats} sats is outside what {address} accepts")
    cb = meta["callback"]
    sep = "&" if "?" in cb else "?"
    url = f"{cb}{sep}amount={msat}"
    if comment and int(meta.get("commentAllowed") or 0) > 0:
        url += "&comment=" + quote(comment[: int(meta["commentAllowed"])])
    cb_host = (urlparse(cb).hostname or "").lower()
    res = get_json(url, cb_host)
    pr = res.get("pr")
    if not pr:
        raise ValueError(f"{address} returned no invoice: {res.get('reason') or res}")
    if bolt11_msat(pr) != msat:
        raise ValueError(f"{address} returned an invoice for {bolt11_msat(pr)} msat, not {msat}")
    return pr


def parse_nwc(uri):
    """(wallet_pubkey, relays, secret_hex) from a nostr+walletconnect:// URI."""
    if not uri:
        raise ValueError("no NWC connection string")
    u = urlparse(uri.strip())
    if u.scheme not in ("nostr+walletconnect", "nostrwalletconnect"):
        raise ValueError("not a nostr+walletconnect:// string")
    wallet = (u.netloc or u.path.lstrip("/")).lower()
    q = parse_qs(u.query)
    relays, secret = q.get("relay", []), (q.get("secret") or [""])[0].lower()
    if not re.fullmatch(r"[0-9a-f]{64}", wallet) or not re.fullmatch(r"[0-9a-f]{64}", secret) or not relays:
        raise ValueError("NWC string is missing its wallet pubkey, relay or secret")
    return wallet, relays, secret


def nwc_request(uri, method, params, timeout=60):
    """One NIP-47 request over the connection's first relay (NIP-04 content,
    which Alby Hub accepts). Returns the result dict or raises."""
    import websocket
    from pynostr.event import Event
    from pynostr.key import PrivateKey

    wallet, relays, secret = parse_nwc(uri)
    key = PrivateKey(bytes.fromhex(secret))
    content = key.encrypt_message(json.dumps({"method": method, "params": params}), wallet)
    ev = Event(kind=23194, content=content, tags=[["p", wallet]], pubkey=key.public_key.hex())
    ev.sign(key.hex())
    sub = "umjar" + ev.id[:8]
    ws = websocket.create_connection(relays[0], timeout=timeout)
    try:
        ws.send(json.dumps(["REQ", sub, {"kinds": [23195], "authors": [wallet], "#e": [ev.id]}]))
        ws.send(ev.to_message())
        deadline = time.time() + timeout
        while time.time() < deadline:
            ws.settimeout(max(1, deadline - time.time()))
            msg = json.loads(ws.recv())
            if msg[:1] == ["OK"] and len(msg) > 2 and msg[1] == ev.id and msg[2] is False:
                raise RuntimeError(f"relay refused the request: {msg[3] if len(msg) > 3 else ''}")
            if msg[:2] == ["EVENT", sub]:
                reply = msg[2]
                if reply.get("pubkey") != wallet:
                    continue
                body = json.loads(key.decrypt_message(reply["content"], wallet))
                if body.get("error"):
                    err = body["error"]
                    raise RuntimeError(f"wallet error {err.get('code')}: {err.get('message')}")
                return body.get("result") or {}
        raise TimeoutError(f"no {method} reply in {timeout}s")
    finally:
        try:
            ws.close()
        except Exception:
            pass


def jar_balance_sats(config):
    uri = config.get("UM_JAR_NWC")
    if not uri:
        return None
    try:
        res = nwc_request(uri, "get_balance", {})
        return int(res.get("balance", 0)) // 1000  # NIP-47: msat
    except Exception as e:
        print(f"  [warn] jar balance unavailable: {e}")
        return None


# ---------------------------------------------------------------------------
# Chipped in: listeners' sats for the fillers
# ---------------------------------------------------------------------------
# Josh, 2026-12-20: "make it so that others can pay for others ums. also
# search boosts and give a total and credit for others who have paid into the
# jar". Two ways in: a boost to the show whose message names the jar, and a
# payment to the jar's own lightning address (read over its NWC connection
# when that connection may list_transactions; it stays read-only).

JAR_MENTION_RE = re.compile(
    r"#?\b(?:um+|uh+|like[\s'’-]*um+|filler|swear)[\s'’-]*jar\b"  # um jar, like'um jar, umjar, swear jar
    r"|\bum+[\s-]*tax\b"
    r"|\blike\s*(?:&|and|/|\+)\s*um+\b"  # "Destroying their Like & Um count", "the like/um jar"
    r"|\bfor\s+(?:the|my|your|his|her|their|[a-z]+(?:'s|’s|s'))\s+(?:ums|uhs|umms|fillers|likes)\b",
    re.IGNORECASE,
)
# The bot's own payments into the jar (pay_episode's comment): the hosts
# paying their tab, not a listener chipping in.
OWN_PAYMENT_RE = re.compile(r"^YATA ep\d+: .* into the Like'um Jar$")


def mentions_jar(message):
    return bool(JAR_MENTION_RE.search(message or ""))


def covered_names(message, names, aliases=None):
    """Who a chip-in is for: each known speaker the message names, by full
    name or by any word of it ("Eric's ums" -> Eric Veal). [] means the jar
    in general."""
    text = (message or "").lower()
    found = []
    pool = [(n, n) for n in names] + [(a, b) for a, b in (aliases or ()) if b in names]
    for said, shown in pool:
        words = [w for w in re.findall(r"[a-z0-9]+", said.lower()) if len(w) >= 3]
        if any(re.search(rf"(?<![a-z0-9]){re.escape(w)}(?![a-z0-9])", text) for w in words) \
                or (_norm_name(said) and _norm_name(said) in _norm_name(text)):
            if shown not in found:
                found.append(shown)
    return found


# Boosts Josh counts as paid into the jar, or not, whatever their message
# says: one payment hash (or its first 12+ characters) a line, "-" in front
# to leave one out, "#" for a note.
JAR_BOOSTS_FILE = HERE / "jar-boosts.txt"


def load_jar_boost_picks(path=JAR_BOOSTS_FILE):
    """(include, exclude): payment-hash prefixes."""
    inc, exc = [], []
    if Path(path).exists():
        for line in Path(path).read_text().splitlines():
            line = line.split("#", 1)[0].strip().lower()
            if not line:
                continue
            (exc if line.startswith("-") else inc).append(line.lstrip("-").strip())
    return [h for h in inc if len(h) >= 12], [h for h in exc if len(h) >= 12]


def boost_chip_ins(rows, picks=((), ())):
    """[{name, npub, sats, date, message, via}] from sats.json rows: boosts
    whose message names the jar, plus the ones picked by hand, less the ones
    left out by hand (jar-boosts.txt)."""
    inc, exc = picks
    out = []
    for r in rows or ():
        if not isinstance(r, dict) or (r.get("kind") or "boost") != "boost":
            continue
        msg = str(r.get("message") or "").replace("\\n", " ")
        h = str(r.get("payment_hash") or "").lower()
        if h and any(h.startswith(x) for x in exc):
            continue
        if not (mentions_jar(msg) or (h and any(h.startswith(x) for x in inc))):
            continue
        try:
            sats = int(float(r.get("total_sats") or 0))
        except (TypeError, ValueError):
            continue
        if sats <= 0:
            continue
        out.append({"name": (str(r.get("sender_name") or "").strip() or None),
                    "npub": (str(r.get("sender_npub") or "").strip() or None),
                    "sats": sats, "date": str(r.get("settled_at") or "")[:10] or None,
                    "message": msg[:280], "via": "boost", "id": r.get("payment_hash") or None})
    return out


def jar_tip_chip_ins(txs, own_hashes=()):
    """[{name, sats, date, via}] from the jar wallet's incoming payments,
    leaving out the bot's own payments. A tip's comment is read for whom it
    covers but not shown: the payer wrote it to the wallet, not the page."""
    out = []
    own = set(own_hashes)
    for t in txs or ():
        if not isinstance(t, dict) or t.get("type", "incoming") != "incoming":
            continue
        desc = str(t.get("description") or "")
        if t.get("payment_hash") in own or OWN_PAYMENT_RE.match(desc):
            continue
        meta = t.get("metadata") if isinstance(t.get("metadata"), dict) else {}
        comment = str(meta.get("comment") or desc)
        payer = meta.get("payer_data") if isinstance(meta.get("payer_data"), dict) else {}
        sats = int(t.get("amount") or 0) // 1000
        if sats <= 0:
            continue
        when = t.get("settled_at") or t.get("created_at")
        date = datetime.fromtimestamp(int(when), timezone.utc).strftime("%Y-%m-%d") if isinstance(when, (int, float)) else None
        out.append({"name": (str(payer.get("name") or "").strip()[:60] or None), "npub": None,
                    "sats": sats, "date": date, "message": comment[:280], "via": "tip",
                    "id": t.get("payment_hash") or None, "private": True})
    return out


# Josh, 2026-12-21: a 20,740-sat payment to the jar "was permanerd paying".
# A payer paying their own tab is not a listener chipping in: list it here.
HOST_PAYMENTS_FILE = HERE / "jar-payments.txt"


def load_host_payment_picks(path=HOST_PAYMENTS_FILE):
    """[(match, name)]: match is a payment-hash prefix (12+ characters) or
    'SATS@YYYY-MM-DD' (that amount on that day)."""
    out = []
    if Path(path).exists():
        for line in Path(path).read_text().splitlines():
            line = line.split("#", 1)[0].strip()
            if "=" not in line:
                continue
            match, name = (x.strip() for x in line.split("=", 1))
            match = match.lower()
            if name and (re.fullmatch(r"\d+@\d{4}-\d{2}-\d{2}", match) or re.fullmatch(r"[0-9a-f]{12,64}", match)):
                out.append((match, name))
    return out


def split_host_payments(items, picks):
    """(chip_ins, {name: sats}): the jar payments listed in jar-payments.txt
    are the payers paying their tab; the rest stay listeners' chip-ins."""
    keep, paid = [], {}
    for it in items:
        h = str(it.get("id") or "").lower()
        day = f"{it.get('sats')}@{it.get('date')}"
        who = next((n for m, n in picks if (h and h.startswith(m)) or m == day), None)
        if who:
            paid[who] = paid.get(who, 0) + it["sats"]
        else:
            keep.append(it)
    return keep, paid


def summarize_chip_ins(items, names, aliases=None, recent=20):
    """The page's `chipped_in`: total, each person's sats, who they covered."""
    people, for_whom, seen = {}, {}, set()
    for it in items:
        if it.get("id"):
            if it["id"] in seen:
                continue
            seen.add(it["id"])
        it["for"] = covered_names(it.get("message"), names, aliases)
        who = it.get("npub") or (it.get("name") or "").lower() or "anonymous"
        p = people.setdefault(who, {"name": it.get("name"), "npub": it.get("npub"), "sats": 0, "count": 0, "for": []})
        p["name"] = p["name"] or it.get("name")
        p["sats"] += it["sats"]
        p["count"] += 1
        for n in it["for"]:
            if n not in p["for"]:
                p["for"].append(n)
            for_whom[n] = for_whom.get(n, 0) + it["sats"] // len(it["for"])
    items = sorted(items, key=lambda i: i.get("date") or "", reverse=True)
    return {
        "total_sats": sum(p["sats"] for p in people.values()),
        "count": sum(p["count"] for p in people.values()),
        "people": sorted(people.values(), key=lambda p: -p["sats"]),
        "for": for_whom,  # speaker -> sats listeners put toward their fillers
        "recent": [{k: v for k, v in i.items() if k not in ("id", "private") and not (k == "message" and i.get("private"))}
                   for i in items[:recent]],
    }


def name_npubs(items):
    """Fill in a display name for chip-ins that carry only an npub, from
    their Nostr profile (Primal's cache, signature-checked). Best effort."""
    want = {it["npub"] for it in items if it.get("npub") and not it.get("name")}
    if not want:
        return
    try:
        from nostr_utils import npub_to_hex
        from collector_common import fetch_primal_user_infos
        hexes = {}
        for n in want:
            try:
                hexes[npub_to_hex(n)] = n
            except Exception:
                pass
        names = {}
        for hx, ev in fetch_primal_user_infos(list(hexes)).items():
            try:
                prof = json.loads(ev.get("content") or "{}")
            except ValueError:
                continue
            name = str(prof.get("display_name") or prof.get("name") or "").strip()[:60]
            if name:
                names[hexes[hx]] = name
        for it in items:
            if it.get("npub") in names and not it.get("name"):
                it["name"] = names[it["npub"]]
    except Exception as e:
        print(f"  [warn] booster names unavailable: {e}")


def load_boost_rows(config, fetch):
    """sats.json's rows, or None when they can't be read."""
    path = config.get("UM_JAR_BOOSTS_FILE")
    try:
        if path:
            data = json.loads(Path(path).read_text())
        else:
            data = json.loads(fetch(config.get("UM_JAR_BOOSTS_URL") or DEFAULT_BOOSTS_URL, BOOSTS_MAX_BYTES))
        return data.get("rows") if isinstance(data, dict) else None
    except Exception as e:
        print(f"  [warn] boosts unavailable: {e}")
        return None


def jar_incoming(config):
    """The jar wallet's incoming payments, or None (no connection, or it may
    not list_transactions)."""
    uri = config.get("UM_JAR_NWC")
    if not uri:
        return None
    try:
        res = nwc_request(uri, "list_transactions", {"type": "incoming", "limit": 500})
        return res.get("transactions") or []
    except Exception as e:
        print(f"  [info] jar tips not listed ({e}); give UM_JAR_NWC list_transactions to credit them")
        return None


# Other podcasts, heard and counted the same way by compare.py (Josh,
# 2026-12-21: "is there a way to check against a list of podcasts to compare?").
COMPARE_FILE = HERE / "compare.json"


def load_compare(path=COMPARE_FILE):
    """compare.json trimmed for the page: [{name, ums, uhs, likes, words,
    episodes, ums_per_100, fillers_per_100}], or None when there is none."""
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    shows = []
    for s in data.get("shows") or ():
        if not isinstance(s, dict) or not s.get("name") or not s.get("words"):
            continue
        shows.append({"name": str(s["name"])[:80],
                      **{k: int(s.get(k) or 0) for k in ("ums", "uhs", "likes", "words")},
                      "episodes": len(s.get("episodes") or ()),
                      "ums_per_100": round(int(s.get("ums") or 0) / int(s["words"]) * 100, 2),
                      "fillers_per_100": round((int(s.get("ums") or 0) + int(s.get("likes") or 0)) / int(s["words"]) * 100, 2)})
    if not shows:
        return None
    return {"generated_at": data.get("generated_at"), "model": data.get("model"), "shows": shows}


# ---------------------------------------------------------------------------
# State, output, payments
# ---------------------------------------------------------------------------

def load_config(path):
    config = {}
    if Path(path).exists():
        for line in Path(path).read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                config[k.strip()] = v.strip()
    for k, v in os.environ.items():  # an env var wins, for a one-off run
        if k.startswith("UM_JAR_"):
            config[k] = v
    return config


def load_state():
    if STATE_FILE.exists():
        return json.loads(STATE_FILE.read_text())
    return {"payments": {}}


def save_state(state):
    tmp = STATE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
    tmp.replace(STATE_FILE)


def _int(config, key, default):
    try:
        return int(config.get(key) or default)
    except ValueError:
        raise SystemExit(f"{key} must be a whole number")


def rates(config):
    """(sats per um, sats per filler like); a like costs what an um does
    unless UM_JAR_SATS_PER_LIKE says otherwise."""
    um = _int(config, "UM_JAR_SATS_PER_UM", DEFAULT_SATS_PER_UM)
    return um, _int(config, "UM_JAR_SATS_PER_LIKE", um)


def cost(c, config):
    """What the jar bills for a count: its `billed` part when it has one."""
    um, like = rates(config)
    b = c.get("billed", c)
    return b["ums"] * um + b["likes"] * like


def build_output(episodes, counts, state, config, balance, now=None, payers=None, chipped=None,
                 host_paid=None):
    um_rate, like_rate = rates(config)
    pays = state.get("payments", {})
    keys = WORDS + ("uhs", "words")
    rows, hosts, roles, unnamed = [], {}, {}, {w: 0 for w in keys}
    for ep in episodes:
        c = counts.get(ep["num"])
        if not c:
            continue
        key = f"{ep['num']:03d}"
        paid = pays.get(key) or {}
        rows.append({
            "episode": key,
            "title": ep["title"],
            "date": ep["date"],
            "ums": c["ums"],
            "likes": c["likes"],
            "uhs": c.get("uhs", 0),  # part of ums: the page shows them apart
            # The payers' part, what owed_sats bills (the rest is on the house).
            "billed": {w: c.get("billed", c).get(w, 0) for w in ("ums", "uhs", "likes")},
            "words": c.get("words", 0),
            "speakers": c["speakers"],
            "by_speaker": c["by_speaker"],
            "roles": c.get("roles", {}),  # name → Host / Guest Host / Guest  # host name → {ums, likes, words}; empty when no one is named
            "per_minute": _per_minute(c["minutes"]),
            "owed_sats": cost(c, config),
            "paid_sats": paid.get("sats", 0) if paid.get("status") == "paid" else 0,
            "paid_at": paid.get("paid_at") if paid.get("status") == "paid" else None,
            "source": c["source"],
        })
        for name, got in c["by_speaker"].items():
            role = c.get("roles", {}).get(name, "Host")
            if ROLE_RANK.get(role.lower(), 3) < ROLE_RANK.get(roles.get(name, "~").lower(), 3):
                roles[name] = role
            mine = hosts.setdefault(name, {w: 0 for w in keys})
            for w in keys:
                mine[w] += got.get(w, 0)
        for w in keys:
            unnamed[w] += c.get("unnamed", {}).get(w, 0)
    host_paid = {_norm_name(k): v for k, v in (host_paid or {}).items()}
    paid_total = (sum(p.get("sats", 0) for p in pays.values() if p.get("status") == "paid")
                  + sum(host_paid.values()))
    payer_keys = {_norm_name(p) for p in (payers or [])}
    billed = {w: sum(r["billed"][w] for r in rows) for w in ("ums", "uhs", "likes")}
    return {
        "generated_at": (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sats_per_um": um_rate,
        "sats_per_like": like_rate,
        "lightning_address": config.get("UM_JAR_LN_ADDRESS") or None,
        "balance_sats": balance,
        "totals": {
            "ums": sum(r["ums"] for r in rows),
            "likes": sum(r["likes"] for r in rows),
            "uhs": sum(r["uhs"] for r in rows),
            "words": sum(r["words"] for r in rows),
            "episodes": len(rows),
            "owed_sats": sum(r["owed_sats"] for r in rows),
            "paid_sats": paid_total,
            "billed": {**billed, "sats": billed["ums"] * um_rate + billed["likes"] * like_rate},
        },
        "payers": list(payers or []),
        # Sats listeners put in for the fillers: boosts that name the jar and
        # tips to its address (see find_chipped_in). None when unknown.
        "chipped_in": chipped,
        # The jar's total by speaker (Josh: "the total broken down by speaker"):
        # each host's ums and likes and what they cost at the current rates.
        # Fillers from a transcript that names no one are one bucket, name None.
        "hosts": [{"name": k, "role": roles.get(k, "Host"), "pays": _norm_name(k) in payer_keys, **v,
                  "paid_in": host_paid.get(_norm_name(k), 0), "sats": v["ums"] * um_rate + v["likes"] * like_rate}
                  for k, v in sorted(hosts.items(), key=lambda kv: -(kv[1]["ums"] + kv[1]["likes"]))]
                 + ([{"name": None, **unnamed, "sats": unnamed["ums"] * um_rate + unnamed["likes"] * like_rate}]
                    if unnamed["ums"] + unnamed["likes"] else []),
        "episodes": sorted(rows, key=lambda r: r["episode"], reverse=True),
    }


def _per_minute(minutes):
    """The busiest minute: {'minute', 'ums'} or None."""
    if not minutes:
        return None
    best = max(set(minutes), key=lambda m: (minutes.count(m), -m))
    return {"minute": best, "fillers": minutes.count(best)}


def plan_payments(episodes, counts, state, config):
    """[(key, counts, sats)] the jar is owed and not yet paid, oldest first."""
    start = config.get("UM_JAR_PAY_FROM_EPISODE")
    cap = _int(config, "UM_JAR_MAX_SATS_PER_EPISODE", DEFAULT_MAX_SATS_PER_EPISODE)
    if not start:
        return None
    start = int(start)
    out = []
    for ep in episodes:
        c = counts.get(ep["num"])
        b = (c or {}).get("billed", c)
        if ep["num"] < start or not c or not (b["ums"] or b["likes"]):
            continue
        key = f"{ep['num']:03d}"
        if key in state.get("payments", {}):
            continue
        sats = cost(c, config)
        got = {"ums": b["ums"], "likes": b["likes"]}
        if sats > cap:
            print(f"  [hold] ep{key}: {describe(got)} = {sats} sats is over UM_JAR_MAX_SATS_PER_EPISODE ({cap}); not paid")
            continue
        out.append((key, got, sats))
    return out


def describe(got):
    """'3 ums, 1 like'."""
    parts = []
    for w, one in (("ums", "um"), ("likes", "like")):
        n = got.get(w, 0)
        if n:
            parts.append(f"{n} {one}{'' if n == 1 else 's'}")
    return ", ".join(parts) or "nothing"


def pay_episode(key, got, sats, config, state, get_json, nwc=nwc_request):
    """Pay one episode's ums into the jar. The state is saved as `pending`
    with the invoice before the wallet is asked, so a crash never pays twice."""
    address = config.get("UM_JAR_LN_ADDRESS")
    payer = config.get("UM_JAR_PAYER_NWC")
    if not address or not payer:
        raise SystemExit("--pay needs UM_JAR_LN_ADDRESS and UM_JAR_PAYER_NWC")
    comment = f"YATA ep{key}: {describe(got)} into the Like'um Jar"
    invoice = lnaddress_invoice(address, sats, comment, get_json)
    state.setdefault("payments", {})[key] = {
        "status": "pending", "sats": sats, **got, "invoice": invoice,
        "started_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    save_state(state)
    try:
        res = nwc(payer, "pay_invoice", {"invoice": invoice})
    except Exception as e:
        # Unknown outcome: leave it pending for a person to check.
        print(f"  [PENDING] ep{key}: {sats} sats, the wallet did not confirm ({e}). "
              f"Check the payer wallet, then: um_jar.py --clear-pending {key} (unpaid) "
              f"or --mark-paid {key} (paid).")
        return False
    preimage = res.get("preimage") or ""
    rec = state["payments"][key]
    rec.update(status="paid", paid_at=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               payment_hash=hashlib.sha256(bytes.fromhex(preimage)).hexdigest() if re.fullmatch(r"[0-9a-f]{64}", preimage) else None)
    rec.pop("invoice", None)
    save_state(state)
    print(f"  [paid] ep{key}: {describe(got)} → {sats} sats into {address}")
    return True


def _safe_text(url, max_bytes, hosts=None):
    from safe_fetch import safe_get
    r = safe_get(url, hosts=hosts, timeout=20, max_bytes=max_bytes)
    r.raise_for_status()
    return r.text


def _safe_json(url, host):
    from safe_fetch import safe_get
    r = safe_get(url, hosts=(host,), timeout=20, max_bytes=256 * 1024)
    r.raise_for_status()
    return r.json()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="print only: write, push and pay nothing")
    ap.add_argument("--pay", action="store_true", help="pay the unpaid episodes into the jar (REAL SATS)")
    ap.add_argument("--limit", type=int, default=MAX_PAYMENTS_PER_RUN, help="most payments this run")
    ap.add_argument("--episode", type=int, help="show one episode's ums in context and stop")
    ap.add_argument("--no-push", action="store_true", help="write the JSON but do not push it to the VPS")
    ap.add_argument("--out", help="also copy the JSON here (on the VPS: the Caddy-served dir, with --no-push)")
    ap.add_argument("--list-tips", action="store_true", help="list the jar's incoming payments (with hashes) and stop")
    ap.add_argument("--clear-pending", metavar="EP", help="forget a pending payment that did NOT go through")
    ap.add_argument("--mark-paid", metavar="EP", help="record a pending payment that DID go through")
    args = ap.parse_args(argv)

    # One run at a time: the nightly run and jar_listen.py's refreshes both
    # write the JSON (and a --pay run, state.json). Held until exit.
    import fcntl
    lock = open(LOCK_FILE, "w")
    fcntl.flock(lock, fcntl.LOCK_EX)

    config = load_config(CREDENTIALS_FILE)
    state = load_state()

    for flag, status in ((args.clear_pending, None), (args.mark_paid, "paid")):
        if flag:
            key = f"{int(flag):03d}"
            rec = state.get("payments", {}).get(key)
            if not rec or rec.get("status") != "pending":
                raise SystemExit(f"ep{key} has no pending payment")
            if status:
                rec.update(status="paid", paid_at=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
                rec.pop("invoice", None)
            else:
                del state["payments"][key]
            save_state(state)
            print(f"ep{key}: {'marked paid' if status else 'pending cleared'}")
            return 0

    if args.list_tips:
        txs = jar_incoming(config)
        if txs is None:
            raise SystemExit("could not list the jar's payments (UM_JAR_NWC with transaction history?)")
        for t in jar_tip_chip_ins(txs):
            print(f"  {t['date']}  {t['sats']:>8,} sats  {(t['id'] or '')[:16]}  {t['name'] or '-'}: {t['message'][:70]}")
        return 0

    from feeds import LB
    hosts = [h.strip() for h in (config.get("UM_JAR_HOSTS") or DEFAULT_HOSTS).split(",") if h.strip()]
    aliases = parse_aliases(config.get("UM_JAR_ALIASES") or DEFAULT_ALIASES)
    payers = [p.strip() for p in (config.get("UM_JAR_PAYERS") or DEFAULT_PAYERS).split(",") if p.strip()]
    print(f"Like'um Jar: reading {LB.feed_url}")
    rss = _safe_text(LB.feed_url, FEED_MAX_BYTES)
    episodes = parse_feed(rss)
    if args.episode is not None:
        episodes = [e for e in episodes if e["num"] == args.episode]

    counts = {}
    for ep in episodes:
        segs, source = load_episode_transcript(ep, lambda u, n: _safe_text(u, n))
        if segs is None:
            continue
        c = tally(segs, hosts, ep.get("credits") or None, aliases, payers)
        c["source"] = source
        counts[ep["num"]] = c
        who = [f"{k} {describe(v)}" for k, v in c["by_speaker"].items()]
        if c["unnamed"]["ums"] + c["unnamed"]["likes"]:
            who.append(f"not named {describe(c['unnamed'])}")
        who = "; ".join(who) or "none from the hosts"
        print(f"  ep{ep['num']:03d}: {c['ums']:4d} ums {c['likes']:4d} likes ({who}) [{source}]")
        if args.episode is not None:
            for s in segs:
                got = count_words(s.text)
                if (got[s.only] if s.only else sum(got.values())):
                    at = f"{int(s.start // 60):02d}:{int(s.start % 60):02d}" if s.start is not None else "--:--"
                    print(f"     {at} {s.speaker or '?'}: {s.text[:120]}")
    if args.episode is not None:
        return 0
    if not counts:
        print("  no episode has a transcript yet")

    plan = plan_payments(episodes, counts, state, config)
    if args.pay or args.dry_run:
        if plan is None:
            print("\n  payments: UM_JAR_PAY_FROM_EPISODE is not set, so nothing is billed."
                  " Set it to the first episode the jar should charge.")
        elif not plan:
            print("\n  payments: nothing owed")
        else:
            print(f"\n  payments {'to make' if args.pay and not args.dry_run else 'a --pay run would make'}:")
            for key, got, sats in plan[: args.limit]:
                print(f"    ep{key}: {describe(got)} = {sats} sats")
            if len(plan) > args.limit:
                print(f"    … {len(plan) - args.limit} more on later runs")
    pending = [k for k, p in state.get("payments", {}).items() if p.get("status") == "pending"]
    if pending:
        print(f"\n  [PENDING] unconfirmed payment(s) for ep {', '.join(pending)}: check the payer wallet first.")

    if args.pay and not args.dry_run and plan:
        if pending:
            print("  not paying while a payment is pending")
        else:
            for key, got, sats in plan[: args.limit]:
                if not pay_episode(key, got, sats, config, state, _safe_json):
                    break

    balance = jar_balance_sats(config)
    rows = load_boost_rows(config, lambda u, n: _safe_text(u, n))
    txs = jar_incoming(config)
    chipped, host_paid = None, {}
    if rows is not None or txs is not None:
        names = list(dict.fromkeys(payers + [n for c in counts.values() for n in c["by_speaker"]]))
        own = [p.get("payment_hash") for p in state.get("payments", {}).values() if p.get("payment_hash")]
        found = boost_chip_ins(rows, load_jar_boost_picks()) + jar_tip_chip_ins(txs, own)
        found, host_paid = split_host_payments(found, load_host_payment_picks())
        for who, sats in host_paid.items():
            print(f"  {who} paid in {sats} sats (jar-payments.txt)")
        name_npubs(found)
        chipped = summarize_chip_ins(found, names,
                                     alias_pairs(config.get("UM_JAR_ALIASES") or DEFAULT_ALIASES))
        print(f"  chipped in: {chipped['total_sats']} sats from {len(chipped['people'])} people "
              f"({chipped['count']} payments)")
    out = build_output(episodes, counts, state, config, balance, payers=payers, chipped=chipped,
                       host_paid=host_paid)
    out["compare"] = load_compare()
    print(f"\n  jar: {out['totals']['ums']} ums, {out['totals']['likes']} likes, {out['totals']['paid_sats']} sats paid in, "
          f"balance {'unknown' if balance is None else f'{balance} sats'}")
    if args.dry_run:
        print("  [dry-run] data/um-jar.json not written")
        return 0
    if args.episode is None:
        OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
        OUT_JSON.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
        print(f"  wrote {OUT_JSON.relative_to(REPO_ROOT)}")
        if args.out:
            dest = Path(args.out)
            dest = dest / REMOTE_NAME if dest.is_dir() else dest
            tmp = dest.with_name(dest.name + ".tmp")
            tmp.write_text(OUT_JSON.read_text())
            tmp.replace(dest)
            print(f"  copied to {dest}")
        if not args.no_push:
            from collector_common import push_file_to_vps
            push_file_to_vps(config, OUT_JSON, REMOTE_NAME, VPS_KEY_FILE)
    return 0


if __name__ == "__main__":
    sys.exit(main())

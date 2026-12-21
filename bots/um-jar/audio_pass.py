#!/usr/bin/env python3
"""The Like'um Jar's ears: transcribe each episode's MP3 with the fillers kept.

Podhome's transcripts leave every "um" out (all 24 episodes checked on
2026-12-20: not one um in 24 hours of talk), so the jar cannot hear ums in
them. This runs Whisper (faster-whisper) on the episode's audio, prompted to
write fillers down verbatim, and saves what it heard as
`audio/yata-ep###.vtt` next to this file (gitignored). um_jar.py then takes
the ums from it, each given the speaker Podhome's transcript has at that
moment, and keeps taking the likes from Podhome's transcript.

It sends nothing anywhere: the MP3 is downloaded from the show's own feed and
transcribed on this machine. A GPU makes it quick (an hour of audio in a few
minutes on an RTX laptop). Every episode is heard with large-v3-turbo (Josh,
2026-12-20: "run all the episodes through this model for consistency"): on
ep 21 and 24 it kept as many fillers as large-v3 (153 vs 146, 24 vs 21 ums),
where medium.en dropped nearly all (8, 0), and it fits the VPS.

Setup, once:   pip install faster-whisper requests
               (first run downloads the model from Hugging Face; for an NVIDIA
               GPU also: pip install nvidia-cublas-cu12 nvidia-cudnn-cu12, and
               run through ./run-audio-pass.sh, which finds those libraries)
Usage:
  python3 audio_pass.py                    # every episode not heard yet, newest first
  python3 audio_pass.py --episode 24       # one episode (again, if already heard)
  python3 audio_pass.py --limit 1          # just the newest one not heard yet
  python3 audio_pass.py --device cpu --compute-type int8   # the VPS
Then run um_jar.py as usual.
"""

import argparse
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))

import um_jar  # noqa: E402

AUDIO_MAX_BYTES = 600 * 1024 * 1024

# Whisper writes what its prompt looks like. A prompt full of fillers makes it
# keep them instead of tidying them away (the known trick for verbatim output).
FILLER_PROMPT = (
    "Umm, let me think like, hmm... Okay, here's what I'm, like, thinking. "
    "Uh, so, um, I mean, you know, it's like, um, yeah."
)


def _vtt_time(t):
    h, rem = divmod(max(t, 0.0), 3600)
    m, s = divmod(rem, 60)
    return f"{int(h):02d}:{int(m):02d}:{s:06.3f}"


def to_vtt(segments):
    """WebVTT from (start, end, text) triples."""
    out = ["WEBVTT", "", "NOTE", "Heard by bots/um-jar/audio_pass.py (Whisper, fillers kept)", ""]
    for i, (start, end, text) in enumerate(segments, 1):
        text = " ".join((text or "").split())
        if not text:
            continue
        out += [str(i), f"{_vtt_time(start)} --> {_vtt_time(end)}", text, ""]
    return "\n".join(out)


def download(url, dest):
    import requests
    got = 0
    with requests.get(url, stream=True, timeout=60, allow_redirects=True,
                      headers={"User-Agent": "YATA-Bots/1.0 (+https://youarethealgo.com)"}) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1024 * 1024):
                got += len(chunk)
                if got > AUDIO_MAX_BYTES:
                    raise ValueError("episode audio is larger than expected")
                f.write(chunk)
    return got


def load_model(name, device, compute_type):
    from faster_whisper import WhisperModel
    if device == "auto":
        try:
            import ctranslate2
            device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
        except Exception:
            device = "cpu"
    if compute_type == "auto":
        compute_type = "float16" if device == "cuda" else "int8"
    print(f"  model {name} on {device} ({compute_type})")
    return WhisperModel(name, device=device, compute_type=compute_type)


def decode(path, sr=16000):
    """The MP3 as 16 kHz mono float32, which is what Whisper takes. Done here
    and not by faster-whisper: its own decoder passes PyAV an argument that
    PyAV 15+ refuses (`metadata_errors`), the error Josh hit on 2026-12-20."""
    import av
    import numpy as np
    resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=sr)
    chunks = []
    with av.open(str(path), mode="r") as c:
        for frame in c.decode(audio=0):
            frame.pts = None
            for f in resampler.resample(frame):
                chunks.append(f.to_ndarray())
        for f in resampler.resample(None):
            chunks.append(f.to_ndarray())
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0


def hear(model, audio_path, decoder=decode):
    segments, _info = model.transcribe(
        decoder(audio_path),
        language="en",
        initial_prompt=FILLER_PROMPT,
        # Each window is prompted afresh: conditioning on the previous text
        # lets the output drift back to tidy prose and drop the fillers.
        condition_on_previous_text=False,
        vad_filter=True,
    )
    return [(s.start, s.end, s.text) for s in segments]


def main(argv=None):
    ap = argparse.ArgumentParser(description="Transcribe YATA episodes with the fillers kept.")
    ap.add_argument("--episode", type=int, help="this episode only, even if heard before")
    ap.add_argument("--limit", type=int, default=0, help="at most this many episodes this run")
    ap.add_argument("--model", default="large-v3-turbo",
                    help="faster-whisper model; keep every episode on the same one (medium.en drops ums)")
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--compute-type", default="auto")
    args = ap.parse_args(argv)

    import requests
    from feeds import LB
    print(f"Like'um Jar audio pass: reading {LB.feed_url}")
    episodes = um_jar.parse_feed(requests.get(LB.feed_url, timeout=30).text)
    um_jar.AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    if args.episode is not None:
        todo = [e for e in episodes if e["num"] == args.episode]
    else:
        todo = [e for e in reversed(episodes)
                if not (um_jar.AUDIO_DIR / f"yata-ep{e['num']:03d}.vtt").exists()]
    todo = [e for e in todo if e.get("audio")]
    if args.limit:
        todo = todo[: args.limit]
    if not todo:
        print("  nothing to hear")
        return 0

    model = load_model(args.model, args.device, args.compute_type)
    for ep in todo:
        key = f"{ep['num']:03d}"
        with tempfile.TemporaryDirectory() as tmp:
            mp3 = Path(tmp) / f"yata-ep{key}.mp3"
            print(f"  ep{key}: downloading…", flush=True)
            size = download(ep["audio"], mp3)
            print(f"  ep{key}: {size / 1e6:.0f} MB, listening…", flush=True)
            segs = hear(model, mp3)
        vtt = to_vtt(segs)
        out = um_jar.AUDIO_DIR / f"yata-ep{key}.vtt"
        tmp_out = out.with_suffix(".vtt.tmp")
        tmp_out.write_text(vtt, encoding="utf-8")
        tmp_out.replace(out)
        heard = um_jar.parse_cues(vtt)
        ums = sum(um_jar.count_ums(s.text) for s in heard)
        likes = sum(um_jar.count_likes(s.text) for s in heard)
        print(f"  ep{key}: heard {ums} ums and {likes} filler likes → {out.relative_to(HERE)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

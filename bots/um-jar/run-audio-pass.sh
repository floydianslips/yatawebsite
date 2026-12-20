#!/usr/bin/env bash
# Runs audio_pass.py with the venv's NVIDIA libraries on the library path
# (pip's nvidia-cublas-cu12 / nvidia-cudnn-cu12 are not on it by default).
# Usage, from anywhere:  bots/um-jar/run-audio-pass.sh [audio_pass.py options]
# The venv is .venv-whisper at the repo root, else $UM_JAR_PYTHON.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
py="${UM_JAR_PYTHON:-$here/../../.venv-whisper/bin/python}"
libs="$("$py" -c 'import importlib
out = []
for m in ("nvidia.cublas.lib", "nvidia.cudnn.lib"):
    try:
        out += list(importlib.import_module(m).__path__)
    except ImportError:
        pass
print(":".join(out))')"
if [ -n "$libs" ]; then
  export LD_LIBRARY_PATH="$libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
cd "$here"
exec "$py" audio_pass.py "$@"

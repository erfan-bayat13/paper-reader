#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ ! -x "$ROOT/.venv/bin/python" ]]; then
  if python3 -m venv "$ROOT/.venv" 2>/dev/null; then
    :
  elif command -v virtualenv >/dev/null 2>&1; then
    virtualenv -p python3 "$ROOT/.venv"
  elif [[ -x "$HOME/.local/bin/virtualenv" ]]; then
    "$HOME/.local/bin/virtualenv" -p python3 "$ROOT/.venv"
  else
    echo "Need python3-venv or virtualenv to create $ROOT/.venv" >&2
    exit 1
  fi
fi

"$ROOT/.venv/bin/pip" install -r "$ROOT/tts/requirements.txt"

mkdir -p "$ROOT/models"
MODEL="$ROOT/models/kokoro-v1.0.int8.onnx"
VOICES="$ROOT/models/voices-v1.0.bin"
BASE="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"
if [[ ! -f "$MODEL" ]]; then
  curl -L --fail --retry 4 --retry-delay 4 -o "$MODEL" "$BASE/kokoro-v1.0.int8.onnx"
fi
if [[ ! -f "$VOICES" ]]; then
  curl -L --fail --retry 4 --retry-delay 4 -o "$VOICES" "$BASE/voices-v1.0.bin"
fi

echo "Kokoro TTS ready in $ROOT"

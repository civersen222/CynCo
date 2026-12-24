#!/bin/bash
# Convert a Unsloth LoRA adapter to GGUF and promote it for use in CynCo.
#
# Usage:
#   ./convert_and_promote.sh --adapter ~/.cynco/adapters/sft-v1 \
#                            --base /models/qwen3.6-27b \
#                            --name cynco-personalized-v1 \
#                            --tag cynco-personalized:v1
#
# --name is the file stem the engine's resolveAdapter() looks for; --tag is the
# Ollama model tag. They are separate because a colon is correct in one and
# illegal in the other.
#
# Requires: llama.cpp's convert_lora_to_gguf.py, unless --gguf hands it a file that is converted already
# (runTraining.ts --stage convert makes and checks one, and --stage promote always passes it: it installs only a
# checked conversion). The conversion below is reached only when this script is run by hand without --gguf, and it
# checks nothing about the file it makes.
#
#   --gguf <file>          install this converted file as it is; nothing is converted here
#   --adapters-dir <dir>   where the engine looks for adapters (the training command passes its own; without it,
#                          adapters under $CYNCO_HOME, else ~/.cynco)
#   --no-ollama            do not create an Ollama model

set -euo pipefail

ADAPTER=""
BASE=""
NAME=""
TAG=""
OUTTYPE="q8_0"
GGUF_IN=""
ADAPTERS_DIR_ARG=""
NO_OLLAMA=""

while [[ $# -gt 0 ]]; do
  case $1 in
    --adapter) ADAPTER="$2"; shift 2 ;;
    --base) BASE="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --outtype) OUTTYPE="$2"; shift 2 ;;
    --gguf) GGUF_IN="$2"; shift 2 ;;
    --adapters-dir) ADAPTERS_DIR_ARG="$2"; shift 2 ;;
    --no-ollama) NO_OLLAMA=1; shift ;;
    *) echo "Unknown arg: $1"; exit 1 ;;
  esac
done

if [ -z "$ADAPTER" ] || [ -z "$BASE" ] || [ -z "$NAME" ] || [ -z "$TAG" ]; then
  echo "Usage: convert_and_promote.sh --adapter <path> --base <path> --name <file-stem> --tag <ollama-tag>"
  exit 1
fi

# NAME is a filename and TAG is an Ollama model tag. They were one string, and
# the colon that separates an Ollama tag is illegal in an NTFS filename: MSYS
# mapped it to U+F03A, so `cp` succeeded and the engine's resolveAdapter — which
# builds the path with a real colon — could never find what this script wrote.
case "$NAME" in
  *:*|*/*|*\\*|"") echo "ERROR: --name must be a bare filename stem, got: $NAME"; exit 1 ;;
esac

GGUF_OUT="${ADAPTER}/adapter.gguf"
# The CynCo home may be redirected (CYNCO_HOME): installing under ~/.cynco regardless put a scratch run's adapter in the
# real home. The training command names the folder outright.
CYNCO_DIR="${CYNCO_HOME:-${HOME}/.cynco}"
ADAPTERS_DIR="${ADAPTERS_DIR_ARG:-${CYNCO_DIR}/adapters}"

if [ -n "$GGUF_IN" ]; then
  if [ ! -f "$GGUF_IN" ]; then
    echo "ERROR: --gguf names no file: ${GGUF_IN}"
    exit 1
  fi
  GGUF_OUT="$GGUF_IN"
  echo "=== Step 1: already converted ==="
  echo "  File: ${GGUF_OUT}"
else

echo "=== Step 1: Convert LoRA to GGUF ==="
echo "  Adapter: ${ADAPTER}"
echo "  Base:    ${BASE}"
echo "  Output:  ${GGUF_OUT}"
echo "  Quant:   ${OUTTYPE}"

# Find convert script
CONVERT_SCRIPT=""
for candidate in \
  "${CYNCO_DIR}/bin/convert_lora_to_gguf.py" \
  "$(which convert_lora_to_gguf.py 2>/dev/null)" \
  "${HOME}/.cynco/llama.cpp/convert_lora_to_gguf.py"; do
  if [ -f "$candidate" ]; then
    CONVERT_SCRIPT="$candidate"
    break
  fi
done

if [ -z "$CONVERT_SCRIPT" ]; then
  echo "ERROR: convert_lora_to_gguf.py not found."
  echo "Download llama.cpp and ensure the script is on PATH or in ~/.cynco/bin/"
  exit 1
fi

python3 "$CONVERT_SCRIPT" \
  --base "$BASE" \
  --outtype "$OUTTYPE" \
  "$ADAPTER"

if [ ! -f "$GGUF_OUT" ]; then
  # Some versions output to a different path
  GGUF_OUT=$(find "$ADAPTER" -name "*.gguf" | head -1)
fi

fi

echo "GGUF adapter: ${GGUF_OUT}"

echo ""
echo "=== Step 2: Install adapter ==="
mkdir -p "$ADAPTERS_DIR"
INSTALLED="${ADAPTERS_DIR}/${NAME}.gguf"
cp "$GGUF_OUT" "$INSTALLED"
# The engine builds this exact path. If it is not here under this name, the
# promotion did nothing, and saying so here is cheaper than an AdapterNotFound
# hours later at the next engine start.
if [ ! -f "$INSTALLED" ]; then
  echo "ERROR: adapter not present at ${INSTALLED} after copy"
  exit 1
fi
echo "Installed: ${INSTALLED}"

echo ""
echo "=== Step 3: Create Ollama model (optional) ==="
MODELFILE=$(mktemp)
cat > "$MODELFILE" <<MEOF
FROM ${BASE}
ADAPTER ${INSTALLED}
MEOF

echo "Modelfile:"
cat "$MODELFILE"

if [ -n "$NO_OLLAMA" ]; then
  echo "Ollama model not created (--no-ollama)"
elif command -v ollama &>/dev/null; then
  echo ""
  echo "Creating Ollama model: ${TAG}"
  ollama create "$TAG" -f "$MODELFILE" || echo "Ollama create failed — adapter still usable via llama.cpp --lora"
else
  echo "Ollama not found — use llama-server --lora ${INSTALLED}"
fi

rm -f "$MODELFILE"

echo ""
echo "=== Done ==="
echo "To use with CynCo (llama.cpp): set LOCALCODE_ADAPTER=${NAME}"
echo "To use with Ollama: LOCALCODE_MODEL=${TAG}"

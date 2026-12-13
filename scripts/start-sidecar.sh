#!/usr/bin/env bash
# Starts the local OCR/NER sidecar on 127.0.0.1:8790 (python3 + tesseract required).
set -euo pipefail
cd "$(dirname "$0")/.."
command -v tesseract >/dev/null || { echo "tesseract not found (macOS: brew install tesseract tesseract-lang)"; exit 1; }
tesseract --list-langs 2>/dev/null | grep -qx vie || { echo "tesseract has no 'vie' language data (macOS: brew install tesseract-lang)"; exit 1; }
python3 -c "import PIL, pymupdf" 2>/dev/null || { echo "pip install -r sidecar/requirements.txt"; exit 1; }
exec python3 sidecar/server.py

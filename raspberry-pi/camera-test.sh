#!/usr/bin/env bash
set -euo pipefail

DEVICE="${1:-/dev/video0}"
OUT_DIR="${2:-$HOME/infotype-home/photos}"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg is missing. Install it with: sudo apt install ffmpeg" >&2
  exit 1
fi

if [[ ! -e "$DEVICE" ]]; then
  echo "Camera device not found: $DEVICE" >&2
  echo "Check available cameras with: v4l2-ctl --list-devices" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
STAMP="$(date '+%Y%m%d-%H%M%S')"
OUTPUT="$OUT_DIR/infotype-home-$STAMP.jpg"

if ! timeout 15s ffmpeg -hide_banner -loglevel error -nostdin -y \
  -f v4l2 -i "$DEVICE" -frames:v 1 -q:v 3 "$OUTPUT"; then
  rm -f "$OUTPUT"
  echo "Camera capture failed. Inspect supported formats with:" >&2
  echo "  v4l2-ctl --device=$DEVICE --list-formats-ext" >&2
  exit 1
fi

echo "Saved: $OUTPUT"

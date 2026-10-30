#!/usr/bin/env bash
set -euo pipefail

URL="${INFOtype_HOME_URL:-https://infotype.pages.dev/materials}"
PROFILE="${HOME}/.config/chromium-infotype"
BROWSER=""

for candidate in chromium chromium-browser; do
  if command -v "$candidate" >/dev/null 2>&1; then
    BROWSER="$(command -v "$candidate")"
    break
  fi
done

if [[ -z "$BROWSER" ]]; then
  echo "Chromium was not found. Install it from Raspberry Pi OS or open the desktop browser first." >&2
  exit 1
fi

mkdir -p "$PROFILE"
exec "$BROWSER" \
  --user-data-dir="$PROFILE" \
  --kiosk \
  --no-first-run \
  --disable-session-crashed-bubble \
  --disable-infobars \
  "$URL"

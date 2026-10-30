#!/usr/bin/env bash
set -euo pipefail

# Dedicated Chromium profile keeps the kiosk camera permission and INFOtype session
# separate from the user's everyday browser profile.
BASE_URL="${INFOTYPE_HOME_URL:-https://infotype.pages.dev}"
TARGET="${BASE_URL%/}/home-station"
PROFILE="$HOME/.config/infotype-home-station"
BROWSER="$(command -v chromium || command -v chromium-browser || true)"

if [[ -z "$BROWSER" ]]; then
  echo "Chromium is not installed. Install it with: sudo apt install chromium"
  exit 1
fi

exec "$BROWSER" \
  --kiosk \
  --no-first-run \
  --noerrdialogs \
  --disable-infobars \
  --disable-session-crashed-bubble \
  --autoplay-policy=no-user-gesture-required \
  --use-fake-ui-for-media-stream \
  --user-data-dir="$PROFILE" \
  "$TARGET"

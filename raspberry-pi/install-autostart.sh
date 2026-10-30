#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LAUNCHER="$ROOT/raspberry-pi/start-kiosk.sh"
AUTOSTART_DIR="$HOME/.config/autostart"
DESKTOP_FILE="$AUTOSTART_DIR/infotype-home-station.desktop"

if [[ ! -x "$LAUNCHER" ]]; then
  chmod +x "$LAUNCHER"
fi

mkdir -p "$AUTOSTART_DIR"
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=INFOtype Home Station
Comment=Open the INFOtype home kiosk
Exec=$LAUNCHER
Terminal=false
X-GNOME-Autostart-enabled=true
EOF

echo "INFOtype kiosk will open after the Raspberry Pi desktop logs in."
echo "Desktop entry: $DESKTOP_FILE"

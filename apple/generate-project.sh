#!/bin/sh
set -eu

cd "$(dirname "$0")"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen is required. Install it with: brew install xcodegen" >&2
  exit 1
fi

# Generate a native iOS app icon from the site's existing brand icon.
ICON_DIR="App/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$ICON_DIR"
if [ ! -f "$ICON_DIR/AppIcon.png" ] || [ "../web/public/icon-512.png" -nt "$ICON_DIR/AppIcon.png" ]; then
  if [ ! -f "../web/public/icon-512.png" ]; then
    echo "ERROR: ../web/public/icon-512.png is missing; cannot build the app icon." >&2
    exit 1
  fi
  sips -z 1024 1024 "../web/public/icon-512.png" --out "$ICON_DIR/AppIcon.png" >/dev/null
fi
cat > "$ICON_DIR/Contents.json" <<'JSON'
{
  "images" : [
    {
      "filename" : "AppIcon.png",
      "idiom" : "universal",
      "platform" : "ios",
      "size" : "1024x1024"
    }
  ],
  "info" : {
    "author" : "xcode",
    "version" : 1
  }
}
JSON

xcodegen generate

# XcodeGen 2.45.x creates the watch app copy phase in Watch/. Xcode 26 expects
# the companion watch app in PlugIns/. Keep this narrow patch idempotent.
sed -i '' \
  -e 's|dstPath = "$(CONTENTS_FOLDER_PATH)/Watch";|dstPath = "";|' \
  -e 's|dstSubfolderSpec = 16;|dstSubfolderSpec = 13;|' \
  INFOtype.xcodeproj/project.pbxproj

if grep -q 'dstPath = "$(CONTENTS_FOLDER_PATH)/Watch";' INFOtype.xcodeproj/project.pbxproj; then
  echo "ERROR: old watch-app embedding path remains in INFOtype.xcodeproj/project.pbxproj" >&2
  exit 1
fi

echo "Verified generated project: old Watch/ embedding path is absent."
grep -n 'dstSubfolderSpec = 13;' INFOtype.xcodeproj/project.pbxproj

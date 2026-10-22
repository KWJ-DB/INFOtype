#!/bin/sh
set -eu

cd "$(dirname "$0")"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen is required. Install it with: brew install xcodegen" >&2
  exit 1
fi

# Generate a solid, opaque native icon from the INFOtype brand mark.
ICON_DIR="App/Assets.xcassets/AppIcon.appiconset"
mkdir -p "$ICON_DIR"
swift generate-app-icon.swift "$ICON_DIR/AppIcon.png"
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

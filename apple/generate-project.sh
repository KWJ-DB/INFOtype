#!/bin/sh
set -eu

cd "$(dirname "$0")"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen is required. Install it with: brew install xcodegen" >&2
  exit 1
fi

# Reuse the existing INFOtype website app icon so the native app matches
# the established brand instead of generating a placeholder mark.
ICON_DIR="App/Assets.xcassets/AppIcon.appiconset"
SOURCE_ICON="../web/public/apple-touch-icon.png"
mkdir -p "$ICON_DIR"
if [ ! -f "$SOURCE_ICON" ]; then
  echo "ERROR: existing INFOtype icon not found: $SOURCE_ICON" >&2
  exit 1
fi
# Render the launcher icon from vector shapes at native resolution. Fall back to
# scaling the website asset only if a local Swift toolchain is unavailable.
if command -v swift >/dev/null 2>&1 && [ -f "./generate-app-icon.swift" ]; then
  swift "./generate-app-icon.swift" "$ICON_DIR/AppIcon.png"
else
  sips -s format png -z 1024 1024 "$SOURCE_ICON" --out "$ICON_DIR/AppIcon.png" >/dev/null
fi
if [ ! -s "$ICON_DIR/AppIcon.png" ]; then
  echo "ERROR: failed to generate native app icon." >&2
  exit 1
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

# Give the companion Apple Watch app its own launcher icon as well.
WATCH_ICON_DIR="WatchApp/Assets.xcassets/WatchAppIcon.appiconset"
mkdir -p "$WATCH_ICON_DIR"
cp "$ICON_DIR/AppIcon.png" "$WATCH_ICON_DIR/WatchAppIcon.png"
cat > "$WATCH_ICON_DIR/Contents.json" <<'JSON'
{
  "images" : [
    {
      "filename" : "WatchAppIcon.png",
      "idiom" : "universal",
      "platform" : "watchOS",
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

# Pre-install icon verification: fail before Xcode can package a missing or
# incorrectly configured AppIcon asset.
APP_ICON="$ICON_DIR/AppIcon.png"
ICON_CONTENTS="$ICON_DIR/Contents.json"
if [ ! -s "$APP_ICON" ] || [ ! -s "$ICON_CONTENTS" ]; then
  echo "ERROR: AppIcon asset or Contents.json is missing." >&2
  exit 1
fi
ICON_SIZE="$(sips -g pixelWidth -g pixelHeight "$APP_ICON" | awk '/pixelWidth/ {w=$2} /pixelHeight/ {h=$2} END {print w "x" h}')"
if [ "$ICON_SIZE" != "1024x1024" ]; then
  echo "ERROR: AppIcon must be 1024x1024, got $ICON_SIZE." >&2
  exit 1
fi
WATCH_ICON_SIZE="$(sips -g pixelWidth -g pixelHeight "$WATCH_ICON_DIR/WatchAppIcon.png" | awk '/pixelWidth/ {w=$2} /pixelHeight/ {h=$2} END {print w "x" h}')"
if [ "$WATCH_ICON_SIZE" != "1024x1024" ]; then
  echo "ERROR: WatchAppIcon must be 1024x1024, got $WATCH_ICON_SIZE." >&2
  exit 1
fi
if ! grep -q '"filename" : "WatchAppIcon.png"' "$WATCH_ICON_DIR/Contents.json"; then
  echo "ERROR: Watch Contents.json does not reference WatchAppIcon.png." >&2
  exit 1
fi
if ! grep -q '"filename" : "AppIcon.png"' "$ICON_CONTENTS"; then
  echo "ERROR: Contents.json does not reference AppIcon.png." >&2
  exit 1
fi
if ! grep -q 'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon' INFOtype.xcodeproj/project.pbxproj; then
  echo "ERROR: Xcode project is not configured to compile the AppIcon asset." >&2
  exit 1
fi
echo "Verified source icon: $SOURCE_ICON"
echo "Verified packaged iOS asset: $APP_ICON ($ICON_SIZE)"
echo "Verified packaged watchOS asset: $WATCH_ICON_DIR/WatchAppIcon.png ($WATCH_ICON_SIZE)"
shasum -a 256 "$APP_ICON" "$WATCH_ICON_DIR/WatchAppIcon.png"
echo "PASS: AppIcon is present and selected in the generated Xcode project. Do not install unless this check passes."

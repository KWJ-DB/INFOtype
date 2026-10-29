#!/bin/zsh
# Double-click in Finder: makes the Xcode project (with the app icons) and opens it in Xcode.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen이 없어요. 터미널에서 'brew install xcodegen'을 먼저 실행해 주세요."
  read -r "?Enter를 누르면 닫혀요."
  exit 1
fi
if ./generate-project.sh; then
  open INFOtype.xcodeproj
  echo "\nXcode를 열었어요. 이 창은 닫아도 돼요."
else
  echo "\n프로젝트를 만들지 못했어요. 위 메시지를 확인해 주세요."
  read -r "?Enter를 누르면 닫혀요."
fi

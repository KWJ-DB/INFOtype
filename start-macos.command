#!/bin/bash
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20.11 이상이 필요합니다: https://nodejs.org/"
  read -r -p "엔터를 누르면 종료합니다. " _
  exit 1
fi
if [ ! -f .env ]; then cp .env.example .env; echo ".env 설정 파일을 만들었습니다."; fi
if [ ! -d node_modules ]; then
  echo "필요한 패키지를 설치합니다. 인터넷 연결이 필요합니다."
  npm install
fi
echo "INFOtype를 시작합니다. 브라우저에서 http://localhost:3000 을 열어 주세요."
npm run dev

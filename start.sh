#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js 18 이상을 설치해 주세요: https://nodejs.org/'
  exit 1
fi
node src/open-browser.js &
exec node server.js

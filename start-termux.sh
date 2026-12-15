#!/data/data/com.termux/files/usr/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo '먼저 실행하세요: pkg install nodejs-lts git'
  exit 1
fi
export PATH="$HOME/.local/bin:$PATH"
echo 'AI 교배기 · http://127.0.0.1:4318'
echo 'Termux를 종료하면 진행 중인 작업이 중단됩니다.'
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  trap 'termux-wake-unlock >/dev/null 2>&1 || true' EXIT
fi
node src/open-browser.js &
node server.js

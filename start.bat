@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 이상을 먼저 설치해 주세요: https://nodejs.org/
  pause
  exit /b 1
)
echo AI 교배기를 시작합니다.
echo 이 창을 닫으면 진행 중인 작업이 중단됩니다.
start "" /b node src\open-browser.js
node server.js
pause

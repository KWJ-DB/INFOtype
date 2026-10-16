@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20.11 or later is required: https://nodejs.org/
  pause
  exit /b 1
)
if not exist .env copy .env.example .env
if not exist node_modules (
  echo Installing dependencies. Internet access is required.
  npm install
  if errorlevel 1 pause & exit /b 1
)
echo INFOtype will start at http://localhost:3000
npm run dev
pause

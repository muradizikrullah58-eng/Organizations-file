@echo off
title Install Dependencies - Smart Media Archive Manager
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ not found. Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
echo Installing dependencies and bundling application...
call npm install
call npm run build:bundle
echo.
echo [OK] Setup complete! Double-click run_desktop.bat or run_browser.bat to start.
pause

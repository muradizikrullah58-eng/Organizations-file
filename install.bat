@echo off
setlocal
title Install Dependencies - Smart Media Archive Manager
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ not found. Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)

echo [1/2] Installing dependencies...
call npm install
if %errorlevel% neq 0 (
  echo.
  echo [ERROR] npm install failed with exit code %errorlevel%.
  echo Please check your internet connection or npm error messages above.
  pause
  exit /b %errorlevel%
)

echo [2/2] Bundling application server...
call npm run build:bundle
if %errorlevel% neq 0 (
  echo.
  echo [ERROR] npm run build:bundle failed with exit code %errorlevel%.
  echo Setup did NOT complete. See the error output above.
  pause
  exit /b %errorlevel%
)

echo.
echo [OK] Setup complete! Double-click run_desktop.bat or run_browser.bat to start.
pause
exit /b 0

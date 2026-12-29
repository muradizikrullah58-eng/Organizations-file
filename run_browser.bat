@echo off
title Smart Media Archive Manager (Browser)
cd /d "%~dp0"
if not exist "dist\server.cjs" call npm run build:bundle
node "%~dp0packaging\desktop_launcher.cjs" --browser

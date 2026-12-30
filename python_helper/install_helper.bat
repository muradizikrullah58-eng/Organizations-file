@echo off
chcp 65001 >nul
echo ======================================================
echo   Smart Media Archive Manager - Telegram Helper Setup
echo ======================================================
echo.
where python >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Python 3.10+ not found on PATH.
    echo Please install Python from https://www.python.org/downloads/
    echo Make sure to check "Add Python to PATH" during installation.
    pause
    exit /b 1
)
python -m pip install --upgrade pip
if %errorlevel% neq 0 (
    echo [ERROR] Could not upgrade pip.
    pause
    exit /b 1
)
python -m pip install -r "%~dp0requirements.txt"
if %errorlevel% neq 0 (
    echo [ERROR] Failed to install Telethon dependencies.
    pause
    exit /b 1
)
echo.
echo [OK] Telethon helper dependencies installed successfully!
pause

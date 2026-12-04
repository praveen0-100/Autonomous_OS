@echo off
setlocal
title ACOS Kernel - Autonomous Company Operating System
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [ACOS] Node.js 18 or newer is required. Install it from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

if "%ACOS_PORT%"=="" set ACOS_PORT=7777
set MODE=app
if /i "%~1"=="fullscreen" set MODE=kiosk
if /i "%~1"=="kiosk" set MODE=kiosk
if /i "%~1"=="nobrowser" set MODE=none

if not "%MODE%"=="none" start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\open-desktop.ps1" -Port %ACOS_PORT% -Mode %MODE%

:run
node server.js
if "%errorlevel%"=="3" (
  echo  [ACOS] Company state archived. Restarting kernel...
  goto run
)
echo.
echo  [ACOS] Kernel stopped.
pause

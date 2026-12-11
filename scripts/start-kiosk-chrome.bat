@echo off
title Sheikh Yaseen Tower - Gate Kiosk Terminal
set APP_URL=http://localhost:3000

where chrome >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" chrome --kiosk-printing --app=%APP_URL%
  exit /b 0
)

if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
  start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=%APP_URL%
  exit /b 0
)

if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" (
  start "" "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=%APP_URL%
  exit /b 0
)

if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
  start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk-printing --app=%APP_URL%
  exit /b 0
)

echo Google Chrome or Microsoft Edge was not found in the standard paths.
echo Please open Chrome with: chrome.exe --kiosk-printing --app=%APP_URL%
pause

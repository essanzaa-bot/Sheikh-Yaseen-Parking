@echo off
title Sheikh Yaseen Tower - Local Thermal Print Bridge
cd /d "%~dp0"
echo Starting Local Thermal Print Bridge on http://127.0.0.1:9191 ...
node server.mjs
pause

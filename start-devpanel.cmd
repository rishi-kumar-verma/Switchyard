@echo off
title Dev panel
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 or newer, then try again.
  pause
  exit /b 1
)
node server\index.js --open
if errorlevel 1 pause

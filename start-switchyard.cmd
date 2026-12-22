@echo off
title Switchyard
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 or newer from https://nodejs.org, then try again.
  pause
  exit /b 1
)
node -e "process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo This needs Node.js 22 or newer. You have:
  node --version
  echo Install a newer version from https://nodejs.org, then try again.
  pause
  exit /b 1
)
node server\index.js --open
if errorlevel 1 pause

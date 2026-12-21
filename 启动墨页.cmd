@echo off
setlocal
pushd "%~dp0"
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or newer first.
  pause
  exit /b 1
)
node.exe launch.mjs
if errorlevel 1 pause
popd

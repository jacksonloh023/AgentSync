@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
cd /d "%~dp0" || exit /b 1
"%ProgramFiles%\nodejs\node.exe" "%~dp0server.mjs" --open
if errorlevel 1 pause

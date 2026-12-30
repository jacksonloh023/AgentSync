@echo off
setlocal
set "GEMINI_API_KEY="
set "GOOGLE_API_KEY="
set "AGY_ADC_AUTH="
set "GOOGLE_APPLICATION_CREDENTIALS="
set "GOOGLE_CLOUD_PROJECT="
set "GOOGLE_GENAI_USE_VERTEXAI="
set "NoDefaultCurrentDirectoryInExePath=1"
cd /d "%USERPROFILE%" || exit /b 1
echo Choose your personal Google plan. Do not choose Google Cloud billing.
"%LOCALAPPDATA%\agy\bin\agy.exe" login
if errorlevel 1 exit /b 1
"%LOCALAPPDATA%\agy\bin\agy.exe" login --status
echo Return to AgentSync and click Check again.
pause

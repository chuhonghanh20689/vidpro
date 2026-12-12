@echo off
cd /d "%~dp0"
echo ==================================
echo          VIDPRO INSTALLER
echo ==================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS from https://nodejs.org/
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Reinstall Node.js LTS.
  pause
  exit /b 1
)
echo Installing VidPro Node dependencies...
call npm install
if errorlevel 1 (
  echo Dependency installation failed.
  pause
  exit /b 1
)
echo.
echo Done. Next: run setup_kokoro.bat and install FFmpeg as described in README.md.
pause

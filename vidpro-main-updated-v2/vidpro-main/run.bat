@echo off
cd /d "%~dp0"
call npx tsx src\run.ts
if errorlevel 1 (
  echo.
  echo VidPro stopped with an error. See the message above.
)
pause

@echo off
cd /d "%~dp0"
if not exist ".venv-kokoro\Scripts\python.exe" (
  echo Kokoro is not installed. Run setup_kokoro.bat first.
  pause
  exit /b 1
)
".venv-kokoro\Scripts\python.exe" "src\test_kokoro_voices.py"
if errorlevel 1 (
  echo Voice test failed. See the error above.
  pause
  exit /b 1
)
start "" "04_Output\kokoro_voice_test"
pause

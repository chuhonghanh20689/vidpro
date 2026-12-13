@echo off
setlocal
cd /d "%~dp0"

if not exist "logs" mkdir "logs"

for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set "RUNSTAMP=%%i"

call npm start >> "logs\vidpro_%RUNSTAMP%.log" 2>&1
set "EXITCODE=%ERRORLEVEL%"

echo.
echo VidPro finished with exit code %EXITCODE%.
exit /b %EXITCODE%

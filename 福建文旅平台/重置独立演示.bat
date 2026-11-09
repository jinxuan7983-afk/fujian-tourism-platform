@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "DEMO_PWSH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
if not exist "%DEMO_PWSH%" set "DEMO_PWSH=pwsh.exe"
"%DEMO_PWSH%" -NoLogo -NoProfile -File "%~dp0scripts\Run-Demo.ps1" -Command reset %*
set "DEMO_EXIT=%ERRORLEVEL%"
if not defined FUJIAN_NO_PAUSE pause
exit /b %DEMO_EXIT%

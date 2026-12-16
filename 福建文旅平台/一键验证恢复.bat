@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 福建文旅平台 - 一键验证恢复
set "BACKUP_PWSH=pwsh.exe"
if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "BACKUP_PWSH=%ProgramFiles%\PowerShell\7\pwsh.exe"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe" set "BACKUP_PWSH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
"%BACKUP_PWSH%" -NoLogo -NoProfile -File "%~dp0scripts\Backup-Project.ps1" -Action restore
set "BACKUP_EXIT=%ERRORLEVEL%"
if "%BACKUP_EXIT%"=="9009" echo 未找到 PowerShell 7，请安装后重试。
if not defined FUJIAN_NO_PAUSE pause
exit /b %BACKUP_EXIT%

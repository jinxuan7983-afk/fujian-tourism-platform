@echo off
chcp 65001 >nul
setlocal
title 福建文旅平台 - 启动项目
cd /d "%~dp0"
set "TOURISM_PWSH="
for /f "delims=" %%P in ('where pwsh.exe 2^>nul') do if not defined TOURISM_PWSH set "TOURISM_PWSH=%%P"
if not defined TOURISM_PWSH if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "TOURISM_PWSH=%ProgramFiles%\PowerShell\7\pwsh.exe"
if not defined TOURISM_PWSH if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe" set "TOURISM_PWSH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
if not defined TOURISM_PWSH (
    echo 未找到 PowerShell 7。请先安装 PowerShell 7，再重新双击本文件。
    if not defined FUJIAN_NO_PAUSE pause
    exit /b 1
)
"%TOURISM_PWSH%" -NoLogo -NoProfile -File "%~dp0scripts\Start-Project.ps1" %*
set "TOURISM_EXIT=%ERRORLEVEL%"
if not "%TOURISM_EXIT%"=="0" (
    echo 启动失败，请查看上方提示及项目 .local\logs 目录。
)
if not defined FUJIAN_NO_PAUSE pause
exit /b %TOURISM_EXIT%

@echo off
chcp 65001 >nul
call "%~dp0启动小程序.bat" -Android %*
exit /b %ERRORLEVEL%

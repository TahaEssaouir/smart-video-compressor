@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\docker\start.ps1" %*
set CODE=%ERRORLEVEL%
if "%~1"=="" pause
exit /b %CODE%

@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\launcher\AgentHubLauncher.ps1" %*
exit /b %errorlevel%

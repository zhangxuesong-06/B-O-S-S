@echo off
chcp 65001 >nul
setlocal
start "" /b powershell -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\install-gui.ps1" -Source "%~dp0." %*
exit /b 0

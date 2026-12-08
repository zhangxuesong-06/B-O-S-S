@echo off
set "PATH=C:\Windows\System32"
set "ProgramFiles=C:\NoSuchProgramFiles"
set "BOSS_HOME=%~1"
"%~1\node\node.exe" "%~1\dist\workspace\gitprobe.mjs" "%~2"

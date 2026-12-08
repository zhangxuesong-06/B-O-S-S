@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 1
set "PATH=C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64;%PATH%"
set "CMAKE=C:\Users\HUAWEI\AppData\Roaming\Python\Python314\site-packages\cmake\data\bin\cmake.exe"
cd /d "%~dp0"
"%CMAKE%" -S . -B build -G "NMake Makefiles"
if errorlevel 1 exit /b 1
"%CMAKE%" --build build
exit /b %errorlevel%

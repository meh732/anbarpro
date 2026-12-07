@echo off
setlocal
cd /d "%~dp0"
title AnbarMeh Enterprise SERVER Edition - Windows Setup Builder

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found on this machine. Please install Node.js LTS.
    pause
    exit /b 1
)

node scripts\build-windows-electron.cjs server
if errorlevel 1 (
    echo.
    echo [ERROR] Server setup build failed. Please review the error message above.
    pause
    exit /b 1
)

pause
exit /b 0

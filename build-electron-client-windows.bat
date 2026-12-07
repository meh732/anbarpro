@echo off
setlocal
cd /d "%~dp0"
title AnbarMeh Enterprise CLIENT Edition - Windows Setup Builder

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found on this machine. Please install Node.js LTS.
    pause
    exit /b 1
)

node scripts\build-windows-electron.cjs client
if errorlevel 1 (
    echo.
    echo [ERROR] Client setup build failed. Please review the error message above.
    pause
    exit /b 1
)

pause
exit /b 0

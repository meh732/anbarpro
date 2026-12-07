@echo off
chcp 65001 >nul
title AnbarMeh Enterprise - Windows Electron Server & Installer Builder (PostgreSQL Ready)
color 0B

echo ===============================================================================
echo    AnbarMeh Enterprise ERP - Windows Electron Server Installer Builder (.EXE)
echo    ساخت فایل نصبی مستقل ویندوز سرور (بدون نیاز به نصب جداگانه Node.js + آماده PostgreSQL)
echo ===============================================================================
echo.

where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] Node.js روی سیستم بیلد یافت نشد! لطفاً Node.js LTS را نصب کنید.
    pause
    exit /b 1
)

echo [1/4] نصب وابستگی‌های پروژه (npm install)...
call npm install
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] خطا در npm install.
    pause
    exit /b 1
)

echo.
echo [2/4] کامپایل فرانت‌اند و ساخت سرور مرکزی مستقل با پشتیبانی PostgreSQL و SQLite WAL...
call npm run build
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] خطا در کامپایل npm run build.
    pause
    exit /b 1
)

echo.
echo [3/4] بررسی و نصب پکیج‌های Electron Builder روی ویندوز...
call npm install --no-save electron@33 electron-builder@25
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] خطا در نصب electron / electron-builder.
    pause
    exit /b 1
)

echo.
echo [4/4] ساخت فایل نصبی رسمی ویندوز (AnbarMeh Enterprise Setup .exe)...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npx electron-builder --win nsis -c.win.signAndEditExecutable=false
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] خطا در ساخت فایل نصبی Electron.
    pause
    exit /b 1
)

color 0A
echo.
echo ===============================================================================
echo [SUCCESS] فایل نصبی رسمی ویندوز سرور با موفقیت در پوشه dist-electron ساخته شد!
echo   - فایل نصبی (Setup): dist-electron\AnbarMeh Enterprise Setup 1.0.0.exe
echo   - نسخه پرتابل:       dist-electron\win-unpacked\AnbarMeh Enterprise.exe
echo   - اسکریپت PostgreSQL: همراه فایل نصبی در پوشه resources\scripts کپی شده است.
echo ===============================================================================
if exist "dist-electron" explorer "dist-electron"
pause

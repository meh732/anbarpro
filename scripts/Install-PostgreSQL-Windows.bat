@echo off
chcp 65001 >nul
title AnbarMeh Enterprise - 1-Click PostgreSQL 16 Server Setup (Windows)
color 0B

echo ===============================================================================
echo    AnbarMeh Enterprise ERP - Standalone External PostgreSQL 16 Configurator
echo    نکته: نسخه سرور آل‌این‌وان انبارمه دارای PostgreSQL 16 آفلاین داخلی است.
echo    این اسکریپت فقط برای نصب/اتصال PostgreSQL مستقل و جداگانه استفاده می‌شود.
echo ===============================================================================
echo.

:: Require Administrator privileges
net session >nul 2>&1
if %errorLevel% NEQ 0 (
    color 0C
    echo [ERROR] لطفاً روی این فایل کلیک راست کرده و Run as administrator را انتخاب کنید.
    pause
    exit /b 1
)

:: 1. Detect existing PostgreSQL installation (17, 16, 15, 14)
set "PGBIN="
for %%V in (17 16 15 14) do (
    if exist "C:\Program Files\PostgreSQL\%%V\bin\psql.exe" (
        set "PGBIN=C:\Program Files\PostgreSQL\%%V\bin"
        goto :found_pg
    )
)

echo [1/4] PostgreSQL روی این سیستم یافت نشد. در حال نصب خودکار PostgreSQL 16 با winget...
where winget >nul 2>nul
if %errorlevel% NEQ 0 (
    color 0E
    echo [NOTICE] ابزار winget روی این ویندوز نصب نیست.
    echo لطفاً نصب‌کننده رسمی PostgreSQL 16 برای ویندوز را از آدرس زیر دانلود و نصب کنید:
    echo   https://www.enterprisedb.com/downloads/postgres-postgresql-downloads
    echo سپس دوباره همین فایل را اجرا کنید تا دیتابیس و اتصال خودکار تنظیم شوند.
    pause
    exit /b 1
)

winget install --id PostgreSQL.PostgreSQL.16 --exact --accept-package-agreements --accept-source-agreements
for %%V in (17 16 15 14) do (
    if exist "C:\Program Files\PostgreSQL\%%V\bin\psql.exe" (
        set "PGBIN=C:\Program Files\PostgreSQL\%%V\bin"
        goto :found_pg
    )
)

color 0C
echo [ERROR] نصب PostgreSQL تکمیل نشد یا مسیر psql.exe یافت نشد.
pause
exit /b 1

:found_pg
echo [OK] PostgreSQL یافت شد: %PGBIN%
echo.

:: 2. Ensure PostgreSQL Windows Service is Running & Set to Automatic
echo [2/4] در حال اطمینان از فعال بودن سرویس پس‌زمینه PostgreSQL...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Service -Name 'postgresql*' | ForEach-Object { Set-Service -Name $_.Name -StartupType Automatic; if ($_.Status -ne 'Running') { Start-Service -Name $_.Name } }"
echo [OK] سرویس PostgreSQL فعال و روی شروع خودکار ویندوز تنظیم شد.
echo.

:: 3. Ask Admin for Superuser Password & Create Dedicated Least-Privilege DB User
echo [3/4] پیکربندی دیتابیس اختصاصی anbarmeh_erp و کاربر anbarmeh_user...
set /p PG_SUPER_PASS="رمز عبور کاربر postgres (که هنگام نصب PostgreSQL تعیین کردید) را وارد کنید: "
set /p AM_USER_PASS="یک رمز قوی برای کاربر اختصاصی دیتابیس anbarmeh_user وارد کنید: "

if "%AM_USER_PASS%"=="" (
    color 0C
    echo [ERROR] رمز عبور کاربر anbarmeh_user نمی‌تواند خالی باشد.
    pause
    exit /b 1
)

set "PGPASSWORD=%PG_SUPER_PASS%"

"%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -c "SELECT 1;" >nul 2>&1
if %errorlevel% NEQ 0 (
    color 0C
    echo [ERROR] اتصال با رمز کاربر postgres برقرار نشد. لطفاً رمز عبور postgres را بررسی کنید.
    pause
    exit /b 1
)

:: Create role if not exists & set password via psql variables (safe quoting)
"%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -v am_pass="%AM_USER_PASS%" -c "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'anbarmeh_user') THEN CREATE ROLE anbarmeh_user LOGIN; END IF; END $$;"
"%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -v am_pass="%AM_USER_PASS%" -c "ALTER ROLE anbarmeh_user WITH LOGIN PASSWORD :'am_pass';"

:: Create database anbarmeh_erp if not exists
"%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -tc "SELECT 1 FROM pg_database WHERE datname = 'anbarmeh_erp'" | findstr /C:"1" >nul
if %errorlevel% NEQ 0 (
    "%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -c "CREATE DATABASE anbarmeh_erp OWNER anbarmeh_user ENCODING 'UTF8';"
)
"%PGBIN%\psql.exe" -U postgres -h 127.0.0.1 -p 5432 -d anbarmeh_erp -c "GRANT ALL PRIVILEGES ON DATABASE anbarmeh_erp TO anbarmeh_user; GRANT ALL ON SCHEMA public TO anbarmeh_user;"
set "PGPASSWORD="

:: 4. Write data\postgres_config.json safely in authoritative ProgramData data dir & local project data
echo.
echo [4/4] در حال ثبت تنظیمات اتصال امن برای سرور مرکزی انبارمه...
set "ROOT_DIR=%~dp0.."

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$utf8NoBom = [System.Text.UTF8Encoding]::new($false);" ^
  "$pd = Join-Path $env:ProgramData 'AnbarMeh Enterprise Server';" ^
  "$ptr = Join-Path $pd 'data_path.txt';" ^
  "$mainData = Join-Path $pd 'data';" ^
  "if (Test-Path $ptr) { $t = ([System.IO.File]::ReadAllText($ptr)).Trim([char]0xFEFF).Trim(); if ($t) { $mainData = $t } };" ^
  "$cfg = @{ enabled = $true; host = '127.0.0.1'; port = 5432; database = 'anbarmeh_erp'; user = 'anbarmeh_user'; password = $env:AM_USER_PASS; ssl = $false; managedByEmbeddedServer = $false } | ConvertTo-Json -Depth 3;" ^
  "$dirs = @($mainData, (Join-Path '%ROOT_DIR%' 'data'));" ^
  "foreach ($d in $dirs) { New-Item -ItemType Directory -Force -Path $d | Out-Null; [System.IO.File]::WriteAllText((Join-Path $d 'postgres_config.json'), $cfg, $utf8NoBom) }"

set "AM_USER_PASS="
set "PG_SUPER_PASS="

color 0A
echo.
echo ===============================================================================
echo [SUCCESS] پایگاه داده سازمانی PostgreSQL 16 با موفقیت نصب و متصل شد!
echo   - Host:     127.0.0.1
echo   - Port:     5432
echo   - Database: anbarmeh_erp
echo   - User:     anbarmeh_user
echo اکنون کافی است برنامه AnbarMeh Enterprise را اجرا یا ری‌استارت کنید تا تمام
echo اطلاعات به صورت خودکار و با تراکنش ACID وارد PostgreSQL شوند.
echo ===============================================================================
pause

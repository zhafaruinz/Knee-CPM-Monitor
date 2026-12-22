@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Deploy Knee-CPM Monitor to Cloudflare Pages

REM Jalankan file BAT ini dari folder root project Knee-CPM Monitor.
cd /d "%~dp0"

set "PROJECT_NAME=knee-cpm-monitor"
set "BRANCH=main"
set "SITE_URL=https://knee-cpm-monitor.pages.dev"
set "BACKUP_DIR=%TEMP%\knee-cpm-deploy-%RANDOM%-%RANDOM%"
set "MOVED_DEVVARS=0"
set "MOVED_ENV=0"
set "MOVED_ENVLOCAL=0"
set "MOVED_SECRETSH=0"
set "DEPLOY_EXIT=1"

 echo.
echo =====================================================
echo       KNEE-CPM MONITOR - CLOUDFLARE DEPLOYMENT
echo =====================================================
echo.
echo Folder project : %CD%
echo Cloudflare     : %PROJECT_NAME%
echo Branch         : %BRANCH%
echo.

if not exist "index.html" (
    echo [ERROR] index.html tidak ditemukan.
    echo Pastikan file BAT berada di folder root website, bukan di folder lain.
    goto :END
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js tidak ditemukan. Install Node.js terlebih dahulu.
    goto :END
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm tidak ditemukan. Periksa instalasi Node.js/npm.
    goto :END
)

 echo [INFO] Memeriksa file konfigurasi lokal yang tidak boleh ikut terunggah...
if exist ".dev.vars" (
    if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
    move /Y ".dev.vars" "%BACKUP_DIR%\.dev.vars" >nul
    if errorlevel 1 (
        echo [ERROR] Gagal mengamankan .dev.vars. Deployment dibatalkan.
        goto :RESTORE
    )
    set "MOVED_DEVVARS=1"
    echo [SAFE] .dev.vars dipindahkan sementara ke folder TEMP.
)

if exist ".env" (
    if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
    move /Y ".env" "%BACKUP_DIR%\.env" >nul
    if errorlevel 1 (
        echo [ERROR] Gagal mengamankan .env. Deployment dibatalkan.
        goto :RESTORE
    )
    set "MOVED_ENV=1"
    echo [SAFE] .env dipindahkan sementara ke folder TEMP.
)

if exist ".env.local" (
    if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
    move /Y ".env.local" "%BACKUP_DIR%\.env.local" >nul
    if errorlevel 1 (
        echo [ERROR] Gagal mengamankan .env.local. Deployment dibatalkan.
        goto :RESTORE
    )
    set "MOVED_ENVLOCAL=1"
    echo [SAFE] .env.local dipindahkan sementara ke folder TEMP.
)

if exist "firmware\pkeloroo\secrets.h" (
    if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
    move /Y "firmware\pkeloroo\secrets.h" "%BACKUP_DIR%\secrets.h" >nul
    if errorlevel 1 (
        echo [ERROR] Gagal mengamankan firmware\pkeloroo\secrets.h. Deployment dibatalkan.
        goto :RESTORE
    )
    set "MOVED_SECRETSH=1"
    echo [SAFE] firmware\pkeloroo\secrets.h dipindahkan sementara ke folder TEMP.
)

if not exist "js\mqtt-config.local.js" (
    echo [ERROR] js\mqtt-config.local.js tidak ditemukan!
    echo Konfigurasi viewer knee_dashboard diperlukan agar telemetry publik tersambung.
    goto :RESTORE
)
echo [INCLUDE] js\mqtt-config.local.js dipertahankan dalam paket deployment ^(viewer SUBSCRIBE-only^).

 echo.
echo [PERINGATAN]
echo Pastikan js\mqtt-config.local.js HANYA berisi kredensial viewer knee_dashboard ^(SUBSCRIBE-only^).
echo File rahasia ^(.dev.vars, .env, .env.local, firmware\pkeloroo\secrets.h^) tetap dikecualikan.
echo Secret production EMQX API harus tetap berada di Cloudflare Pages Secrets.
echo.
choice /C YN /N /M "Lanjutkan upload ke production? [Y/N]: "
if errorlevel 2 goto :CANCEL

 echo.
echo [DEPLOY] Menjalankan Wrangler Pages Direct Upload...
echo.
npx wrangler pages deploy . --project-name %PROJECT_NAME% --branch %BRANCH%
set "DEPLOY_EXIT=%ERRORLEVEL%"

goto :RESTORE

:CANCEL
echo.
echo [CANCEL] Deployment dibatalkan oleh pengguna.
set "DEPLOY_EXIT=2"
goto :RESTORE

:RESTORE
echo.
echo [RESTORE] Mengembalikan file konfigurasi lokal...
if "%MOVED_DEVVARS%"=="1" (
    if exist "%BACKUP_DIR%\.dev.vars" move /Y "%BACKUP_DIR%\.dev.vars" ".dev.vars" >nul
    if errorlevel 1 echo [WARNING] Gagal mengembalikan .dev.vars. Ambil manual dari: %BACKUP_DIR%
)
if "%MOVED_ENV%"=="1" (
    if exist "%BACKUP_DIR%\.env" move /Y "%BACKUP_DIR%\.env" ".env" >nul
    if errorlevel 1 echo [WARNING] Gagal mengembalikan .env. Ambil manual dari: %BACKUP_DIR%
)
if "%MOVED_ENVLOCAL%"=="1" (
    if exist "%BACKUP_DIR%\.env.local" move /Y "%BACKUP_DIR%\.env.local" ".env.local" >nul
    if errorlevel 1 echo [WARNING] Gagal mengembalikan .env.local. Ambil manual dari: %BACKUP_DIR%
)
if "%MOVED_SECRETSH%"=="1" (
    if not exist "firmware\pkeloroo" mkdir "firmware\pkeloroo"
    if exist "%BACKUP_DIR%\secrets.h" move /Y "%BACKUP_DIR%\secrets.h" "firmware\pkeloroo\secrets.h" >nul
    if errorlevel 1 echo [WARNING] Gagal mengembalikan secrets.h. Ambil manual dari: %BACKUP_DIR%
)
if exist "%BACKUP_DIR%" rmdir "%BACKUP_DIR%" 2>nul

echo.
if "%DEPLOY_EXIT%"=="0" (
    echo =====================================================
    echo [SUCCESS] Perintah deployment selesai tanpa error.
    echo Website: %SITE_URL%
    echo =====================================================
    echo.
    echo Buka website lalu tekan Ctrl+F5 untuk memuat versi terbaru.
    echo Tetap lakukan pemeriksaan website setelah deployment.
) else if "%DEPLOY_EXIT%"=="2" (
    echo Deployment tidak dijalankan.
) else (
    echo =====================================================
    echo [FAILED] Deployment gagal. Periksa pesan error Wrangler di atas.
    echo Bila diminta login, jalankan: npx wrangler login
    echo Lalu jalankan BAT ini kembali.
    echo =====================================================
)

goto :END

:END
echo.
pause
exit /b %DEPLOY_EXIT%

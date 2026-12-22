@echo off
TITLE Quick Deploy - Server Lisensi (api.absenta.id)
cd /d "%~dp0"

echo ==========================================================================
echo        QUICK DEPLOY SERVER LISENSI DARI DEPLOYER (api.absenta.id)
echo     [STANDAR WAJIB]: BUILD DI LOKAL (Mencegah Lonjakan CPU 100%% VPS)
echo ==========================================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0easy-update-remote.ps1" -TargetIP "38.47.191.153" -TargetUser "root" -KeyPath "%~dp0ls-key.pem" -Project "licensing" -BuildMode "local"
pause

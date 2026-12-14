# easy-update-ota.ps1 - Skrip Rilis Cepat Pembaruan OTA Mobile Absenta ke VPS
# Mengemas frontend/dist menjadi bundle.zip, mengunggah ke VPS OTA, dan memperbarui version.json

param(
    [string]$TargetIP = "103.127.133.113",
    [string]$TargetUser = "asepsuryadi",
    [string]$KeyPath = "",
    [string]$SudoPass = "g1g1G1NGSUL*12",
    [string]$Domain = "ota.absenta.id",
    [string]$CustomVersion = "",
    [string]$ReleaseNotes = "",
    [string]$BuildMode = "local",        # "local" = build frontend dulu | "skip" = pakai dist/ yang sudah ada
    [string]$StorageMode = "auto",     # "auto" | "r2" | "vps"
    [switch]$SkipBuild,
    [switch]$Silent
)

$ErrorActionPreference = "Stop"

$LOG_DIR = Join-Path $PSScriptRoot "logs"
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
$LOG_FILE = Join-Path $LOG_DIR "easy-update-ota-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force

function Show-Log {
    param([string]$Message, [string]$Color = "Cyan")
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message" -ForegroundColor $Color
}

function Show-Header {
    param([string]$Title)
    if (-not $Silent) { Clear-Host }
    Write-Host "==========================================================================" -ForegroundColor Cyan
    Write-Host "            EASY UPDATE OTA - MOBILE APP (CAPACITOR) RELEASER             " -ForegroundColor Yellow
    Write-Host "==========================================================================" -ForegroundColor Cyan
    if ($Title) {
        Write-Host " -> $Title" -ForegroundColor Green
        Write-Host "--------------------------------------------------------------------------" -ForegroundColor Gray
    }
}

Show-Header "Konfigurasi Rilis OTA Mobile"

$FRONTEND_PATH = "D:\BarayaProject\Project Absenta\absenta_frontend"
if (-not (Test-Path $FRONTEND_PATH)) {
    Show-Log "Error: Direktori frontend Absenta tidak ditemukan di $FRONTEND_PATH" "Red"
    exit 1
}

# 1. Deteksi Versi dari package.json
$PACKAGE_JSON_PATH = Join-Path $FRONTEND_PATH "package.json"
$baseVersion = "1.0.3"
if (Test-Path $PACKAGE_JSON_PATH) {
    try {
        $pkg = Get-Content $PACKAGE_JSON_PATH -Raw | ConvertFrom-Json
        if ($pkg.version) { $baseVersion = $pkg.version }
    } catch {}
}

$TIMESTAMP_BUILD = Get-Date -Format "yyyyMMddHHmm"
$EFFECTIVE_VERSION = if ([string]::IsNullOrWhiteSpace($CustomVersion)) { "$baseVersion.$TIMESTAMP_BUILD" } else { $CustomVersion }

# 2. Input Parameter Interaktif jika bukan Silent
if ($Silent) {
    $NEW_IP = if ([string]::IsNullOrWhiteSpace($TargetIP)) { "103.127.133.113" } else { $TargetIP }
    $NEW_USER = if ([string]::IsNullOrWhiteSpace($TargetUser) -or $TargetUser -eq "root") { "asepsuryadi" } else { $TargetUser }
    $NEW_KEY_SOURCE = if ([string]::IsNullOrWhiteSpace($KeyPath)) { Join-Path $PSScriptRoot "ls-key.pem" } else { $KeyPath }
    $SUDO_PASS = if ([string]::IsNullOrWhiteSpace($SudoPass)) { "g1g1G1NGSUL*12" } else { $SudoPass }
    $OTA_DOMAIN = if ([string]::IsNullOrWhiteSpace($Domain)) { "ota.absenta.id" } else { $Domain }
    $NOTES = if ([string]::IsNullOrWhiteSpace($ReleaseNotes)) { "Pembaruan rutin fitur dan stabilitas Absenta" } else { $ReleaseNotes }
    $BUILD_ACTION = if ($SkipBuild) { "skip" } else { $BuildMode }
} else {
    $savedIpFile = Join-Path $PSScriptRoot "ota_last_ip.txt"
    $defaultIp = if (Test-Path $savedIpFile) { (Get-Content $savedIpFile -Raw).Trim() } else { "103.127.133.113" }
    
    $NEW_IP = (Read-Host "Masukkan IP VPS OTA [$defaultIp]").Trim()
    if ([string]::IsNullOrWhiteSpace($NEW_IP)) { $NEW_IP = $defaultIp }
    if ($NEW_IP) { Set-Content -Path $savedIpFile -Value $NEW_IP }

    $inputUser = (Read-Host "Masukkan User SSH VPS [Default: asepsuryadi]").Trim()
    $NEW_USER = if ([string]::IsNullOrWhiteSpace($inputUser)) { "asepsuryadi" } else { $inputUser }

    Write-Host ""
    Write-Host "Pilih SSH Key untuk VPS OTA:" -ForegroundColor Yellow
    Write-Host " 1) ls-key.pem (Default)"
    Write-Host " 2) nginxonly.pem"
    Write-Host " 3) Input path file manual..."
    $keyChoice = (Read-Host "Pilih [1-3, Default: 1]").Trim()
    if ($keyChoice -eq "2") {
        $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "nginxonly.pem"
    } elseif ($keyChoice -eq "3") {
        $NEW_KEY_SOURCE = (Read-Host "Masukkan path absolut file .pem").Trim()
    } else {
        $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "ls-key.pem"
    }

    $inputSudo = (Read-Host "Masukkan password sudo VPS [Default: tersimpan]").Trim()
    $SUDO_PASS = if ([string]::IsNullOrWhiteSpace($inputSudo)) { "g1g1G1NGSUL*12" } else { $inputSudo }

    $inputDomain = (Read-Host "Masukkan Domain OTA [Default: ota.absenta.id]").Trim()
    $OTA_DOMAIN = if ([string]::IsNullOrWhiteSpace($inputDomain)) { "ota.absenta.id" } else { $inputDomain }

    Write-Host ""
    Write-Host "Pilihan Mode Build Frontend:" -ForegroundColor Yellow
    Write-Host " [local]  Kompilasi ulang frontend (npm run build) di PC lokal"
    Write-Host " [skip]   Gunakan folder dist/ eksisting (Instan, jika baru saja build)"
    $buildChoice = (Read-Host "Pilih [local/skip, default: local]").Trim().ToLower()
    $BUILD_ACTION = if ($buildChoice -eq "skip" -or $buildChoice -eq "s") { "skip" } else { "local" }

    Write-Host ""
    $inputNotes = (Read-Host "Catatan Rilis [Default: Pembaruan fitur & stabilitas]").Trim()
    $NOTES = if ([string]::IsNullOrWhiteSpace($inputNotes)) { "Pembaruan fitur & stabilitas sistem" } else { $inputNotes }
}

$R2_ENV_PATH = Join-Path $PSScriptRoot ".env.r2"
$USE_R2 = ($StorageMode -eq "r2") -or ($StorageMode -eq "auto" -and (Test-Path $R2_ENV_PATH))

# Verifikasi Key (hanya jika mode VPS SSH/SCP)
if (-not $USE_R2) {
    if (-not (Test-Path $NEW_KEY_SOURCE)) {
        Show-Log "Error: File SSH Key tidak ditemukan di '$NEW_KEY_SOURCE'" "Red"
        exit 1
    }

    $SAFE_NEW_KEY = "$env:TEMP\ota-update-key-$PID-$([System.Guid]::NewGuid().ToString().Substring(0,8)).pem"
    Remove-Item $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
    Get-Content -Path $NEW_KEY_SOURCE | Set-Content -Path $SAFE_NEW_KEY
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -Path $SAFE_NEW_KEY -AclObject $acl
} else {
    Show-Log "Mode Penyimpanan OTA: Cloudflare R2 Object Storage ($OTA_DOMAIN)" "Green"
}

# 3. Build Frontend Lokal (jika dipilih)
$DIST_PATH = Join-Path $FRONTEND_PATH "dist"

if ($BUILD_ACTION -eq "local") {
    Show-Header "Kompilasi Frontend (Vite Build) di PC Lokal"
    Show-Log "Menjalankan npm run build di $FRONTEND_PATH..." "Yellow"
    Push-Location $FRONTEND_PATH
    try {
        & cmd /c "npm run build"
        if ($LASTEXITCODE -ne 0) {
            throw "Gagal melakukan build frontend. Exit code: $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
    Show-Log "Build frontend lokal selesai dengan sukses!" "Green"
} else {
    Show-Log "Menggunakan folder dist/ eksisting (Skip build)..." "Yellow"
}

if (-not (Test-Path $DIST_PATH) -or -not (Test-Path (Join-Path $DIST_PATH "index.html"))) {
    Show-Log "Error: Folder dist/ tidak valid atau index.html tidak ditemukan di $DIST_PATH" "Red"
    exit 1
}

# 4. Pengemasan Bundle Zip untuk OTA
Show-Header "Mengemas Bundle Zip OTA (Versi: $EFFECTIVE_VERSION)"
$STAGING_ZIP = Join-Path $env:TEMP "bundle-$EFFECTIVE_VERSION.zip"
Remove-Item $STAGING_ZIP -Force -ErrorAction SilentlyContinue

Show-Log "Mengompresi isi folder dist/ ke format zip (POSIX forward-slash via zip-bundle.py)..." "Cyan"
$zipScript = Join-Path $PSScriptRoot "zip-bundle.py"
& python "$zipScript" "$DIST_PATH" "$STAGING_ZIP"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $STAGING_ZIP)) {
    throw "Gagal membuat bundle zip dengan standar POSIX. Pastikan python terpasang."
}

$zipFileInfo = Get-Item $STAGING_ZIP
$zipSizeMb = [math]::Round($zipFileInfo.Length / 1MB, 2)
Show-Log "Bundle zip berhasil dibuat: $STAGING_ZIP ($zipSizeMb MB)" "Green"

Show-Log "Menghitung checksum SHA-256..." "Cyan"
$sha256 = (Get-FileHash -Path $STAGING_ZIP -Algorithm SHA256).Hash.ToLower()
Show-Log "SHA-256: $sha256" "Gray"

# 5. Buat File version.json Lokal
$PROTOCOL = if ($OTA_DOMAIN -match "^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$") { "http" } else { "https" }
$BUNDLE_FILENAME = "bundle-$EFFECTIVE_VERSION.zip"
$DOWNLOAD_URL = "$($PROTOCOL)://$OTA_DOMAIN/bundles/$BUNDLE_FILENAME"

$manifestObj = [ordered]@{
    "app_id"               = "id.absenta.app"
    "version"              = $EFFECTIVE_VERSION
    "base_version"         = $baseVersion
    "build_number"         = [long]$TIMESTAMP_BUILD
    "min_required_version" = "1.0.0"
    "bundle_url"           = $DOWNLOAD_URL
    "checksum_sha256"      = $sha256
    "bundle_size_bytes"    = $zipFileInfo.Length
    "release_notes"        = $NOTES
    "released_at"          = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
}

$LOCAL_MANIFEST = Join-Path $env:TEMP "version.json"
$manifestJsonStr = $manifestObj | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($LOCAL_MANIFEST, $manifestJsonStr, [System.Text.UTF8Encoding]::new($false))

if ($USE_R2) {
    Show-Header "Mengunggah Pembaruan ke Cloudflare R2 ($OTA_DOMAIN)"
    $r2Script = Join-Path $PSScriptRoot "scripts\r2-upload.js"
    if (-not (Test-Path $r2Script)) {
        Show-Log "Error: Script r2-upload.js tidak ditemukan di $r2Script" "Red"
        exit 1
    }

    Show-Log "Mengunggah bundles/$BUNDLE_FILENAME ke Cloudflare R2..." "Cyan"
    & node $r2Script "$STAGING_ZIP" "bundles/$BUNDLE_FILENAME" "application/zip" "public, max-age=31536000, immutable"
    if ($LASTEXITCODE -ne 0) { exit 1 }

    Show-Log "Mengunggah bundles/latest.zip ke Cloudflare R2..." "Cyan"
    & node $r2Script "$STAGING_ZIP" "bundles/latest.zip" "application/zip" "public, max-age=31536000, immutable"
    if ($LASTEXITCODE -ne 0) { exit 1 }

    Show-Log "Mengunggah version.json ke Cloudflare R2 (no-cache)..." "Cyan"
    & node $r2Script "$LOCAL_MANIFEST" "version.json" "application/json; charset=utf-8" "no-cache, no-store, must-revalidate"
    if ($LASTEXITCODE -ne 0) { exit 1 }

    Remove-Item $STAGING_ZIP -Force -ErrorAction SilentlyContinue
    Remove-Item $LOCAL_MANIFEST -Force -ErrorAction SilentlyContinue
} else {
    # 6. Upload Aman via /tmp (Fail-Proof terhadap batasan Permission Linux)
    Show-Header "Mengunggah Pembaruan ke VPS OTA ($NEW_IP)"
    Show-Log "Mengunggah $BUNDLE_FILENAME ke staging /tmp/..." "Cyan"

    & scp -O -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "$STAGING_ZIP" "${NEW_USER}@${NEW_IP}:/tmp/$BUNDLE_FILENAME"
    if ($LASTEXITCODE -ne 0) {
        Show-Log "Error saat mengunggah bundle zip ke /tmp via SCP!" "Red"
        exit 1
    }

    Show-Log "Mengunggah version.json ke staging /tmp/..." "Cyan"
    & scp -O -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "$LOCAL_MANIFEST" "${NEW_USER}@${NEW_IP}:/tmp/version.json"
    if ($LASTEXITCODE -ne 0) {
        Show-Log "Error saat mengunggah version.json ke /tmp!" "Red"
        exit 1
    }

    # 7. Eksekusi Script Pemindahan & Penempatan di VPS dengan Hak Akses Sudo Otomatis
    Show-Log "Menempatkan bundle ke /var/www/absenta-ota/bundles/..." "Cyan"

    $remoteFinalizeScript = @"
#!/usr/bin/env bash
set -e

SUDO_PASS="$SUDO_PASS"

run_sudo() {
    if [ "`$EUID" -eq 0 ]; then
        "`$@"
    elif [ -n "`$SUDO_PASS" ]; then
        echo "`$SUDO_PASS" | sudo -S -E "`$@"
    else
        sudo -E "`$@"
    fi
}

# Buat direktori jika belum ada
run_sudo mkdir -p /var/www/absenta-ota/bundles /var/www/absenta-ota/releases

# Pindahkan file dari staging /tmp
run_sudo cp -f "/tmp/$BUNDLE_FILENAME" "/var/www/absenta-ota/bundles/$BUNDLE_FILENAME"
run_sudo cp -f "/tmp/$BUNDLE_FILENAME" "/var/www/absenta-ota/bundles/latest.zip"
run_sudo cp -f "/tmp/version.json" "/var/www/absenta-ota/version.json"

# Atur kepemilikan web server
run_sudo chown -R www-data:www-data /var/www/absenta-ota 2>/dev/null || true
run_sudo chmod -R 755 /var/www/absenta-ota
run_sudo chmod 644 /var/www/absenta-ota/version.json /var/www/absenta-ota/bundles/*

# Bersihkan file staging di /tmp
rm -f "/tmp/$BUNDLE_FILENAME" "/tmp/version.json"

# Pastikan Nginx terpasang dan berjalan jika belum
if ! which nginx >/dev/null 2>&1; then
    run_sudo apt-get update -y
    run_sudo apt-get install -y nginx
    run_sudo systemctl enable nginx
    run_sudo systemctl start nginx
fi
"@

    $tempDeploySh = "$env:TEMP\deploy_finalize_$PID.sh"
    [System.IO.File]::WriteAllText($tempDeploySh, ($remoteFinalizeScript -replace "`r`n", "`n"))

    & scp -O -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "$tempDeploySh" "${NEW_USER}@${NEW_IP}:/tmp/deploy_finalize.sh"
    & ssh -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" "chmod +x /tmp/deploy_finalize.sh && bash /tmp/deploy_finalize.sh && rm -f /tmp/deploy_finalize.sh"

    Remove-Item $tempDeploySh -Force -ErrorAction SilentlyContinue
    Remove-Item $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
    Remove-Item $STAGING_ZIP -Force -ErrorAction SilentlyContinue
    Remove-Item $LOCAL_MANIFEST -Force -ErrorAction SilentlyContinue
}

# 8. Selesai & Ringkasan
Show-Header "Rilis Pembaruan OTA Berhasil Dipublikasikan!"
Write-Host " Versi Rilis   : $EFFECTIVE_VERSION" -ForegroundColor Green
Write-Host " Ukuran Bundle : $zipSizeMb MB" -ForegroundColor Cyan
Write-Host " Checksum SHA  : $sha256" -ForegroundColor Gray
Write-Host " Catatan Rilis : $NOTES" -ForegroundColor Yellow
Write-Host ""
Write-Host " URL Manifest  : $($PROTOCOL)://$OTA_DOMAIN/version.json" -ForegroundColor Green
Write-Host " URL Bundle    : $DOWNLOAD_URL" -ForegroundColor Cyan
Write-Host "==========================================================================" -ForegroundColor Cyan
Write-Host "Pembaruan telah aktif di VPS OTA dan siap diunduh otomatis oleh smartphone!" -ForegroundColor Yellow
Write-Host ""

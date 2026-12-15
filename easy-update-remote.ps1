# easy-update-remote.ps1 - Skrip Update Cepat Remote (VPS Linux)
# Melakukan git pull, build backend/frontend, prisma sync, dan restart PM2 di VPS

param(
    [string]$TargetIP,
    [string]$TargetUser = "asepsuryadi",
    [string]$KeyPath,
    [string]$SudoPass,
    [string]$Project = "absenta",
    [string]$BuildMode = "remote",          # "remote" = build di VPS | "local" = build lokal | "skip" = skip build lokal (upload dist/ eksisting)
    [string]$LocalProjectPath = "",          # Path lokal Project-Server-Lisensi (auto-detect jika kosong)
    [string]$Obfuscate = "N",               # "N" = matikan pengacakan (Trial & Error) | "Y" = aktifkan pengacakan (Proteksi HKI)
    [switch]$FrontendOnly,
    [switch]$SkipBuild,
    [switch]$Silent
)

$FRONTEND_ONLY_FLAG = if ($FrontendOnly) { "true" } else { "false" }

$ErrorActionPreference = "Stop"

$LOG_DIR = Join-Path $PSScriptRoot "logs"
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
$LOG_FILE = Join-Path $LOG_DIR "quick-update-remote-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force

function Show-Log {
    param(
        [string]$Message, 
        [string]$Color = "Cyan"
    )
    $validColors = @('Black', 'DarkBlue', 'DarkGreen', 'DarkCyan', 'DarkRed', 'DarkMagenta', 'DarkYellow', 'Gray', 'DarkGray', 'Blue', 'Green', 'Cyan', 'Red', 'Magenta', 'Yellow', 'White')
    $targetColor = "Cyan"
    if ($Color -and ($validColors -contains $Color)) {
        $targetColor = $Color
    }
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message" -ForegroundColor $targetColor
}

function Show-Header {
    param([string]$Title)
    if (-not $Silent) { Clear-Host }
    Write-Host "==========================================================================" -ForegroundColor Cyan
    Write-Host "             EASY UPDATE REMOTE - QUICK VPS CODE UPDATER                  " -ForegroundColor Yellow
    Write-Host "==========================================================================" -ForegroundColor Cyan
    if ($Title) {
        Write-Host " -> $Title" -ForegroundColor Green
        Write-Host "--------------------------------------------------------------------------" -ForegroundColor Gray
    }
}

Show-Header "Persiapan Koneksi VPS Target"

if ($SkipBuild) { $BUILD_MODE = "skip" }

if ($Silent) {
    $NEW_IP = $TargetIP
    if ([string]::IsNullOrWhiteSpace($NEW_IP)) { $NEW_IP = "10.10.10.99" }
    $NEW_USER = if ([string]::IsNullOrWhiteSpace($TargetUser)) { "asepsuryadi" } else { $TargetUser }
    $NEW_KEY_SOURCE = $KeyPath
    if ([string]::IsNullOrWhiteSpace($NEW_KEY_SOURCE)) { $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "nginxonly.pem" }
    $SUDO_PASS = $SudoPass
    # Sudo password bersifat opsional — jika kosong, perintah sudo tidak akan disertakan password
    $projChoice = if ($Project -eq "licensing" -or $Project -eq "2") { "2" } elseif ($Project -eq "undangan" -or $Project -eq "3") { "3" } elseif ($Project -eq "rekber" -or $Project -eq "4") { "4" } elseif ($Project -eq "rfid-agent" -or $Project -eq "5") { "5" } else { "1" }
    $BUILD_MODE = if ($SkipBuild -or $BuildMode -eq "skip") { "skip" } elseif ($BuildMode -eq "local") { "local" } else { "remote" }
} else {
    $NEW_IP = (Read-Host "Masukkan IP VPS Target [10.10.10.163]").Trim()
    if ([string]::IsNullOrWhiteSpace($NEW_IP)) { $NEW_IP = "10.10.10.163" }
    $NEW_USER = "asepsuryadi"

    Write-Host "Pilih SSH Key untuk VPS tersebut:"
    Write-Host " 1) nginxonly.pem"
    Write-Host " 2) ls-key.pem"
    Write-Host " 3) Input path file manual..."
    $newKeyChoice = Read-Host "Pilih [1-3]"
    if ($newKeyChoice -eq "1" -or [string]::IsNullOrWhiteSpace($newKeyChoice)) { $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "nginxonly.pem" }
    elseif ($newKeyChoice -eq "2") { $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "ls-key.pem" }
    else { $NEW_KEY_SOURCE = Read-Host "Masukkan path absolut file .pem" }

    $SUDO_PASS = (Read-Host "Masukkan password sudo VPS Anda (kosongkan jika passwordless sudo)").Trim()
    # Sudo password opsional - kosongkan jika server sudah dikonfigurasi NOPASSWD
    $BUILD_MODE = "remote"
}

if (-not (Test-Path $NEW_KEY_SOURCE)) {
    Write-Host "Error: File SSH Key tidak ditemukan di '$NEW_KEY_SOURCE'" -ForegroundColor Red
    exit
}

# Set key permission for Windows SSH client (Unique per process PID to allow safe parallel multi-tab updates)
$SAFE_NEW_KEY = "$env:TEMP\new-update-key-$PID-$([System.Guid]::NewGuid().ToString().Substring(0,8)).pem"
Remove-Item $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
Get-Content -Path $NEW_KEY_SOURCE | Set-Content -Path $SAFE_NEW_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_NEW_KEY -AclObject $acl

# ---------------------------------------------------------
# PEMILIHAN PROYEK
# ---------------------------------------------------------
if (-not $Silent) {
    Show-Header "Pilih Proyek Untuk Quick Update"
    Write-Host " 1) Project Absenta (Full Stack)"
    Write-Host " 2) Server Lisensi (Licensing Server VPS)"
    Write-Host " 3) Project Undangan Digital (Multi-Event & Print Studio)"
    Write-Host " 4) Project Rekening Bersama (B-Pay Gateway & Billing)"
    Write-Host " 5) Absenta RFID Agent (Headless Linux / Mini-PC)"
    Write-Host ""
    $projChoice = Read-Host "Pilih proyek [1-5]"
}

$TARGET_SUBDIR = ""
$IS_ABSENTA = $false
$IS_SERVER_LISENSI = $false
$IS_UNDANGAN = $false
$IS_REKBER = $false
$IS_RFID_AGENT = $false

if ($projChoice -eq "2") {
    $TARGET_SUBDIR = "licensing-server"
    $IS_SERVER_LISENSI = $true
} elseif ($projChoice -eq "3") {
    $TARGET_SUBDIR = "undangan-digital"
    $IS_UNDANGAN = $true
} elseif ($projChoice -eq "4") {
    $TARGET_SUBDIR = "project-rekber"
    $IS_REKBER = $true
} elseif ($projChoice -eq "5") {
    $TARGET_SUBDIR = "absenta-rfid-agent"
    $IS_RFID_AGENT = $true
} else {
    $TARGET_SUBDIR = "project-absenta"
    $IS_ABSENTA = $true
}

# ---------------------------------------------------------
# PEMILIHAN MODE BUILD
# ---------------------------------------------------------
if (-not $Silent) {
    Show-Header "Pilih Mode Build"
    Write-Host "" 
    Write-Host " [remote] Build di VPS     - VPS yang compile TypeScript (cocok untuk VPS RAM >= 4GB)" -ForegroundColor Cyan
    Write-Host " [local]  Build di Lokal    - Kompilasi di PC ini lalu upload dist/ ke VPS (cocok untuk VPS RAM 1GB/2GB)" -ForegroundColor Green
    Write-Host " [skip]   Skip Build Lokal - Langsung upload folder dist/ eksisting via SCP (Instan 3-5 detik!)" -ForegroundColor Yellow
    Write-Host ""
    $buildChoice = (Read-Host "Pilih mode build [remote/local/skip]").Trim().ToLower()
    if ($buildChoice -eq "skip" -or $buildChoice -eq "s") {
        $BUILD_MODE = "skip"
    } elseif ($buildChoice -eq "local" -or $buildChoice -eq "l") {
        $BUILD_MODE = "local"
    } else {
        $BUILD_MODE = "remote"
    }
    Write-Host ""
    Write-Host "Mode build dipilih: $($BUILD_MODE.ToUpper())" -ForegroundColor Yellow
}

function Run-RemoteScript {
    param([string]$ScriptContent, [string]$KeyPath, [string]$TargetUser, [string]$TargetIP)
    $tempScript = "$env:TEMP\remote_script.sh"
    $ScriptContent = $ScriptContent -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($tempScript, $ScriptContent)
    
    $minioLocalScript = Join-Path $PSScriptRoot "setup-minio.sh"
    if (Test-Path $minioLocalScript) {
        & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$minioLocalScript" "${TargetUser}@${TargetIP}:/tmp/setup-minio.sh"
    }

    $coturnLocalScript = Join-Path $PSScriptRoot "setup-coturn.sh"
    if (Test-Path $coturnLocalScript) {
        & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$coturnLocalScript" "${TargetUser}@${TargetIP}:/tmp/setup-coturn.sh"
    }

    & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$tempScript" "${TargetUser}@${TargetIP}:/tmp/remote_script.sh" 2>&1 | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -ne 0) { throw "Gagal menyalin script ke VPS menggunakan SCP." }
    
    $oldEAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & ssh -i "$KeyPath" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/remote_script.sh" 2>&1 | ForEach-Object {
            $line = $_.ToString()
            if ($line -notmatch "\[sudo\] password for") {
                Write-Host $line
            }
        }
    } finally {
        $ErrorActionPreference = $oldEAP
    }
    if ($LASTEXITCODE -ne 0) { throw "Eksekusi script remote gagal." }
}

Show-Header "Melakukan Quick Update Remote via SSH"
Show-Log "Menghubungkan ke VPS ($NEW_IP)..." "Yellow"

$updateScript = ""

if ($IS_ABSENTA) {
    $updateScript = @"
set -e
echo "==== Memulai Update Cepat Proyek Absenta ===="
cd /var/www/$TARGET_SUBDIR

# Pastikan WireGuard terpasang (jika belum ada)
if ! command -v wg-quick &> /dev/null; then
    echo "WireGuard/openresolv tidak terdeteksi. Menginstal via apt..."
    echo '$SUDO_PASS' | sudo -S apt-get update -y
    echo '$SUDO_PASS' | sudo -S apt-get install -y wireguard openresolv
    echo '$SUDO_PASS' | sudo -S sysctl -w net.ipv4.ip_forward=1
    echo "net.ipv4.ip_forward=1" | sudo tee -a /etc/sysctl.conf
    echo "Mengonfigurasi passwordless sudo untuk WireGuard..."
    echo "$NEW_USER ALL=(ALL) NOPASSWD: /usr/bin/wg-quick, /usr/bin/wg, /usr/sbin/wg-quick, /usr/sbin/wg" > /tmp/90-wireguard
    echo '$SUDO_PASS' | sudo -S cp /tmp/90-wireguard /etc/sudoers.d/90-wireguard
    echo '$SUDO_PASS' | sudo -S chown root:root /etc/sudoers.d/90-wireguard
    echo '$SUDO_PASS' | sudo -S chmod 440 /etc/sudoers.d/90-wireguard
    rm -f /tmp/90-wireguard
fi

# Biarkan Caddy tetap melayani website lain (Zero-Downtime Multi-App)
echo "Caddy tetap aktif melayani trafik selama proses build..."

if [ "$FRONTEND_ONLY_FLAG" = "true" ]; then
    echo "🎨 FRONTEND ONLY (SAFE STAGING MODE): Build terisolasi tanpa menyentuh produksi terlebih dahulu..."
    PROD_DIR="/var/www/$TARGET_SUBDIR"
    STAGING_DIR="/var/www/${TARGET_SUBDIR}-staging"

    if [ ! -d "`$STAGING_DIR/.git" ]; then
        GIT_URL=`$(git -C "`$PROD_DIR" remote get-url origin 2>/dev/null || echo "")
        if [ -n "`$GIT_URL" ]; then
            echo "📦 Menyiapkan direktori staging terisolasi di `$STAGING_DIR..."
            echo '$SUDO_PASS' | sudo -S mkdir -p "`$STAGING_DIR"
            echo '$SUDO_PASS' | sudo -S chown -R ${NEW_USER}:${NEW_USER} "`$STAGING_DIR"
            git clone "`$GIT_URL" "`$STAGING_DIR"
        fi
    fi

    if [ -d "`$STAGING_DIR/.git" ]; then
        echo "🔍 Menarik kode terbaru di Staging (`$STAGING_DIR)..."
        cd "`$STAGING_DIR"
        STG_OLD_COMMIT=`$(git rev-parse HEAD 2>/dev/null || echo "")
        git fetch origin main
        STG_CHANGED=""
        if [ -n "`$STG_OLD_COMMIT" ]; then
            STG_CHANGED=`$(git diff --name-only `$STG_OLD_COMMIT origin/main 2>/dev/null || echo "")
        fi
        git reset --hard origin/main

        cd "`$STAGING_DIR/absenta_frontend"
        if [ ! -e "node_modules" ] && [ -d "`$PROD_DIR/absenta_frontend/node_modules" ]; then
            echo "⚡ Menautkan node_modules dari produksi untuk kecepatan staging..."
            ln -sfn "`$PROD_DIR/absenta_frontend/node_modules" "`$STAGING_DIR/absenta_frontend/node_modules"
        fi
        HAS_FE_PKG=`$(echo "`$STG_CHANGED" | grep -E '^absenta_frontend/package' || echo "")
        if [ -n "`$HAS_FE_PKG" ] || [ ! -d "`$STAGING_DIR/absenta_frontend/node_modules" ]; then
            echo "📦 Memperbarui npm packages frontend di Staging..."
            npm install
        else
            echo "⏩ SMART INSTALL: Melewati npm install Frontend (package.json tidak berubah)."
        fi

        echo "🛠️ Mem-build Frontend di Staging terisolasi (npm run build)..."
        npm run build
        echo "✅ STAGING FRONTEND BUILD LULUS 100%! Menerapkan ke produksi secara atomik..."

        cd "`$PROD_DIR"
        git fetch origin main
        git reset --hard origin/main
        rm -rf "`$PROD_DIR/absenta_frontend/dist_new" "`$PROD_DIR/absenta_frontend/dist_old"
        cp -a "`$STAGING_DIR/absenta_frontend/dist" "`$PROD_DIR/absenta_frontend/dist_new"
        [ -d "`$PROD_DIR/absenta_frontend/dist" ] && mv "`$PROD_DIR/absenta_frontend/dist" "`$PROD_DIR/absenta_frontend/dist_old"
        mv "`$PROD_DIR/absenta_frontend/dist_new" "`$PROD_DIR/absenta_frontend/dist"
        rm -rf "`$PROD_DIR/absenta_frontend/dist_old"
    else
        echo "⚠️ Staging git belum tersedia, fallback build atomik di produksi..."
        cd "`$PROD_DIR"
        OLD_COMMIT=`$(git rev-parse HEAD 2>/dev/null)
        git fetch origin main
        CHANGED_FILES=`$(git diff --name-only `$OLD_COMMIT origin/main 2>/dev/null || echo "")
        git reset --hard origin/main
        cd absenta_frontend
        npm run build
        cd ..
    fi

    echo "🔄 Me-reload Frontend PM2..."
    pm2 reload absenta-web:5175 2>/dev/null || pm2 reload absenta-frontend 2>/dev/null || pm2 reload ecosystem.config.js --only absenta-frontend 2>/dev/null || pm2 reload all
    echo "============================================="
    echo "   QUICK UPDATE FRONTEND ONLY SELESAI!       "
    echo "============================================="
    exit 0
fi

OLD_COMMIT=`$(git rev-parse HEAD 2>/dev/null)

echo "Menarik kode terbaru dari branch main..."
git fetch origin main

CHANGED_FILES=""
if [ -n "`$OLD_COMMIT" ]; then
    CHANGED_FILES=`$(git diff --name-only `$OLD_COMMIT origin/main 2>/dev/null)
fi

git reset --hard origin/main

# Tentukan komponen yang perlu di-build berdasarkan file yang berubah
DO_BUILD_BACKEND=true
DO_BUILD_FRONTEND=true
DO_NPM_INSTALL_BACKEND=true
DO_NPM_INSTALL_FRONTEND=true
DO_DB_SEED=true

if [ -n "`$OLD_COMMIT" ] && [ -n "`$CHANGED_FILES" ]; then
    HAS_BACKEND=`$(echo "`$CHANGED_FILES" | grep -E '^absenta_backend/' || echo "")
    HAS_FRONTEND=`$(echo "`$CHANGED_FILES" | grep -E '^absenta_frontend/' || echo "")
    HAS_DB_SCHEMA=`$(echo "`$CHANGED_FILES" | grep -E '^absenta_backend/(prisma/|src/database/seeds/)' || echo "")
    HAS_BACKEND_PKG=`$(echo "`$CHANGED_FILES" | grep -E '^absenta_backend/package' || echo "")
    HAS_FRONTEND_PKG=`$(echo "`$CHANGED_FILES" | grep -E '^absenta_frontend/package' || echo "")

    if [ -n "`$HAS_BACKEND" ] && [ -z "`$HAS_FRONTEND" ]; then
        echo "⚡ SMART BUILD: Perubahan HANYA pada Backend. Melewati build Frontend!"
        DO_BUILD_FRONTEND=false
    elif [ -z "`$HAS_BACKEND" ] && [ -n "`$HAS_FRONTEND" ]; then
        echo "⚡ SMART BUILD: Perubahan HANYA pada Frontend. Melewati build Backend!"
        DO_BUILD_BACKEND=false
    elif [ -z "`$HAS_BACKEND" ] && [ -z "`$HAS_FRONTEND" ]; then
        echo "⚡ SMART BUILD: Tidak ada perubahan kode pada Backend & Frontend."
        DO_BUILD_BACKEND=false
        DO_BUILD_FRONTEND=false
    fi

    if [ -z "`$HAS_DB_SCHEMA" ]; then
        echo "⏩ SMART SEED: Seeder tidak berubah. Melewati proses seeding data!"
        DO_DB_SEED=false
    fi

    if [ -z "`$HAS_BACKEND_PKG" ]; then
        DO_NPM_INSTALL_BACKEND=false
    fi

    if [ -z "`$HAS_FRONTEND_PKG" ]; then
        DO_NPM_INSTALL_FRONTEND=false
    fi
fi

# Deteksi Role Cluster Node dari absenta_backend/.env (primary vs secondary)
CURRENT_CLUSTER_ROLE=`$(grep "^CLUSTER_NODE_ROLE=" absenta_backend/.env 2>/dev/null | cut -d'=' -f2- | tr -d '\"'\'' ' || echo "primary")
if [ -z "`$CURRENT_CLUSTER_ROLE" ]; then
    CURRENT_CLUSTER_ROLE="primary"
fi
echo "🧩 Cluster Node Role terdeteksi: `$CURRENT_CLUSTER_ROLE"

if [ "`$CURRENT_CLUSTER_ROLE" = "secondary" ] || [ "`$CURRENT_CLUSTER_ROLE" = "api-only" ]; then
    echo "⚡ SECONDARY API WORKER NODE: Melewati instalasi MinIO/Coturn lokal, DB Seed, dan Build Frontend!"
    DO_BUILD_FRONTEND=false
    DO_DB_SEED=false
else
    # Ensure MinIO S3 Storage Server is installed & running on Primary Node (Idempotent Guard)
    if command -v minio >/dev/null 2>&1 && [ -f /usr/local/bin/minio ] && systemctl is-active --quiet minio 2>/dev/null; then
        echo "✓ MinIO Self-Hosted S3 Storage Server sudah terpasang dan aktif (Idempotent: Skip setup)."
    else
        if [ -f /tmp/setup-minio.sh ]; then
            echo "Memeriksa & mengaktifkan MinIO Self-Hosted S3 Storage Server..."
            chmod +x /tmp/setup-minio.sh
            echo '$SUDO_PASS' | sudo -S bash /tmp/setup-minio.sh || true
        elif [ -f /var/www/$TARGET_SUBDIR/deployer/setup-minio.sh ]; then
            echo "Memeriksa & mengaktifkan MinIO Self-Hosted S3 Storage Server..."
            chmod +x /var/www/$TARGET_SUBDIR/deployer/setup-minio.sh || true
            echo '$SUDO_PASS' | sudo -S bash /var/www/$TARGET_SUBDIR/deployer/setup-minio.sh || true
        fi
    fi

    # Ensure Coturn WebRTC STUN/TURN Relay Server is installed & running on Primary Node (Idempotent Guard)
    if command -v turnserver >/dev/null 2>&1 && [ -f /etc/turnserver.conf ] && systemctl is-active --quiet coturn 2>/dev/null; then
        echo "✓ Coturn WebRTC STUN/TURN Relay Server sudah terpasang dan aktif (Idempotent: Skip setup)."
    else
        if [ -f /tmp/setup-coturn.sh ]; then
            echo "Memeriksa & mengaktifkan Coturn WebRTC STUN/TURN Relay Server..."
            chmod +x /tmp/setup-coturn.sh
            echo '$SUDO_PASS' | sudo -S bash /tmp/setup-coturn.sh || true
        elif [ -f /var/www/$TARGET_SUBDIR/deployer/setup-coturn.sh ]; then
            echo "Memeriksa & mengaktifkan Coturn WebRTC STUN/TURN Relay Server..."
            chmod +x /var/www/$TARGET_SUBDIR/deployer/setup-coturn.sh || true
            echo '$SUDO_PASS' | sudo -S bash /var/www/$TARGET_SUBDIR/deployer/setup-coturn.sh || true
        fi
    fi
fi

# Ensure Backend .env has Coturn TURN variables
if [ -f absenta_backend/.env ]; then
    if [ -f /etc/turnserver.conf ]; then
        COTURN_SECRET=`$(grep "^static-auth-secret=" /etc/turnserver.conf 2>/dev/null | cut -d'=' -f2 | tr -d ' ' || echo "")
        COTURN_REALM=`$(grep "^realm=" /etc/turnserver.conf 2>/dev/null | cut -d'=' -f2 | tr -d ' ' || echo "")
        PUBLIC_IP=`$(curl -s4 https://api.ipify.org || hostname -I | awk '{print `$1}')
        
        if grep -q "^COTURN_ENABLED=" absenta_backend/.env; then
            sed -i "s|^COTURN_ENABLED=.*|COTURN_ENABLED=true|g" absenta_backend/.env
        else
            echo "COTURN_ENABLED=true" >> absenta_backend/.env
        fi
        
        if grep -q "^COTURN_PORT=" absenta_backend/.env; then
            sed -i "s|^COTURN_PORT=.*|COTURN_PORT=3478|g" absenta_backend/.env
        else
            echo "COTURN_PORT=3478" >> absenta_backend/.env
        fi

        if [ -n "`$COTURN_SECRET" ]; then
            if grep -q "^COTURN_SECRET=" absenta_backend/.env; then
                sed -i "s|^COTURN_SECRET=.*|COTURN_SECRET=`$COTURN_SECRET|g" absenta_backend/.env
            else
                echo "COTURN_SECRET=`$COTURN_SECRET" >> absenta_backend/.env
            fi
        fi

        if [ -n "`$PUBLIC_IP" ]; then
            if grep -q "^COTURN_DOMAIN=" absenta_backend/.env; then
                sed -i "s|^COTURN_DOMAIN=.*|COTURN_DOMAIN=`$PUBLIC_IP|g" absenta_backend/.env
            else
                echo "COTURN_DOMAIN=`$PUBLIC_IP" >> absenta_backend/.env
            fi
        fi
    fi
fi

# Ensure Backend .env has S3 Storage variables
if [ -f absenta_backend/.env ]; then
    if grep -q "^STORAGE_DRIVER=" absenta_backend/.env; then
        sed -i "s|^STORAGE_DRIVER=.*|STORAGE_DRIVER=s3|g" absenta_backend/.env
    else
        echo "STORAGE_DRIVER=s3" >> absenta_backend/.env
    fi
    if grep -q "^S3_BUCKET=" absenta_backend/.env; then
        sed -i "s|^S3_BUCKET=.*|S3_BUCKET=absenta-storage|g" absenta_backend/.env
    else
        echo "S3_BUCKET=absenta-storage" >> absenta_backend/.env
    fi
    if ! grep -q "^S3_ENDPOINT=" absenta_backend/.env; then
        echo "S3_ENDPOINT=http://127.0.0.1:9000" >> absenta_backend/.env
    fi
    if grep -q "^S3_ACCESS_KEY=" absenta_backend/.env; then
        sed -i "s|^S3_ACCESS_KEY=.*|S3_ACCESS_KEY=minioadmin|g" absenta_backend/.env
    else
        echo "S3_ACCESS_KEY=minioadmin" >> absenta_backend/.env
    fi
    if grep -q "^S3_SECRET_KEY=" absenta_backend/.env; then
        sed -i "s|^S3_SECRET_KEY=.*|S3_SECRET_KEY=minioadmin|g" absenta_backend/.env
    else
        echo "S3_SECRET_KEY=minioadmin" >> absenta_backend/.env
    fi
    if grep -q "^S3_FORCE_PATH_STYLE=" absenta_backend/.env; then
        sed -i "s|^S3_FORCE_PATH_STYLE=.*|S3_FORCE_PATH_STYLE=true|g" absenta_backend/.env
    else
        echo "S3_FORCE_PATH_STYLE=true" >> absenta_backend/.env
    fi

    # Ensure Backend .env has DEFAULT_TIMEZONE variable (Timezone-Aware Engine)
    if ! grep -q "^DEFAULT_TIMEZONE=" absenta_backend/.env; then
        echo "Menambahkan DEFAULT_TIMEZONE=Asia/Jakarta ke .env..."
        echo "DEFAULT_TIMEZONE=Asia/Jakarta" >> absenta_backend/.env
    fi

    # Pastikan JWT_SECRET terisi minimal 32 karakter (Production Hardened)
    EXISTING_JWT=`$(grep "^JWT_SECRET=" absenta_backend/.env 2>/dev/null | cut -d'=' -f2- | tr -d ' ' || true)
    if [ -z "`$EXISTING_JWT" ] || [ `$(echo -n "`$EXISTING_JWT" | wc -c) -lt 32 ] || [ "`$EXISTING_JWT" = "your-super-secret-jwt-key-here" ]; then
        echo "Membuat JWT_SECRET aman baru (64 hex characters)..."
        SECURE_JWT=`$(openssl rand -hex 32)
        if grep -q "^JWT_SECRET=" absenta_backend/.env; then
            sed -i "s|^JWT_SECRET=.*|JWT_SECRET=`$SECURE_JWT|g" absenta_backend/.env
        else
            echo "JWT_SECRET=`$SECURE_JWT" >> absenta_backend/.env
        fi
    fi
fi

# 1. Update Backend
if [ "`$DO_BUILD_BACKEND" = true ]; then
    echo "Memproses & Mem-build Backend..."
    cd absenta_backend
    if [ "`$DO_NPM_INSTALL_BACKEND" = true ]; then
        echo "📦 Memperbarui npm packages backend..."
        export REDISMS_DISABLE_POSTINSTALL=1
        export PUPPETEER_SKIP_DOWNLOAD=true
        npm install --no-audit
    else
        echo "⏩ SMART INSTALL: Melewati npm install Backend (package.json tidak berubah)."
    fi
    
    npx prisma generate

    # Prisma DB Push selalu dijalankan bersamaan dengan prisma generate agar skema PostgreSQL
    # selalu 100% sinkron dengan Prisma Client (idempoten & hanya memakan waktu ~300ms)
    echo "🗄️ Sinkronisasi skema Prisma ke database produksi..."
    npx prisma db push --accept-data-loss --skip-generate || echo "⚠️ Prisma DB push dilewati atau gagal."

    if [ "`$DO_DB_SEED" = true ]; then
        echo "🌱 Memperbarui seeder database..."
        npx prisma db seed || echo "Prisma db seed dilewati atau gagal."
        echo "🌐 Memicu sinkronisasi data wilayah Indonesia di latar belakang..."
        nohup npx ts-node -r tsconfig-paths/register src/scripts/seed_full_wilayah.ts > /tmp/seed_wilayah.log 2>&1 &
    else
        echo "⏩ SMART SEED: Melewati data seeding (seeder tidak berubah)."
    fi

    # Auto-sync Coturn relay config into .env jika terpasang di VPS
    if [ -f /etc/turnserver.conf ]; then
        echo "📡 Mendeteksi Coturn Server di VPS -> Sinkronisasi konfigurasi ICE..."
        C_SECRET=`$(grep "^static-auth-secret=" /etc/turnserver.conf 2>/dev/null | cut -d'=' -f2 | tr -d ' ' || true)
        C_EXT_IP=`$(grep "^external-ip=" /etc/turnserver.conf 2>/dev/null | cut -d'=' -f2 | cut -d'/' -f1 | tr -d ' ' || true)
        if [ -n "`$C_SECRET" ]; then
            grep -q "^COTURN_ENABLED=" .env && sed -i "s|^COTURN_ENABLED=.*|COTURN_ENABLED=true|g" .env || echo "COTURN_ENABLED=true" >> .env
            [ -n "`$C_EXT_IP" ] && (grep -q "^COTURN_DOMAIN=" .env && sed -i "s|^COTURN_DOMAIN=.*|COTURN_DOMAIN=`$C_EXT_IP|g" .env || echo "COTURN_DOMAIN=`$C_EXT_IP" >> .env)
            grep -q "^COTURN_SECRET=" .env && sed -i "s|^COTURN_SECRET=.*|COTURN_SECRET=`$C_SECRET|g" .env || echo "COTURN_SECRET=`$C_SECRET" >> .env
            grep -q "^COTURN_PORT=" .env && sed -i "s|^COTURN_PORT=.*|COTURN_PORT=3478|g" .env || echo "COTURN_PORT=3478" >> .env
        fi
    fi

    npm run build
    cd ..
else
    echo "⏩ SMART BUILD: Melewati build Backend (Tidak ada perubahan)."
fi

# 2. Update Frontend
if [ "`$DO_BUILD_FRONTEND" = true ]; then
    echo "Memproses & Mem-build Frontend..."
    cd absenta_frontend
    if [ "`$DO_NPM_INSTALL_FRONTEND" = true ]; then
        echo "📦 Memperbarui npm packages frontend..."
        npm install
    else
        echo "⏩ SMART INSTALL: Melewati npm install Frontend (package.json tidak berubah)."
    fi
    npm run build
    cd ..
else
    echo "⏩ SMART BUILD: Melewati build Frontend (Tidak ada perubahan)."
fi

# 3. Reload PM2
echo "Memuat ulang layanan PM2..."
pm2 reload ecosystem.config.js --update-env || pm2 start ecosystem.config.js --update-env || pm2 reload all
pm2 save

# 3b. Verifikasi & Kunci Enterprise Tuning Redis (CBT High-Concurrency & BullMQ Guard)
echo "🔒 Mengunci Enterprise Tuning Redis (4GB, noeviction)..."
redis-cli config set maxmemory 4gb 2>/dev/null || true
redis-cli config set maxmemory-policy noeviction 2>/dev/null || true
redis-cli config rewrite 2>/dev/null || true
echo "✅ Redis Enterprise Tuning Terkunci (maxmemory: 4GB, policy: noeviction)."

# Pastikan PM2 terdaftar di systemd startup (agar tetap jalan setelah reboot)
echo "Memastikan PM2 startup systemd terdaftar..."
echo '$SUDO_PASS' | sudo -S env PATH=\${PATH}:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u $NEW_USER --hp /home/$NEW_USER 2>/dev/null || \
echo '$SUDO_PASS' | sudo -S env PATH=\${PATH}:/usr/local/bin pm2 startup systemd -u $NEW_USER --hp /home/$NEW_USER 2>/dev/null || true
pm2 save

# 3c. Pastikan Staging Sandbox & deploy-safe.sh terpasang
if [ "$IS_ABSENTA" = true ]; then
    if [ ! -d "/var/www/$TARGET_SUBDIR-staging" ]; then
        echo "Menginisialisasi Staging Sandbox /var/www/$TARGET_SUBDIR-staging..."
        git clone /var/www/$TARGET_SUBDIR /var/www/$TARGET_SUBDIR-staging 2>/dev/null || true
        if [ -d "/var/www/$TARGET_SUBDIR-staging" ]; then
            cd /var/www/$TARGET_SUBDIR-staging
            ln -sfn /var/www/$TARGET_SUBDIR/absenta_frontend/node_modules absenta_frontend/node_modules 2>/dev/null || true
            ln -sfn /var/www/$TARGET_SUBDIR/absenta_backend/node_modules absenta_backend/node_modules 2>/dev/null || true
            cp /var/www/$TARGET_SUBDIR/absenta_frontend/.env* absenta_frontend/ 2>/dev/null || true
            cp /var/www/$TARGET_SUBDIR/absenta_backend/.env* absenta_backend/ 2>/dev/null || true
            cd /var/www/$TARGET_SUBDIR
        fi
    fi
    if [ -f "/var/www/$TARGET_SUBDIR/scripts/deploy-safe.sh" ] && [ ! -f "/var/www/deploy-safe.sh" ]; then
        cp /var/www/$TARGET_SUBDIR/scripts/deploy-safe.sh /var/www/deploy-safe.sh 2>/dev/null || true
        chmod +x /var/www/deploy-safe.sh 2>/dev/null || true
    fi
fi

# ─── TUNNEL & SERVICE WATCHDOG (Auto-Recovery) ───────────────────────────────
echo "Memasang/memperbarui Absenta Tunnel Watchdog..."

cat > /tmp/absenta-tunnel-watchdog.sh << 'WATCHDOG'
#!/bin/bash
# Absenta Tunnel Watchdog - Monitor WireGuard & PM2 & Caddy setiap 30 detik
LOG_FILE="/var/log/absenta-tunnel-watchdog.log"
MAX_LOG_SIZE=5242880
ET_PEER_IP="10.0.0.1"
STALE_HANDSHAKE_SECS=180

log() {
  [ -f "`$LOG_FILE" ] && [ "`$(stat -c%s "`$LOG_FILE" 2>/dev/null || echo 0)" -gt `$MAX_LOG_SIZE ] && { mv "`$LOG_FILE" "`${LOG_FILE}.1"; touch "`$LOG_FILE"; }
  echo "[`$(date '+%Y-%m-%d %H:%M:%S')] `$1" >> "`$LOG_FILE"
}

check_wireguard() {
  # Multi-Tunnel Coexistence: Auto-sanitize legacy /24 netmask -> /32 host mask
  sed -i 's/Address = \(10\.[0-9]\+\.[0-9]\+\.[0-9]\+\)\/24/Address = \1\/32/g' /etc/wireguard/et-*.conf 2>/dev/null || true
  sed -i 's/AllowedIPs = 10\.0\.0\.0\/24/AllowedIPs = 10.0.0.1\/32/g' /etc/wireguard/et-*.conf 2>/dev/null || true

  # Smart DB-Aware Query via Node.js CLI Script
  DB_STATUS_JSON=""
  if [ -f "/var/www/project-absenta/absenta_backend/dist/scripts/watchdog-sync.js" ]; then
    NODE_BIN_DIR=`$(ls -d /home/*/.nvm/versions/node/* 2>/dev/null | tail -n 1)/bin
    DB_STATUS_JSON=`$(cd /var/www/project-absenta/absenta_backend && export PATH=`$PATH:/usr/bin:/usr/local/bin:`$NODE_BIN_DIR; node dist/scripts/watchdog-sync.js 2>/dev/null || echo "")
  fi

  CONF_FILES=`$(ls /var/www/project-absenta/tunnels/*.conf /etc/wireguard/*.conf 2>/dev/null || true)
  for cfile in `$CONF_FILES; do
    [ -f "`$cfile" ] || continue
    bname=`$(basename "`$cfile")
    iface="`${bname%.conf}"
    slug="`${iface#et-}"

    if [ "`$cfile" != "/etc/wireguard/`$bname" ]; then
      # Gunakan symlink (ln -sf) bukan cp -f agar /etc/wireguard/ selalu menunjuk ke
      # sumber kebenaran di tunnels/ dan tidak menjadi salinan fisik yang bisa beda isi
      ln -sf "`$cfile" "/etc/wireguard/`$bname" 2>/dev/null || cp -f "`$cfile" "/etc/wireguard/`$bname" 2>/dev/null || true
      chmod 600 "/etc/wireguard/`$bname" 2>/dev/null || true
    fi

    # Cek apakah status di DB sengaja 'inactive' / 'expired'
    IS_INACTIVE=0
    if [ -n "`$DB_STATUS_JSON" ]; then
      if echo "`$DB_STATUS_JSON" | grep -q "\"`$slug\":\"inactive\"" || echo "`$DB_STATUS_JSON" | grep -q "\"`$slug\":\"expired\""; then
        IS_INACTIVE=1
      fi
    fi

    if [ "`$IS_INACTIVE" -eq 1 ]; then
      # User sengaja menonaktifkan di UI -> Pastikan interface DOWN di kernel Linux
      if ip link show "`$iface" 2>/dev/null | grep -q "UP"; then
        log "⏸️ User menonaktifkan `$iface di DB -> Mematikan interface Linux Kernel..."
        wg-quick down "`$iface" 2>/dev/null || true
        systemctl disable "wg-quick@`$iface" 2>/dev/null || true
      fi
    else
      # User mengaktifkan di DB -> Pastikan interface UP dan auto-recover jika terputus
      systemctl is-enabled "wg-quick@`$iface" &>/dev/null || systemctl enable "wg-quick@`$iface" 2>/dev/null || true
      if ! ip link show "`$iface" 2>/dev/null | grep -q "UP"; then
        log "⚠️  WireGuard `$iface DOWN - mencoba restore..."
        wg-quick up "`$iface" 2>/dev/null || systemctl restart "wg-quick@`$iface" 2>/dev/null || true
        sleep 3
        if ip link show "`$iface" 2>/dev/null | grep -q "UP"; then
          log "✅ WireGuard `$iface UP kembali"
        else
          log "❌ WireGuard `$iface gagal UP"
        fi
      else
        LAST_HS=`$(wg show "`$iface" latest-handshakes 2>/dev/null | awk '{print `$2}' | head -1)
        if [ -n "`$LAST_HS" ] && [ "`$LAST_HS" != "0" ]; then
          DIFF=`$(( `$(date +%s) - LAST_HS ))
          if [ "`$DIFF" -gt "`$STALE_HANDSHAKE_SECS" ]; then
            log "⚠️  WireGuard `$iface stale `${DIFF}s - reconnect..."
            ping -c 3 -W 5 "`$ET_PEER_IP" &>/dev/null || true
            sleep 5
            log "🔄 WireGuard reconnect"
          fi
        fi
      fi
    fi
  done
}

check_pm2() {
  if ! pgrep -f "pm2" &>/dev/null; then
    log "⚠️  PM2 tidak berjalan - mencoba resurrect..."
    su - $NEW_USER -c "pm2 resurrect" 2>/dev/null || su - asep -c "pm2 resurrect" 2>/dev/null || su - asepsuryadi -c "pm2 resurrect" 2>/dev/null || true
    sleep 5
    pgrep -f "pm2" &>/dev/null && log "✅ PM2 di-resurrect" || log "❌ PM2 gagal resurrect"
  fi
}

check_caddy() {
  if ! systemctl is-active --quiet caddy 2>/dev/null; then
    log "⚠️  Caddy DOWN - restart..."
    systemctl restart caddy 2>/dev/null
    sleep 3
    systemctl is-active --quiet caddy && log "✅ Caddy restart sukses" || log "❌ Caddy gagal restart"
  fi
}

check_coturn() {
  if [ -f /etc/turnserver.conf ]; then
    if ! systemctl is-active --quiet coturn 2>/dev/null; then
      log "⚠️  Coturn TURN Server DOWN - restart..."
      systemctl restart coturn 2>/dev/null || true
      sleep 2
      systemctl is-active --quiet coturn && log "✅ Coturn restart sukses" || log "❌ Coturn gagal restart"
    fi
  fi
}

COUNTER_FILE="/tmp/absenta-watchdog-counter"
COUNTER=`$(cat "`$COUNTER_FILE" 2>/dev/null || echo 0)
COUNTER=`$((COUNTER + 1))
echo "`$COUNTER" > "`$COUNTER_FILE"
if [ "`$COUNTER" -ge 10 ]; then
  echo "0" > "`$COUNTER_FILE"
  WG_STATUS=`$(ip link show type wireguard 2>/dev/null | grep -q "UP" && echo "UP" || echo "DOWN")
  log "📊 STATUS: WG=`$WG_STATUS, Caddy=`$(systemctl is-active caddy 2>/dev/null), PM2=`$(pgrep -f pm2 &>/dev/null && echo running || echo dead)"
fi

check_wireguard
check_pm2
check_caddy
check_coturn
WATCHDOG

echo '$SUDO_PASS' | sudo -S cp /tmp/absenta-tunnel-watchdog.sh /usr/local/bin/absenta-tunnel-watchdog.sh
echo '$SUDO_PASS' | sudo -S chmod +x /usr/local/bin/absenta-tunnel-watchdog.sh

# Buat systemd service unit untuk watchdog
cat > /tmp/absenta-tunnel-watchdog.service << 'EOF'
[Unit]
Description=Absenta Tunnel & Service Watchdog
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/bin/absenta-tunnel-watchdog.sh
User=root
EOF

# Buat systemd timer (setiap 30 detik)
cat > /tmp/absenta-tunnel-watchdog.timer << 'EOF'
[Unit]
Description=Run Absenta Tunnel Watchdog every 30 seconds
Requires=absenta-tunnel-watchdog.service
[Timer]
OnBootSec=30s
OnUnitActiveSec=30s
AccuracySec=5s
Persistent=true
[Install]
WantedBy=timers.target
EOF

echo '$SUDO_PASS' | sudo -S cp /tmp/absenta-tunnel-watchdog.service /etc/systemd/system/absenta-tunnel-watchdog.service
echo '$SUDO_PASS' | sudo -S cp /tmp/absenta-tunnel-watchdog.timer /etc/systemd/system/absenta-tunnel-watchdog.timer
echo '$SUDO_PASS' | sudo -S systemctl daemon-reload
echo '$SUDO_PASS' | sudo -S systemctl enable absenta-tunnel-watchdog.timer
echo '$SUDO_PASS' | sudo -S systemctl restart absenta-tunnel-watchdog.timer

# Hardening Caddy restart policy
echo '$SUDO_PASS' | sudo -S mkdir -p /etc/systemd/system/caddy.service.d
cat > /tmp/caddy-restart-override.conf << 'EOF'
[Service]
Restart=always
RestartSec=10
StartLimitIntervalSec=120
StartLimitBurst=10
EOF
echo '$SUDO_PASS' | sudo -S cp /tmp/caddy-restart-override.conf /etc/systemd/system/caddy.service.d/restart-override.conf
echo '$SUDO_PASS' | sudo -S systemctl daemon-reload

echo "✅ Watchdog terpasang & aktif (monitor setiap 30 detik)"
# ─────────────────────────────────────────────────────────────────────────────

# Muat ulang konfigurasi Caddy secara graceful
echo "Memuat ulang Caddy..."
echo '$SUDO_PASS' | sudo -S systemctl reload caddy 2>/dev/null || echo '$SUDO_PASS' | sudo -S systemctl restart caddy 2>/dev/null || true

echo "============================================="
echo "   QUICK UPDATE ABSENTA VPS SELESAI SUKSES!  "
echo "============================================="
"@
} elseif ($IS_UNDANGAN) {
    $updateScript = @"
set -e
echo "==== Memulai Update Cepat Project Undangan Digital ===="
cd /var/www/$TARGET_SUBDIR

SUDO_PASS_VAL='$SUDO_PASS'
run_sudo() {
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S "`$@" 2>/dev/null || sudo "`$@" 2>/dev/null || true
    else
        sudo "`$@" 2>/dev/null || true
    fi
}

run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
export DEBIAN_FRONTEND=noninteractive

# Pastikan WireGuard & passwordless sudo terkonfigurasi untuk Easy-Tunnel
if ! command -v wg-quick &> /dev/null || [ ! -f /etc/sudoers.d/99-easy-tunnel-undangan ]; then
    echo "WireGuard/sudoers belum lengkap. Memasang WireGuard & sudoers..."
    run_sudo apt-get update -y
    run_sudo apt-get install -y wireguard wireguard-tools openresolv
    run_sudo sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
    echo "net.ipv4.ip_forward=1" | run_sudo tee -a /etc/sysctl.conf >/dev/null || true
    echo "${NEW_USER} ALL=(ALL) NOPASSWD: /usr/bin/wg-quick, /usr/bin/wg, /usr/sbin/wg-quick, /usr/sbin/wg, /usr/bin/ip, /usr/sbin/ip, /usr/bin/systemctl, /usr/bin/ln, /usr/bin/rm, /usr/bin/chmod, /usr/bin/apt-get, /usr/bin/dpkg" > /tmp/99-easy-tunnel-undangan
    run_sudo cp /tmp/99-easy-tunnel-undangan /etc/sudoers.d/99-easy-tunnel-undangan
    run_sudo chown root:root /etc/sudoers.d/99-easy-tunnel-undangan
    run_sudo chmod 0440 /etc/sudoers.d/99-easy-tunnel-undangan
    rm -f /tmp/99-easy-tunnel-undangan
fi

echo "Caddy tetap aktif melayani trafik selama proses build..."

OLD_COMMIT=`$(git rev-parse HEAD 2>/dev/null || echo "")

echo "Menarik kode terbaru dari branch aktif..."
git fetch origin --quiet
if git rev-parse --verify origin/master &>/dev/null; then
    git reset --hard origin/master
elif git rev-parse --verify origin/main &>/dev/null; then
    git reset --hard origin/main
fi

echo "📦 Memperbarui dependensi Backend..."
cd /var/www/$TARGET_SUBDIR/backend
if [ ! -f .env ]; then
    cat << 'EOF' > .env
PORT=4001
DATABASE_URL="file:./dev.db"
JWT_SECRET="super-secret-jwt-key-undangan-digital-2026"
LICENSE_SERVER_URL="https://api.absenta.id"
EASY_TUNNEL_BASE_DOMAIN="absenta.id"
EOF
fi
if ! grep -q "EASY_TUNNEL_BASE_DOMAIN" .env 2>/dev/null; then
    echo 'EASY_TUNNEL_BASE_DOMAIN="absenta.id"' >> .env
fi

# Ensure MinIO S3 Storage variables in backend/.env
if ! grep -q "STORAGE_DRIVER" .env 2>/dev/null; then
    cat << 'EOF_S3' >> .env

# MinIO S3 Storage Configuration (Pola Standar Absenta)
STORAGE_DRIVER=s3
S3_BUCKET=absenta-storage
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_FORCE_PATH_STYLE=true
S3_PUBLIC_URL=/absenta-storage
EOF_S3
fi

# Ensure Caddy reverse proxy for /absenta-storage/*
if [ -f /etc/caddy/Caddyfile ] && ! grep -q "absenta-storage" /etc/caddy/Caddyfile 2>/dev/null; then
    echo "Menambahkan reverse proxy MinIO S3 ke Caddyfile..."
    run_sudo sed -i '/handle \/uploads\/\* {/i \    handle \/absenta-storage\/\* {\n        reverse_proxy localhost:9000\n    }' /etc/caddy/Caddyfile || true
fi

npm install --production=false
npx prisma generate
npx prisma db push --skip-generate || echo "Prisma db push dilewati atau sudah up-to-date."
echo "🌱 Menjalankan sinkronisasi seeder tema ke SQLite database..."
npx tsx prisma/seedThemes.ts || npx prisma db seed || echo "Seeding tema database selesai/dilewati."
echo "🔨 Membangun Backend..."
npm run build

echo "📦 Memperbarui dependensi Frontend..."
cd /var/www/$TARGET_SUBDIR/frontend
npm install --production=false
echo "🔨 Membangun Frontend..."
npm run build

cd /var/www/$TARGET_SUBDIR
echo "🔁 Memuat ulang layanan PM2 Undangan Digital..."
pm2 reload ecosystem.config.js \
    || pm2 restart ecosystem.config.js \
    || pm2 start ecosystem.config.js \
    || pm2 reload undangan-backend \
    || echo "PM2 reload selesai."
pm2 save || true

echo "Memuat ulang Caddy..."
run_sudo systemctl reload caddy 2>/dev/null || run_sudo systemctl restart caddy 2>/dev/null || true

echo "================================================="
echo "   QUICK UPDATE UNDANGAN DIGITAL SELESAI! 🚀    "
echo "================================================="
"@
} elseif ($IS_REKBER) {
    $updateScript = @"
set -e
echo "==== Memulai Update Cepat Project Rekening Bersama ===="
cd /var/www/$TARGET_SUBDIR

SUDO_PASS_VAL='$SUDO_PASS'
run_sudo() {
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S "`$@" 2>/dev/null || sudo "`$@" 2>/dev/null || true
    else
        sudo "`$@" 2>/dev/null || true
    fi
}

run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
export DEBIAN_FRONTEND=noninteractive

echo "Menarik kode terbaru dari git..."
git fetch origin --quiet
if git rev-parse --verify origin/main &>/dev/null; then
    git reset --hard origin/main
elif git rev-parse --verify origin/master &>/dev/null; then
    git reset --hard origin/master
fi

echo "📦 Memasang dependensi & Prisma generate..."
npm install --legacy-peer-deps
npx prisma generate
npx prisma db push --skip-generate

echo "🔨 Membangun Backend & Frontend..."
npm run build

echo "🔁 Memuat ulang PM2..."
pm2 restart project-rekber 2>/dev/null || pm2 start dist/server.js --name "project-rekber" --max-memory-restart 500M --time
pm2 save || true

echo "================================================="
echo "   QUICK UPDATE REKENING BERSAMA SELESAI! 🚀    "
echo "================================================="
"@
} elseif ($IS_RFID_AGENT) {
    $updateScript = @"
set -e
echo "==== Memulai Update Cepat Absenta RFID Agent (Headless Linux) ===="

SUDO_PASS_VAL='$SUDO_PASS'
run_sudo() {
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S "`$@" 2>/dev/null || sudo "`$@" 2>/dev/null || true
    else
        sudo "`$@" 2>/dev/null || true
    fi
}

if [ ! -d "/var/www/$TARGET_SUBDIR/.git" ]; then
    echo "📦 Mengkloning Project-Absenta (sparse checkout absenta_rfid_agent)..."
    run_sudo mkdir -p /var/www/$TARGET_SUBDIR
    run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
    git clone --filter=blob:none --sparse https://github.com/sharemovie1993/Project-Absenta.git /var/www/$TARGET_SUBDIR
    cd /var/www/$TARGET_SUBDIR
    git sparse-checkout set absenta_rfid_agent
else
    cd /var/www/$TARGET_SUBDIR
    run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
    echo "Menarik kode terbaru dari git..."
    git fetch origin main --quiet
    git reset --hard origin/main
fi

cd /var/www/$TARGET_SUBDIR/absenta_rfid_agent
echo "📦 Memasang dependensi Node.js (headless, tanpa Electron)..."
npm install --omit=dev

echo "🔁 Memuat ulang PM2 (absenta-rfid-agent)..."
pm2 restart absenta-rfid-agent 2>/dev/null || pm2 start ecosystem.config.js
pm2 save || true

if command -v ufw >/dev/null 2>&1 && run_sudo ufw status | grep -qi "Status: active"; then
    run_sudo ufw allow 3090/tcp comment "Absenta RFID Agent Web UI" || true
fi

echo "================================================="
echo "   QUICK UPDATE ABSENTA RFID AGENT SELESAI! 🚀   "
echo "================================================="
"@
} else {
    $updateScript = @"
set -e
echo "==== Memulai Update Cepat Server Lisensi ===="
cd /var/www/$TARGET_SUBDIR

# ─── Helper: jalankan sudo dengan atau tanpa password ─────────────────────────
# Aman untuk NOPASSWD server maupun server yang pakai password
SUDO_PASS_VAL='$SUDO_PASS'
run_sudo() {
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S "`$@" 2>/dev/null || sudo "`$@" 2>/dev/null || true
    else
        sudo "`$@" 2>/dev/null || true
    fi
}

# Pastikan kepemilikan folder milik user agar git, npm, scp tidak EACCES
run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR

# Stop Caddy terlebih dahulu agar tidak serve versi lama saat proses update
echo "Menghentikan Caddy sementara..."
run_sudo systemctl stop caddy

OLD_COMMIT=`$(git rev-parse HEAD 2>/dev/null || echo "")

echo "Menarik kode terbaru dari branch master..."
git fetch origin master
git reset --hard origin/master

# ─── Smart Build: Tentukan komponen yang perlu diproses ───────────────────────
DO_NPM_INSTALL=true
DO_BUILD=true
DO_PRISMA_PUSH=true
CHANGED_FILES=""

if [ -n "`$OLD_COMMIT" ]; then
    CHANGED_FILES=`$(git diff --name-only `$OLD_COMMIT origin/master 2>/dev/null || echo "")
fi

if [ -n "`$OLD_COMMIT" ] && [ -n "`$CHANGED_FILES" ]; then
    HAS_PKG=`$(echo "`$CHANGED_FILES" | grep -E '^package\.json|^package-lock\.json' || echo "")
    HAS_SRC=`$(echo "`$CHANGED_FILES" | grep -E '^src/' || echo "")
    HAS_PRISMA=`$(echo "`$CHANGED_FILES" | grep -E '^prisma/' || echo "")

    if [ -z "`$HAS_PKG" ]; then
        echo "⚡ SMART INSTALL: package.json tidak berubah. Melewati npm install!"
        DO_NPM_INSTALL=false
    fi

    if [ -z "`$HAS_SRC" ] && [ -z "`$HAS_PRISMA" ]; then
        echo "⚡ SMART BUILD: Tidak ada perubahan pada src/ & prisma/. Melewati build!"
        DO_BUILD=false
        DO_PRISMA_PUSH=false
    fi

    if [ -z "`$HAS_PRISMA" ]; then
        echo "⏩ SMART PRISMA: Schema prisma tidak berubah. Melewati prisma db push!"
        DO_PRISMA_PUSH=false
    fi
fi

# 1. npm install (jika diperlukan)
if [ "`$DO_NPM_INSTALL" = true ]; then
    echo "📦 Memperbarui npm packages..."
    npm install --production=false
else
    echo "⏩ SMART INSTALL: Melewati npm install (package.json tidak berubah)."
fi

# 2. Prisma generate & db push (jika schema berubah)
# prisma generate selalu dijalankan — ringan dan pastikan Prisma Client sinkron
npx prisma generate
if [ "`$DO_PRISMA_PUSH" = true ]; then
    echo "🗄️ Melakukan prisma db push (schema update ke database produksi)..."
    npx prisma db push --accept-data-loss --skip-generate || echo "⚠️ Prisma db push dilewati atau sudah up-to-date."
else
    echo "⏩ SMART PRISMA: Melewati prisma db push (schema tidak berubah)."
fi

# 3. Build TypeScript -> dist/
if [ "`$DO_BUILD" = true ]; then
    echo "🔨 Kompilasi TypeScript (npm run build)..."
    export ENABLE_OBFUSCATE='$Obfuscate'
    npm run build
    echo "✅ Build selesai. Entry point: dist/server.js"
else
    echo "⏩ SMART BUILD: Melewati build TypeScript (tidak ada perubahan src/)."
fi

# 4. Reload PM2 — beberapa fallback agar tidak crash
echo "Memuat ulang layanan PM2 Server Lisensi..."
pm2 reload ecosystem.config.js \
    || pm2 restart ecosystem.config.js \
    || pm2 start ecosystem.config.js \
    || pm2 reload all \
    || echo "⚠️ PM2 reload gagal - periksa proses PM2 secara manual"
pm2 save || true

# Simpan status PM2 terbaru
pm2 save || true


# Sync blocked.html fallback to Caddy root
if [ -f "/var/www/licensing-server/public/blocked.html" ]; then
    echo "📋 Menyinkronkan blocked.html ke root web Caddy (/var/www/absenta.id)..."
    run_sudo mkdir -p /var/www/absenta.id
    run_sudo cp -f /var/www/licensing-server/public/blocked.html /var/www/absenta.id/blocked.html
    run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/absenta.id 2>/dev/null || true
fi

# 5. Jalankan kembali Caddy (non-fatal — Caddy mungkin tidak terpakai di semua setup)
echo "Menjalankan kembali Caddy..."
run_sudo systemctl start caddy
run_sudo systemctl enable caddy

echo "============================================="
echo "   QUICK UPDATE LISENSI VPS SELESAI SUKSES!  "
echo "============================================="
"@
}

# =============================================================================
# MODE: LOCAL BUILD + SCP / SKIP BUILD (VPS spek kecil atau fast upload)
# =============================================================================
if ($BUILD_MODE -eq "local" -or $BUILD_MODE -eq "skip") {

    # Auto-detect path project lokal
    $LOCAL_PROJECT = $LocalProjectPath
    if ([string]::IsNullOrWhiteSpace($LOCAL_PROJECT)) {
        if ($IS_SERVER_LISENSI) {
            $LOCAL_PROJECT = Join-Path (Split-Path $PSScriptRoot -Parent) "Project-Server-Lisensi"
        } elseif ($IS_UNDANGAN) {
            $LOCAL_PROJECT = Join-Path (Split-Path $PSScriptRoot -Parent) "Project Undangan Digital"
        } else {
            $LOCAL_PROJECT = Join-Path (Split-Path $PSScriptRoot -Parent) "Project Absenta"
        }
    }

    if (-not (Test-Path $LOCAL_PROJECT)) {
        Write-Host "[ERROR] Path project lokal tidak ditemukan: $LOCAL_PROJECT" -ForegroundColor Red
        Write-Host "Gunakan parameter -LocalProjectPath untuk menentukan path yang benar." -ForegroundColor Yellow
        Remove-Item -Path $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
        Stop-Transcript
        exit 1
    }

    Show-Header "Local Build / SCP Mode ($BUILD_MODE)"
    Show-Log "Path project lokal: $LOCAL_PROJECT" "Cyan"

    try {
        if ($BUILD_MODE -eq "skip") {
            Show-Log "⚡ [SKIP BUILD] Melewati kompilasi lokal secara manual. Menggunakan folder dist/ eksisting..." "Yellow"
        } else {
            # ------------------------------------------------------------------
            # STEP 1: Git pull lokal
            # ------------------------------------------------------------------
            Show-Log "[1/5] Git pull kode terbaru di lokal..." "Yellow"
            $savedPref = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            & git -C $LOCAL_PROJECT fetch origin --quiet 2>$null
            $fetchCode = $LASTEXITCODE
            $currentBranch = (& git -C $LOCAL_PROJECT branch --show-current 2>$null).Trim()
            if ([string]::IsNullOrWhiteSpace($currentBranch)) { $currentBranch = "main" }
            & git -C $LOCAL_PROJECT reset --hard "origin/$currentBranch"
            $resetCode = $LASTEXITCODE
            if ($resetCode -ne 0) {
                $altBranch = if ($currentBranch -eq "main") { "master" } else { "main" }
                & git -C $LOCAL_PROJECT reset --hard "origin/$altBranch"
                $resetCode = $LASTEXITCODE
            }
            $ErrorActionPreference = $savedPref
            if ($resetCode -ne 0) { throw "Git reset --hard lokal gagal (exit $resetCode)." }
            Show-Log "✅ Git pull lokal selesai." "Green"

            if ($IS_ABSENTA) {
                $LOCAL_BACKEND = Join-Path $LOCAL_PROJECT "absenta_backend"
                $LOCAL_FRONTEND = Join-Path $LOCAL_PROJECT "absenta_frontend"

                # ------------------------------------------------------------------
                # STEP 2: npm install lokal
                # ------------------------------------------------------------------
                Show-Log "[2/5] npm install lokal (absenta_backend & absenta_frontend)..." "Yellow"
                $savedPrefNpm = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                & npm install --prefix $LOCAL_BACKEND --production=false
                & npm install --prefix $LOCAL_FRONTEND --production=false
                $ErrorActionPreference = $savedPrefNpm

                # ------------------------------------------------------------------
                # STEP 3: prisma generate lokal
                # ------------------------------------------------------------------
                Show-Log "[3/5] Prisma generate lokal (absenta_backend)..." "Yellow"
                $savedPref2 = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                try {
                    $prismaBin = Join-Path $LOCAL_BACKEND "node_modules\.bin\prisma.cmd"
                    if (Test-Path $prismaBin) {
                        & $prismaBin generate --schema="$LOCAL_BACKEND\prisma\schema.prisma"
                    } else {
                        & npm exec --prefix $LOCAL_BACKEND -- prisma generate --schema="$LOCAL_BACKEND\prisma\schema.prisma"
                    }
                } catch {
                    Show-Log "⚠️ Prisma generate lokal dilewati (file query_engine sedang digunakan oleh dev server). Prisma Client Linux akan di-generate otomatis di VPS." "Yellow"
                }
                $ErrorActionPreference = $savedPref2

                # ------------------------------------------------------------------
                # STEP 4: Build Backend & Frontend
                # ------------------------------------------------------------------
                Show-Log "[4/5] Kompilasi Backend & Frontend lokal (npm run build)..." "Yellow"
                $savedPrefBuild = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'

                # Hapus .tsbuildinfo agar TypeScript tidak skip recompile file yang berubah
                $tsBuildInfo = Join-Path $LOCAL_BACKEND "absenta_backend.tsbuildinfo"
                $tsBuildInfo2 = Join-Path $LOCAL_BACKEND ".tsbuildinfo"
                if (Test-Path $tsBuildInfo)  { Remove-Item $tsBuildInfo  -Force; Show-Log "🗑️ Cleared .tsbuildinfo (backend)" "DarkGray" }
                if (Test-Path $tsBuildInfo2) { Remove-Item $tsBuildInfo2 -Force; Show-Log "🗑️ Cleared .tsbuildinfo (root)" "DarkGray" }

                $env:ENABLE_OBFUSCATE = if ($Obfuscate -eq "Y" -or $Obfuscate -eq "true" -or $Obfuscate -eq "1") { "Y" } else { "N" }
                & npm run --prefix $LOCAL_BACKEND build
                $bCode = $LASTEXITCODE
                & npm run --prefix $LOCAL_FRONTEND build
                $fCode = $LASTEXITCODE
                $ErrorActionPreference = $savedPrefBuild
                if ($bCode -ne 0 -or $fCode -ne 0) { throw "npm run build lokal (Backend/Frontend) gagal." }
            } elseif ($IS_UNDANGAN) {
                $LOCAL_BACKEND = Join-Path $LOCAL_PROJECT "backend"
                $LOCAL_FRONTEND = Join-Path $LOCAL_PROJECT "frontend"

                # ------------------------------------------------------------------
                # STEP 2: npm install lokal (Undangan Digital)
                # ------------------------------------------------------------------
                Show-Log "[2/5] npm install lokal (backend & frontend)..." "Yellow"
                $savedPrefNpm = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                & npm install --prefix $LOCAL_BACKEND --production=false
                & npm install --prefix $LOCAL_FRONTEND --production=false
                $ErrorActionPreference = $savedPrefNpm

                # ------------------------------------------------------------------
                # STEP 3: prisma generate lokal
                # ------------------------------------------------------------------
                Show-Log "[3/5] Prisma generate lokal (backend)..." "Yellow"
                $savedPref2 = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                try {
                    $prismaBin = Join-Path $LOCAL_BACKEND "node_modules\.bin\prisma.cmd"
                    if (Test-Path $prismaBin) {
                        & $prismaBin generate --schema="$LOCAL_BACKEND\prisma\schema.prisma"
                    } else {
                        & npm exec --prefix $LOCAL_BACKEND -- prisma generate --schema="$LOCAL_BACKEND\prisma\schema.prisma"
                    }
                } catch {
                    Show-Log "⚠️ Prisma generate lokal dilewati. Prisma Client Linux akan di-generate otomatis di VPS." "Yellow"
                }
                $ErrorActionPreference = $savedPref2

                # ------------------------------------------------------------------
                # STEP 4: Build Backend & Frontend
                # ------------------------------------------------------------------
                Show-Log "[4/5] Kompilasi Backend & Frontend lokal (npm run build)..." "Yellow"
                $savedPrefBuild = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                & npm run --prefix $LOCAL_BACKEND build
                $bCode = $LASTEXITCODE
                & npm run --prefix $LOCAL_FRONTEND build
                $fCode = $LASTEXITCODE
                $ErrorActionPreference = $savedPrefBuild
                if ($bCode -ne 0 -or $fCode -ne 0) { throw "npm run build lokal (Backend/Frontend) gagal." }
            } else {
                # ------------------------------------------------------------------
                # STEP 2: npm install lokal (Server Lisensi)
                # ------------------------------------------------------------------
                Show-Log "[2/5] npm install lokal..." "Yellow"
                $savedPrefNpm = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                & npm install --prefix $LOCAL_PROJECT --production=false
                $npmCode = $LASTEXITCODE
                $ErrorActionPreference = $savedPrefNpm
                if ($npmCode -ne 0) { throw "npm install lokal gagal (exit $npmCode)." }

                # ------------------------------------------------------------------
                # STEP 3: prisma generate lokal
                # ------------------------------------------------------------------
                Show-Log "[3/5] Prisma generate lokal..." "Yellow"
                $savedPref2 = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                $prismaBin = Join-Path $LOCAL_PROJECT "node_modules\.bin\prisma.cmd"
                if (Test-Path $prismaBin) {
                    & $prismaBin generate --schema="$LOCAL_PROJECT\prisma\schema.prisma"
                } else {
                    & npm exec --prefix $LOCAL_PROJECT -- prisma generate --schema="$LOCAL_PROJECT\prisma\schema.prisma"
                }
                $prismaCode = $LASTEXITCODE
                $ErrorActionPreference = $savedPref2

                # ------------------------------------------------------------------
                # STEP 4: TypeScript build lokal
                # ------------------------------------------------------------------
                Show-Log "[4/5] Kompilasi TypeScript lokal (npm run build)..." "Yellow"
                $savedPrefBuild = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                & npm run --prefix $LOCAL_PROJECT build
                $buildCode = $LASTEXITCODE
                $ErrorActionPreference = $savedPrefBuild
                if ($buildCode -ne 0) { throw "npm run build lokal gagal (exit $buildCode)." }
            }
            Show-Log "✅ Build TypeScript & Frontend React lokal selesai." "Green"
        }

        # ------------------------------------------------------------------
        # STEP 5: SCP dist/ ke VPS
        # ------------------------------------------------------------------
        Show-Log "[5/5] Upload dist/ ke VPS ($NEW_IP)..." "Yellow"
        $chownCmd = "if [ -n '$SUDO_PASS' ]; then echo '$SUDO_PASS' | sudo -S chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR 2>/dev/null || true; else sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR 2>/dev/null || true; fi"
        & ssh -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" $chownCmd

        if ($IS_ABSENTA) {
            $LOCAL_BACKEND_DIST = Join-Path $LOCAL_PROJECT "absenta_backend\dist"
            $LOCAL_FRONTEND_DIST = Join-Path $LOCAL_PROJECT "absenta_frontend\dist"

            if (-not (Test-Path $LOCAL_BACKEND_DIST) -and -not (Test-Path $LOCAL_FRONTEND_DIST)) {
                throw "Folder dist/ Backend ($LOCAL_BACKEND_DIST) maupun Frontend ($LOCAL_FRONTEND_DIST) tidak ditemukan. Harap jalankan npm run build manual di absenta_backend / absenta_frontend terlebih dahulu."
            }

            if (Test-Path $LOCAL_BACKEND_DIST) {
                Show-Log "📦 Uploading absenta_backend/dist..." "Cyan"
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_BACKEND_DIST" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/absenta_backend/"
                if ($LASTEXITCODE -ne 0) { throw "SCP upload absenta_backend/dist ke VPS gagal." }
            }

            if (Test-Path $LOCAL_FRONTEND_DIST) {
                Show-Log "📦 Uploading absenta_frontend/dist..." "Cyan"
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_FRONTEND_DIST" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/absenta_frontend/"
                if ($LASTEXITCODE -ne 0) { throw "SCP upload absenta_frontend/dist ke VPS gagal." }
            }
        } elseif ($IS_UNDANGAN) {
            $LOCAL_BACKEND_DIST = Join-Path $LOCAL_PROJECT "backend\dist"
            $LOCAL_FRONTEND_DIST = Join-Path $LOCAL_PROJECT "frontend\dist"

            if (-not (Test-Path $LOCAL_BACKEND_DIST) -and -not (Test-Path $LOCAL_FRONTEND_DIST)) {
                throw "Folder dist/ Backend ($LOCAL_BACKEND_DIST) maupun Frontend ($LOCAL_FRONTEND_DIST) tidak ditemukan. Harap jalankan npm run build manual terlebih dahulu."
            }

            if (Test-Path $LOCAL_BACKEND_DIST) {
                Show-Log "📦 Uploading backend/dist..." "Cyan"
                & ssh -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" "rm -rf /var/www/${TARGET_SUBDIR}/backend/dist"
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_BACKEND_DIST" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/backend/"
                if ($LASTEXITCODE -ne 0) { throw "SCP upload backend/dist ke VPS gagal." }
            }

            if (Test-Path $LOCAL_FRONTEND_DIST) {
                Show-Log "📦 Uploading frontend/dist..." "Cyan"
                & ssh -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" "rm -rf /var/www/${TARGET_SUBDIR}/frontend/dist"
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_FRONTEND_DIST" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/frontend/"
                if ($LASTEXITCODE -ne 0) { throw "SCP upload frontend/dist ke VPS gagal." }
            }
        } else {
            $LOCAL_DIST = Join-Path $LOCAL_PROJECT "dist"
            $LOCAL_PUBLIC = Join-Path $LOCAL_PROJECT "public"
            if (-not (Test-Path $LOCAL_DIST)) { throw "Folder dist/ tidak ditemukan: $LOCAL_DIST. Harap jalankan npm run build manual terlebih dahulu." }

            if (Test-Path $LOCAL_PUBLIC) {
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_DIST" "$LOCAL_PUBLIC" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/"
            } else {
                & scp -i "$SAFE_NEW_KEY" -O -o StrictHostKeyChecking=no -r "$LOCAL_DIST" "${NEW_USER}@${NEW_IP}:/var/www/${TARGET_SUBDIR}/"
            }
            if ($LASTEXITCODE -ne 0) { throw "SCP upload dist/ ke VPS gagal." }
        }
        Show-Log "✅ Upload dist/ ke VPS selesai." "Green"

        # ------------------------------------------------------------------
        # STEP REMOTE: Finalisasi ringan di VPS (npm install, prisma, pm2 reload)
        # ------------------------------------------------------------------
        Show-Log "Menjalankan finalisasi di VPS..." "Yellow"
        $remoteScript = @"
set -e
echo "==== Local Build Mode: Finalisasi di VPS ===="

# Pindah ke folder backend jika ini Project Absenta monorepo
if [ -d "/var/www/$TARGET_SUBDIR/absenta_backend" ]; then
    cd /var/www/$TARGET_SUBDIR/absenta_backend
else
    cd /var/www/$TARGET_SUBDIR
fi

# ─── Helper sudo (sama seperti remote build) ───────────────────────────────
SUDO_PASS_VAL='$SUDO_PASS'
run_sudo() {
    if [ -n "$SUDO_PASS_VAL" ]; then
        echo "$SUDO_PASS_VAL" | sudo -S "$@" 2>/dev/null || sudo "$@" 2>/dev/null || true
    else
        sudo "$@" 2>/dev/null || true
    fi
}

# Pastikan izin folder /var/www/$TARGET_SUBDIR milik user
run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR

# Pastikan WireGuard & sudoers terkonfigurasi
if ! command -v wg-quick &> /dev/null || [ ! -f /etc/sudoers.d/99-easy-tunnel-undangan -a ! -f /etc/sudoers.d/90-wireguard ]; then
    echo "Memverifikasi dependensi WireGuard & sudoers..."
    run_sudo apt-get update -y
    run_sudo apt-get install -y wireguard wireguard-tools openresolv
    run_sudo sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
    echo "net.ipv4.ip_forward=1" | run_sudo tee -a /etc/sysctl.conf >/dev/null || true
    echo "${NEW_USER} ALL=(ALL) NOPASSWD: /usr/bin/wg-quick, /usr/bin/wg, /usr/sbin/wg-quick, /usr/sbin/wg, /usr/bin/ip, /usr/sbin/ip, /usr/bin/systemctl, /usr/bin/ln, /usr/bin/rm, /usr/bin/chmod, /usr/bin/apt-get, /usr/bin/dpkg" > /tmp/99-easy-tunnel-undangan
    run_sudo cp /tmp/99-easy-tunnel-undangan /etc/sudoers.d/99-easy-tunnel-undangan
    run_sudo chown root:root /etc/sudoers.d/99-easy-tunnel-undangan
    run_sudo chmod 0440 /etc/sudoers.d/99-easy-tunnel-undangan
    rm -f /tmp/99-easy-tunnel-undangan
fi

echo "Menghentikan Caddy sementara..."
run_sudo systemctl stop caddy

if [ -f "package.json" ]; then
    echo "📦 npm install (production only - tanpa build)..."
    npm install --production=false
fi

if [ -f "prisma/schema.prisma" ]; then
    echo "🔄 Prisma generate (untuk Linux platform)..."
    npx prisma generate

    echo "🗄️ Prisma db push (sinkronisasi schema ke database produksi)..."
    npx prisma db push --accept-data-loss --skip-generate || echo "⚠️ Prisma db push dilewati atau sudah up-to-date."
fi

echo "🔁 Reload PM2 Aplikasi..."
if [ -f "ecosystem.config.js" ]; then
    pm2 reload ecosystem.config.js || pm2 restart ecosystem.config.js || pm2 start ecosystem.config.js || pm2 reload all
else
    pm2 reload all || true
fi

# Simpan status PM2 terbaru
pm2 save || true

# Sync blocked.html fallback to Caddy root
if [ -f "/var/www/licensing-server/public/blocked.html" ]; then
    echo "📋 Menyinkronkan blocked.html ke root web Caddy (/var/www/absenta.id)..."
    run_sudo mkdir -p /var/www/absenta.id
    run_sudo cp -f /var/www/licensing-server/public/blocked.html /var/www/absenta.id/blocked.html
    run_sudo chown -R ${NEW_USER}:${NEW_USER} /var/www/absenta.id 2>/dev/null || true
fi

echo "Menjalankan kembali Caddy..."
run_sudo systemctl start caddy
run_sudo systemctl enable caddy

echo "================================================"
echo " LOCAL BUILD + SCP UPDATE SELESAI SUKSES! 🚀   "
echo "================================================"
"@
        Run-RemoteScript -ScriptContent $remoteScript -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $NEW_IP
        Show-Log "✅ Quick Update (Local Build Mode) berhasil!" "Green"


    } catch {
        Show-Log "❌ Error pada Local Build Mode: $_" "Red"
    } finally {
        Remove-Item -Path $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
        Stop-Transcript
    }

} else {
    # =============================================================================
    # MODE: REMOTE BUILD (default — build terjadi di VPS)
    # =============================================================================
    try {
        Run-RemoteScript -ScriptContent $updateScript -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $NEW_IP
        Show-Log "✅ Quick Update berhasil dijalankan di Server Utama ($NEW_IP)!" "Green"

        # ── AUTO-CASCADE CLUSTER ROLLING UPDATE KE SECONDARY WORKER NODES ────────
        if ($IS_ABSENTA -and -not $FrontendOnly) {
            $DiscoverUpstreamsCmd = "sed -n '/# === BEGIN PROJECT: absenta ===/,/# === END PROJECT: absenta ===/p' /etc/caddy/Caddyfile 2>/dev/null | grep -E 'reverse_proxy /api/\*' | head -n 1 | sed 's/.*reverse_proxy \/api\/\* //;s/{.*//' | xargs || true"
            $RawUpstreams = (& ssh -i "$SAFE_NEW_KEY" -o BatchMode=yes -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" "$DiscoverUpstreamsCmd" 2>$null)
            if (-not [string]::IsNullOrWhiteSpace($RawUpstreams)) {
                $SecondaryNodes = @()
                foreach ($token in ($RawUpstreams.Trim() -split '\s+')) {
                    $hostPart = ($token -split ':')[0].Trim()
                    if ($hostPart -and $hostPart -ne "127.0.0.1" -and $hostPart -ne "localhost" -and $hostPart -ne $NEW_IP -and ($hostPart -match '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$')) {
                        $SecondaryNodes += $hostPart
                    }
                }
                $SecondaryNodes = $SecondaryNodes | Select-Object -Unique

                if ($SecondaryNodes.Count -gt 0) {
                    Show-Header "🔄 AUTO-CASCADE ROLLING UPDATE KE SECONDARY WORKER NODES ($($SecondaryNodes -join ', '))"
                    foreach ($SecIP in $SecondaryNodes) {
                        Show-Log "Menggulirkan update ke Secondary Worker Node: $SecIP (API-Only Mode)..." "Cyan"
                        Run-RemoteScript -ScriptContent $updateScript -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $SecIP
                        Show-Log "✅ Secondary Worker Node ($SecIP) berhasil diperbarui & di-reload!" "Green"
                    }
                }
            }
        }
    } catch {
        Show-Log "Error saat menjalankan Quick Update remote: $_" "Red"
    } finally {
        Remove-Item -Path $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
        Stop-Transcript
    }
}

if (-not $Silent) {
    Write-Host ""
    Read-Host "Tekan [ENTER] untuk kembali..."
}

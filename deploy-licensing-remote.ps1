# deploy-licensing-remote.ps1 - Skrip Deploy Server Lisensi Terisolasi (VPS Linux)
# Hanya untuk men-deploy Server Lisensi (Licensing Server) secara remote via SSH

param(
    [switch]$Silent,
    [string]$TargetIP = "",
    [string]$TargetUser = "asepsuryadi",
    [string]$KeyPath = "",
    [string]$SudoPass = "",
    [string]$TargetDomain = "",
    [string]$BrandDomains = "eduhosta.id",
    [string]$CfToken = "",
    [string]$DbUrl = "",
    [string]$InstallPostgres = "Y"
)

$ErrorActionPreference = "Stop"

$LOG_DIR = Join-Path $PSScriptRoot "logs"
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
$LOG_FILE = Join-Path $LOG_DIR "deploy-licensing-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force

function Show-Log {
    param([string]$Message, [string]$Color = "Cyan")
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message" -ForegroundColor $Color
}


# Helper to read values from local .env files for 1-touch deploy suggestion
function Get-EnvValue {
    param(
        [string]$Path,
        [string]$Key,
        [string]$DefaultValue = ""
    )
    if (Test-Path $Path) {
        $lines = Get-Content $Path
        foreach ($line in $lines) {
            $line = $line.Trim()
            if ($line.StartsWith("#") -or $line -notmatch "=") { continue }
            $parts = $line -split '=', 2
            $k = $parts[0].Trim()
            $v = $parts[1].Trim()
            if ($v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2) }
            elseif ($v.StartsWith("'") -and $v.EndsWith("'")) { $v = $v.Substring(1, $v.Length - 2) }
            if ($k -eq $Key) { return $v }
        }
    }
    return $DefaultValue
}

function Show-Header {
    param([string]$Title)
    Clear-Host
    Write-Host "==========================================================================" -ForegroundColor Cyan
    Write-Host "            DEPLOYER - SERVER LISENSI (LICENSING SERVER VPS)              " -ForegroundColor Yellow
    Write-Host "==========================================================================" -ForegroundColor Cyan
    if ($Title) {
        Write-Host " -> $Title" -ForegroundColor Green
        Write-Host "--------------------------------------------------------------------------" -ForegroundColor Gray
    }
}

# ============================================================
# DPKG LOCK CLEARANCE & APT PROCESS KILLERS
# ============================================================
function Clear-DpkgLock {
    param([string]$KeyPath, [string]$TargetUser, [string]$TargetIP, [string]$SudoPass)
    Show-Log "Memeriksa status dpkg lock..." "Yellow"

    $checkScript = @"
set +e
echo "=== DPKG LOCK CHECK ==="
if [ -f /var/lib/dpkg/lock-frontend ]; then echo "Lock file: /var/lib/dpkg/lock-frontend"; fi
if [ -f /var/lib/dpkg/lock ]; then echo "Lock file: /var/lib/dpkg/lock"; fi
if [ -f /var/lib/apt/lists/lock ]; then echo "Lock file: /var/lib/apt/lists/lock"; fi
if [ -f /var/cache/apt/archives/lock ]; then echo "Lock file: /var/cache/apt/archives/lock"; fi

LOCK_PIDS=`$(ps aux | awk '/apt-get|dpkg|aptitude/ && !/awk/ {print `$2}' | tr '\n' ' ')
if [ -n "`$LOCK_PIDS" ]; then
    echo "Proses apt/dpkg yang aktif: `$LOCK_PIDS"
    echo "AKTIF"
else
    echo "TIDAK_AKTIF"
fi
"@

    $tempScript = "$env:TEMP\dpkg_check.sh"
    $checkScript | Out-File -FilePath $tempScript -Encoding utf8 -Force
    & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$tempScript" "${TargetUser}@${TargetIP}:/tmp/dpkg_check.sh" 2>$null
    $checkResult = & ssh -i "$KeyPath" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/dpkg_check.sh"
    Remove-Item $tempScript -Force -ErrorAction SilentlyContinue

    if ($checkResult -contains "AKTIF") {
        Show-Log "Dpkg lock aktif! Mencoba membersihkan..." "Yellow"
        $clearScript = @"
set -e
echo '$SudoPass' | sudo -S rm -f /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock 2>/dev/null || true
echo '$SudoPass' | sudo -S rm -rf /var/lib/dpkg/*.old 2>/dev/null || true
echo '$SudoPass' | sudo -S dpkg --configure -a 2>/dev/null || true
echo "DPKG lock berhasil dibersihkan."
"@
        $tempClearScript = "$env:TEMP\dpkg_clear.sh"
        $clearScript | Out-File -FilePath $tempClearScript -Encoding utf8 -Force
        & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$tempClearScript" "${TargetUser}@${TargetIP}:/tmp/dpkg_clear.sh" 2>$null
        $clearResult = & ssh -i "$KeyPath" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/dpkg_clear.sh"
        Remove-Item $tempClearScript -Force -ErrorAction SilentlyContinue
        Show-Log "Hasil: $clearResult" "Gray"
        return $LASTEXITCODE -eq 0
    }
    Show-Log "Dpkg lock tidak aktif, melanjutkan..." "Green"
    return $true
}

function Kill-AptProcesses {
    param([string]$KeyPath, [string]$TargetUser, [string]$TargetIP, [string]$SudoPass)
    Show-Log "Memeriksa proses apt/dpkg yang stuck..." "Yellow"

    $killScript = @"
set -e
echo "=== KILL APT STUCK PROCESSES ==="
STUCK_PIDS=`$(ps aux | grep -E 'apt-get|dpkg|aptitude' | grep -v grep | awk '{print `$2}')
if [ -n "`$STUCK_PIDS" ]; then
    echo "Membunuh proses stuck: `$STUCK_PIDS"
    echo '$SudoPass' | sudo -S kill -9 `$STUCK_PIDS 2>/dev/null || true
    sleep 2
else
    echo "Tidak ada proses apt/dpkg yang stuck."
fi

REMAINING=`$(ps aux | grep -E 'apt-get|dpkg' | grep -v grep | wc -l)
if [ "`$REMAINING" -eq 0 ]; then
    echo "VERIFIED_CLEAN"
else
    echo "MASIH_TERSISA: `$REMAINING"
fi
"@

    $tempScript = "$env:TEMP\kill_apt.sh"
    $killScript | Out-File -FilePath $tempScript -Encoding utf8 -Force
    & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$tempScript" "${TargetUser}@${TargetIP}:/tmp/kill_apt.sh" 2>$null
    $killResult = & ssh -i "$KeyPath" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/kill_apt.sh"
    Remove-Item $tempScript -Force -ErrorAction SilentlyContinue

    if ($killResult -match "VERIFIED_CLEAN") {
        Show-Log "Semua proses apt stuck berhasil dibersihkan!" "Green"
        return $true
    }
    return $false
}

function Invoke-AutoFixAptLocks {
    param([string]$KeyPath, [string]$TargetUser, [string]$TargetIP, [string]$SudoPass)
    for ($i = 1; $i -le 3; $i++) {
        Show-Log "Upaya $i - Membersihkan apt locks..." "Yellow"
        $killed = Kill-AptProcesses -KeyPath $KeyPath -TargetUser $TargetUser -TargetIP $TargetIP -SudoPass $SudoPass
        $cleared = Clear-DpkgLock -KeyPath $KeyPath -TargetUser $TargetUser -TargetIP $TargetIP -SudoPass $SudoPass
        if ($killed -and $cleared) { return $true }
        Start-Sleep -Seconds 3
    }
    return $false
}

# ============================================================
# FASE INPUT & KONFIGURASI KONEKSI
# ============================================================
if ($Silent) {
    $NEW_IP = $TargetIP.Trim()
    $NEW_USER = if ([string]::IsNullOrWhiteSpace($TargetUser)) { "asepsuryadi" } else { $TargetUser.Trim() }
    if ([string]::IsNullOrWhiteSpace($NEW_IP)) {
        Write-Host "[ERROR] IP VPS tidak boleh kosong!" -ForegroundColor Red
        exit 1
    }
    if ([string]::IsNullOrWhiteSpace($KeyPath)) {
        $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "ls-key.pem"
    } elseif ([System.IO.Path]::IsPathRooted($KeyPath)) {
        $NEW_KEY_SOURCE = $KeyPath
    } else {
        $NEW_KEY_SOURCE = Join-Path $PSScriptRoot $KeyPath
    }
    if (-not (Test-Path $NEW_KEY_SOURCE)) {
        Write-Host "[ERROR] File SSH Key tidak ditemukan di '$NEW_KEY_SOURCE'" -ForegroundColor Red
        exit 1
    }
    $SUDO_PASS = $SudoPass
    $preDeployChoice = "1"
} else {
    Show-Header "Konfigurasi Koneksi VPS Target"
    $NEW_IP = (Read-Host "Masukkan IP VPS Server Lisensi [38.47.191.153]").Trim()
    $NEW_USER = "root"

    if ([string]::IsNullOrWhiteSpace($NEW_IP)) {
        Write-Host "IP VPS tidak boleh kosong!" -ForegroundColor Red
        exit
    }

    Write-Host "Pilih SSH Key:"
    Write-Host " 1) nginxonly.pem"
    Write-Host " 2) ls-key.pem"
    Write-Host " 3) Input path file manual..."
    $newKeyChoice = Read-Host "Pilih [1-3] (Default: 2)"
    if ($newKeyChoice -eq "1") { $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "nginxonly.pem" }
    elseif ($newKeyChoice -eq "3") { $NEW_KEY_SOURCE = Read-Host "Masukkan path absolut file .pem" }
    else { $NEW_KEY_SOURCE = Join-Path $PSScriptRoot "ls-key.pem" }

    if (-not (Test-Path $NEW_KEY_SOURCE)) {
        Write-Host "Error: File SSH Key tidak ditemukan di '$NEW_KEY_SOURCE'" -ForegroundColor Red
        exit
    }

    $SUDO_PASS = (Read-Host "Masukkan password sudo VPS [g1g1G1NGSUL*!2]").Trim()
    if ([string]::IsNullOrWhiteSpace($SUDO_PASS)) { $SUDO_PASS = "g1g1G1NGSUL*!2" }

    # Bersihkan Locks (Opsional)
    Write-Host "`nOpsi Perbaikan Dpkg/Apt Locks:"
    Write-Host " 1) Lanjutkan ke Deploy (Default)"
    Write-Host " 2) Bersihkan locks terlebih dahulu"
    Write-Host " 3) Bersihkan + Lanjutkan Deploy"
    $preDeployChoice = Read-Host "Pilih [1-3]"
}

# Perbaiki permission SSH Key agar Windows OpenSSH tidak memblokirnya
$SAFE_NEW_KEY = "$env:TEMP\licensing-deploy-key.pem"
Remove-Item $SAFE_NEW_KEY -Force -ErrorAction SilentlyContinue
Get-Content -Path $NEW_KEY_SOURCE | Set-Content -Path $SAFE_NEW_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_NEW_KEY -AclObject $acl

if ($preDeployChoice -eq "2" -or $preDeployChoice -eq "3") {
    Show-Header "Membersihkan Dpkg/Apt Locks"
    $fixed = Invoke-AutoFixAptLocks -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $NEW_IP -SudoPass $SUDO_PASS
    if ($fixed) {
        Show-Log "Apt locks berhasil dibersihkan!" "Green"
    } else {
        Write-Host "Peringatan: Gagal membersihkan apt locks sepenuhnya. Melanjutkan dengan risiko..." -ForegroundColor Yellow
        Start-Sleep -Seconds 2
    }
    if ($preDeployChoice -eq "2") {
        Stop-Transcript
        Read-Host "Selesai. Tekan [ENTER] untuk keluar..."
        exit
    }
}

# ============================================================
# FASE PARAMETER SPESIFIK SERVER LISENSI
# ============================================================
$localEnvPath = Join-Path $PSScriptRoot "..\Project-Server-Lisensi\.env"
$defaultDomain = Get-EnvValue -Path $localEnvPath -Key "MAIN_DOMAIN" -DefaultValue "absenta.id"
$defaultCfToken = Get-EnvValue -Path $localEnvPath -Key "CLOUDFLARE_API_TOKEN" -DefaultValue ""
$defaultDbUrl = Get-EnvValue -Path $localEnvPath -Key "DATABASE_URL" -DefaultValue "postgresql://postgres:123123123@localhost:5432/orkestrator_licensing"

if ($Silent) {
    $TARGET_DOMAIN = if ([string]::IsNullOrWhiteSpace($TargetDomain)) { $defaultDomain } else { $TargetDomain.Trim() }
    if ($TARGET_DOMAIN -match "^api\.(.+)$") { $TARGET_DOMAIN = $Matches[1] }
    $CF_TOKEN = if ([string]::IsNullOrWhiteSpace($CfToken)) { $defaultCfToken } else { $CfToken.Trim() }
    $INSTALL_POSTGRES = if ($InstallPostgres -match "^[nN]$") { "N" } else { "Y" }
    $DB_URL = if ([string]::IsNullOrWhiteSpace($DbUrl)) { "postgresql://postgres:123123123@localhost:5432/orkestrator_licensing" } else { $DbUrl.Trim() }
} else {
    Show-Header "Parameter Server Lisensi"

    $TARGET_DOMAIN = (Read-Host "Masukkan Domain Utama Server Lisensi [$defaultDomain]").Trim()
    if ([string]::IsNullOrWhiteSpace($TARGET_DOMAIN)) { $TARGET_DOMAIN = $defaultDomain }

    $CF_TOKEN = (Read-Host "Masukkan Cloudflare API Token (untuk SSL Caddy, kosongkan jika tidak ada) [$defaultCfToken]").Trim()
    if ([string]::IsNullOrWhiteSpace($CF_TOKEN)) { $CF_TOKEN = $defaultCfToken }
    Write-Host "`nPilih Skenario Database PostgreSQL:" -ForegroundColor White
    Write-Host " 1) Database Eksternal (Gunakan database terpisah / cloud / VM lain)" -ForegroundColor White
    Write-Host " 2) Database Internal Localhost (Standar Rekomendasi: VPS 127.0.0.1:5432)" -ForegroundColor White
    $dbChoice = Read-Host "Pilih [1-2] (Default: 2)"

    $INSTALL_POSTGRES = "Y"
    if ($dbChoice -eq "1") {
        $INSTALL_POSTGRES = "N"
        $suggestedDbUrl = $defaultDbUrl
    } else {
        $INSTALL_POSTGRES = "Y"
        $suggestedDbUrl = "postgresql://postgres:123123123@localhost:5432/orkestrator_licensing"
    }

    $DB_URL = (Read-Host "Masukkan DATABASE_URL PostgreSQL [$suggestedDbUrl]").Trim()
    if ([string]::IsNullOrWhiteSpace($DB_URL)) { $DB_URL = $suggestedDbUrl }
}
$REPO_URL = "https://github.com/sharemovie1993/server-lisensi.git"
$TARGET_SUBDIR = "licensing-server"

function Run-RemoteScript {
    param([string]$ScriptContent, [string]$KeyPath, [string]$TargetUser, [string]$TargetIP)
    $tempScript = "$env:TEMP\remote_script.sh"
    $ScriptContent = $ScriptContent -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($tempScript, $ScriptContent)
    & scp -i "$KeyPath" -o StrictHostKeyChecking=no "$tempScript" "${TargetUser}@${TargetIP}:/tmp/remote_script.sh"
    if ($LASTEXITCODE -ne 0) { throw "Gagal menyalin script ke VPS menggunakan SCP." }
    & ssh -i "$KeyPath" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/remote_script.sh"
    if ($LASTEXITCODE -ne 0) { throw "Eksekusi script remote gagal dengan Exit Code $LASTEXITCODE" }
}

# ============================================================
# FASE 1: PROVISIONING & INSTALASI INSTANS
# ============================================================
Show-Header "FASE 1: PROVISIONING VPS TARGET"
Show-Log "Menginstal dependensi sistem di VPS ($NEW_IP)..." "Yellow"

$DB_NAME = "orkestrator_licensing"
try {
    $cleanDbUrl = $DB_URL
    if ($cleanDbUrl.StartsWith("[")) { $cleanDbUrl = $cleanDbUrl.Substring(1) }
    if ($cleanDbUrl.EndsWith("]")) { $cleanDbUrl = $cleanDbUrl.Substring(0, $cleanDbUrl.Length - 1) }
    $uri = [System.Uri]$cleanDbUrl
    $parsedDbName = $uri.AbsolutePath.TrimStart('/')
    if ($parsedDbName -match "^([^?#/]+)") {
        $parsedDbName = $Matches[1]
    }
    if ($parsedDbName) {
        $DB_NAME = $parsedDbName
    }
} catch {}

$provisionScript = @"
set -e
# Cepat clear locks
echo '$SUDO_PASS' | sudo -S rm -f /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock 2>/dev/null || true
echo '$SUDO_PASS' | sudo -S dpkg --configure -a 2>/dev/null || true

echo '$SUDO_PASS' | sudo -S apt-get update -y || {
    echo "APT UPDATE GAGAL - Melakukan force clear..."
    echo '$SUDO_PASS' | sudo -S kill -9 `$(ps aux | grep -E 'apt|dpkg' | grep -v grep | awk '{print `$2}') 2>/dev/null || true
    sleep 1
    echo '$SUDO_PASS' | sudo -S rm -f /var/lib/dpkg/lock-* /var/lib/apt/lists/lock 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S dpkg --configure -a
    echo '$SUDO_PASS' | sudo -S apt-get update -y
}
echo '$SUDO_PASS' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y curl git tar ufw build-essential wireguard snmpd snmp
echo '$SUDO_PASS' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y openresolv 2>/dev/null || echo '$SUDO_PASS' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y resolvconf 2>/dev/null || true
echo '$SUDO_PASS' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y softether-vpnserver softether-vpncmd || echo "SoftEther tidak tersedia di repo Ubuntu ini, dilewati."

# Install Node 20
if ! command -v node &>/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    echo '$SUDO_PASS' | sudo -S apt-get install -y nodejs
fi

# Install PM2
if ! command -v pm2 &>/dev/null; then
    echo '$SUDO_PASS' | sudo -S npm install -g pm2
fi

# Install Caddy
if [ -f /tmp/caddy_offline ]; then
    echo "Memasang Caddy dari file offline..."
    echo '$SUDO_PASS' | sudo -S apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg || true
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
    echo '$SUDO_PASS' | sudo -S rm -f /var/lib/dpkg/lock* 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S apt-get update -y
    echo '$SUDO_PASS' | sudo -S apt-get install -y caddy
    echo '$SUDO_PASS' | sudo -S systemctl stop caddy || true
    echo '$SUDO_PASS' | sudo -S cp /tmp/caddy_offline /usr/bin/caddy
    echo '$SUDO_PASS' | sudo -S chmod +x /usr/bin/caddy
else
    if ! command -v caddy &>/dev/null; then
        echo "Mengunduh dan memasang Caddy Server..."
        echo '$SUDO_PASS' | sudo -S apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg || true
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
        echo '$SUDO_PASS' | sudo -S rm -f /var/lib/dpkg/lock* 2>/dev/null || true
        echo '$SUDO_PASS' | sudo -S apt-get update -y
        echo '$SUDO_PASS' | sudo -S apt-get install -y caddy
    fi
fi

if [ ! -f /etc/caddy/Caddyfile ]; then
    echo '$SUDO_PASS' | sudo -S touch /etc/caddy/Caddyfile
fi
echo '$SUDO_PASS' | sudo -S chmod 666 /etc/caddy/Caddyfile

# Opsi Instalasi PostgreSQL
if [[ "$INSTALL_POSTGRES" =~ ^[yY]$ ]]; then
    echo "Menginstal PostgreSQL secara lokal di VPS..."
    echo '$SUDO_PASS' | sudo -S rm -f /var/lib/dpkg/lock* 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S apt-get install -y postgresql postgresql-contrib
    echo '$SUDO_PASS' | sudo -S systemctl enable postgresql 2>/dev/null
    echo '$SUDO_PASS' | sudo -S systemctl start postgresql
    cd / && echo '$SUDO_PASS' | sudo -u postgres psql -c "ALTER USER postgres PASSWORD '123123123';" || true
    if ! echo '$SUDO_PASS' | sudo -u postgres psql -t -A -c "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
        echo '$SUDO_PASS' | sudo -u postgres psql -c "CREATE DATABASE $DB_NAME;"
    fi
    echo "Menerapkan tuning konfigurasi PostgreSQL (hemat memori untuk VPS 1GB RAM)..."
    echo '$SUDO_PASS' | sudo -S sed -i "s/^#*listen_addresses = .*/listen_addresses = '127.0.0.1'/" /etc/postgresql/*/main/postgresql.conf 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S sed -i "s/^#*max_connections = .*/max_connections = 50/" /etc/postgresql/*/main/postgresql.conf 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S sed -i "s/^#*shared_buffers = .*/shared_buffers = 64MB/" /etc/postgresql/*/main/postgresql.conf 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S systemctl restart postgresql
fi

# Konfigurasi Sysctl Forwarding & Sudo Passwordless untuk WireGuard
echo '$SUDO_PASS' | sudo -S sysctl -w net.ipv4.ip_forward=1
echo "net.ipv4.ip_forward=1" | sudo tee -a /etc/sysctl.conf
echo "$NEW_USER ALL=(ALL) NOPASSWD: /usr/bin/wg-quick, /usr/bin/wg, /usr/sbin/wg-quick, /usr/sbin/wg, /usr/local/bin/add-wg-peer.sh, /usr/bin/python3" > /tmp/90-wireguard
echo '$SUDO_PASS' | sudo -S cp /tmp/90-wireguard /etc/sudoers.d/90-wireguard
echo '$SUDO_PASS' | sudo -S chown root:root /etc/sudoers.d/90-wireguard
echo '$SUDO_PASS' | sudo -S chmod 440 /etc/sudoers.d/90-wireguard
rm -f /tmp/90-wireguard

# ============================================================
# SETUP SNMP MONITORING (THE DUDE SERVER + PM2 PROBE)
# ============================================================
echo "Mengonfigurasi SNMP daemon untuk monitoring The Dude..."
echo '$SUDO_PASS' | sudo -S tee /usr/local/bin/check_pm2_snmp.sh > /dev/null << 'EOF'
#!/bin/bash
PID=`$(pgrep -f "licensing-server|license-server" | head -n 1)
HTTP_CODE=`$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://127.0.0.1:5001/ 2>/dev/null)

if [ -n "`$PID" ] && [ "`$HTTP_CODE" = "200" ]; then
    echo "OK: licensing-server online (PID: `$PID, HTTP: `$HTTP_CODE)"
    exit 0
else
    echo "CRITICAL: licensing-server down (PID: `${PID:-none}, HTTP: `$HTTP_CODE)"
    exit 1
fi
EOF
echo '$SUDO_PASS' | sudo -S chmod +x /usr/local/bin/check_pm2_snmp.sh

echo '$SUDO_PASS' | sudo -S tee /etc/snmp/snmpd.conf > /dev/null << 'EOF'
sysLocation    Server Lisensi Absenta
sysContact     admin@absenta.id
sysServices    72
agentAddress   udp:161,udp6:161
rocommunity    public default
rocommunity6   public default
includeAllDisks 10%
extend pm2_license /usr/local/bin/check_pm2_snmp.sh
includeDir /etc/snmp/snmpd.conf.d
EOF

echo '$SUDO_PASS' | sudo -S systemctl enable snmpd
echo '$SUDO_PASS' | sudo -S systemctl restart snmpd

# ============================================================
# SETUP FREERADIUS + POSTGRESQL (HOTSPOT RADIUS)
# ============================================================
echo "Menginstal dan mengonfigurasi FreeRADIUS + PostgreSQL..."
echo '$SUDO_PASS' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y freeradius freeradius-postgresql || echo "FreeRADIUS gagal diinstal, dilewati."

# ============================================================
# SETUP SOFTETHER VPN SERVER (OPENVPN, SSTP, L2TP UNTUK ROS v6)
# ============================================================
if command -v vpncmd &>/dev/null; then
    echo "Mengonfigurasi SoftEther VPN Server (OpenVPN, SSTP, L2TP)..."
    echo '$SUDO_PASS' | sudo -S systemctl stop xl2tpd 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S systemctl disable xl2tpd 2>/dev/null || true
    echo '$SUDO_PASS' | sudo -S systemctl enable softether-vpnserver || true
    echo '$SUDO_PASS' | sudo -S systemctl restart softether-vpnserver || true
    sleep 2

    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD HubCreate DEFAULT /PASSWORD:'' < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD ListenerDisable 443 < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD ListenerCreate 4443 < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD ListenerCreate 1194 < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD ListenerCreate 992 < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD ProtoOptionsSet OpenVPN /NAME:Enabled /VALUE:True < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /HUB:DEFAULT /CMD SecureNatEnable < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /CMD IPsecEnable /L2TP:yes /L2TPRAW:yes /ETHERIP:yes /PSK:absenta /DEFAULTHUB:DEFAULT < /dev/null || true
    timeout 10 vpncmd 127.0.0.1:5555 /SERVER /PASSWORD:'' /HUB:DEFAULT /CMD SecureNatHostSet /IP:10.0.1.1 /MASK:255.255.255.0 /MAC:none /NAT:yes /DHCP:yes /PUSHROUTE:none < /dev/null || true
else
    echo "SoftEther vpncmd tidak terpasang, konfigurasi SoftEther dilewati."
fi

echo '$SUDO_PASS' | sudo -S mkdir -p /var/www/$TARGET_SUBDIR
echo '$SUDO_PASS' | sudo -S chown ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
echo 'Provisioning dasar selesai.'
"@

$LOCAL_CADDY = Join-Path $PSScriptRoot "caddy-bin\caddy"
if (Test-Path $LOCAL_CADDY) {
    Show-Log "Menyalin Caddy offline lokal ke VPS..." "Yellow"
    & scp -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "$LOCAL_CADDY" "${NEW_USER}@${NEW_IP}:/tmp/caddy_offline"
}

Run-RemoteScript -ScriptContent $provisionScript -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $NEW_IP
Show-Log "Provisioning VPS selesai." "Green"

# ============================================================
# FASE 2: CLONE, ENVIRONMENT, PRISMA SETUP & PM2 DEPLOY
# ============================================================
Show-Header "FASE 2: SETUP SERVER LISENSI & CLONE"
Show-Log "Mengambil kode terbaru dan mengonfigurasi Server Lisensi..." "Yellow"

$setupScript = @"
set -e
mkdir -p /var/www/$TARGET_SUBDIR
exec > >(tee -a /tmp/deploy_licensing.log) 2>&1
echo "=== MEMULAI REMOTE DEPLOYMENT SERVER LISENSI - `$(date) ==="

# Kloning/Update Repo
if [ ! -d "/var/www/$TARGET_SUBDIR/.git" ]; then
    echo '$SUDO_PASS' | sudo -S rm -rf /var/www/$TARGET_SUBDIR || true
    echo '$SUDO_PASS' | sudo -S mkdir -p /var/www/$TARGET_SUBDIR
    echo '$SUDO_PASS' | sudo -S chown -R ${NEW_USER}:${NEW_USER} /var/www/$TARGET_SUBDIR
    git clone $REPO_URL /var/www/$TARGET_SUBDIR
else
    cd /var/www/$TARGET_SUBDIR
    git fetch origin
    git reset --hard origin/master || git reset --hard origin/main
fi

cd /var/www/$TARGET_SUBDIR
cp .env.example .env || true

# Update .env
if grep -q "MAIN_DOMAIN=" .env; then
    sed -i "s/MAIN_DOMAIN=.*/MAIN_DOMAIN=$TARGET_DOMAIN/g" .env
else
    echo "MAIN_DOMAIN=$TARGET_DOMAIN" >> .env
fi

if [ ! -z "$BrandDomains" ]; then
    if grep -q "^BRAND_DOMAINS=" .env; then
        sed -i "s|^BRAND_DOMAINS=.*|BRAND_DOMAINS=$BrandDomains|g" .env
    else
        echo "BRAND_DOMAINS=$BrandDomains" >> .env
    fi
fi

if [ ! -z "$CF_TOKEN" ]; then
    if grep -q "CLOUDFLARE_API_TOKEN=" .env; then
        sed -i "s/CLOUDFLARE_API_TOKEN=.*/CLOUDFLARE_API_TOKEN=$CF_TOKEN/g" .env
    else
        echo "CLOUDFLARE_API_TOKEN=$CF_TOKEN" >> .env
    fi
fi

if grep -q "DATABASE_URL=" .env; then
    sed -i "s|^DATABASE_URL=.*|DATABASE_URL=$DB_URL|g" .env
else
    echo "DATABASE_URL=$DB_URL" >> .env
fi

if ! grep -q "^CADDY_SSL_BASE=" .env; then
    echo "CADDY_SSL_BASE=/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory" >> .env
fi

if grep -q "^VPS_IP=" .env; then
    sed -i "s|^VPS_IP=.*|VPS_IP=$NEW_IP|g" .env
else
    echo "VPS_IP=$NEW_IP" >> .env
fi

# Setup WireGuard VPN Server (10.0.0.1)
echo '$SUDO_PASS' | sudo -S mkdir -p /etc/wireguard
mkdir -p /tmp/wireguard_setup
cd /tmp/wireguard_setup
if ! echo '$SUDO_PASS' | sudo -S test -f /etc/wireguard/privatekey; then
    DEFAULT_IF=`$(ip route show default | awk '/default/ {print `$5; exit}')
    DEFAULT_IF=`${DEFAULT_IF:-eth0}
    wg genkey | tee privatekey | wg pubkey | tee publickey > /dev/null
    PRV_KEY=`$(cat privatekey)
    echo "[Interface]" > wg0.conf
    echo "Address = 10.0.0.1/22" >> wg0.conf
    echo "SaveConfig = true" >> wg0.conf
    echo "ListenPort = 51820" >> wg0.conf
    echo "PrivateKey = `$PRV_KEY" >> wg0.conf
    echo "PostUp = iptables -t nat -A PREROUTING -p udp -m multiport --dports 51821,50000 -j REDIRECT --to-port 51820; iptables -A FORWARD -i wg0 -o wg0 -s 10.0.0.2/29 -j ACCEPT; iptables -A FORWARD -i wg0 -o wg0 -m iprange --src-range 10.0.0.10-10.0.0.254 --dst-range 10.0.0.10-10.0.0.254 -j REJECT --reject-with icmp-port-unreachable; iptables -A FORWARD -i wg0 -o wg0 -s 10.0.1.0/24 -d 10.0.0.0/24 -j REJECT; iptables -A FORWARD -i wg0 -o wg0 -s 10.0.0.0/24 -d 10.0.1.0/24 -j REJECT; iptables -A FORWARD -i wg0 -j ACCEPT; iptables -t nat -A POSTROUTING -o `$DEFAULT_IF -j MASQUERADE" >> wg0.conf
    echo "PostDown = iptables -t nat -D PREROUTING -p udp -m multiport --dports 51821,50000 -j REDIRECT --to-port 51820; iptables -D FORWARD -i wg0 -o wg0 -s 10.0.0.2/29 -j ACCEPT; iptables -D FORWARD -i wg0 -o wg0 -m iprange --src-range 10.0.0.10-10.0.0.254 --dst-range 10.0.0.10-10.0.0.254 -j REJECT --reject-with icmp-port-unreachable; iptables -D FORWARD -i wg0 -o wg0 -s 10.0.1.0/24 -d 10.0.0.0/24 -j REJECT; iptables -D FORWARD -i wg0 -o wg0 -s 10.0.0.0/24 -d 10.0.1.0/24 -j REJECT; iptables -D FORWARD -i wg0 -j ACCEPT; iptables -t nat -D POSTROUTING -o `$DEFAULT_IF -j MASQUERADE" >> wg0.conf

    echo '$SUDO_PASS' | sudo -S cp privatekey publickey wg0.conf /etc/wireguard/
    echo '$SUDO_PASS' | sudo -S chmod 600 /etc/wireguard/privatekey /etc/wireguard/wg0.conf
fi

cd /var/www/$TARGET_SUBDIR
npm install --production
npx prisma generate

# Sinkronisasi Skema & Seeding
npx prisma db push --accept-data-loss --skip-generate || echo "Prisma db push dilewati/gagal."
npx prisma db seed || echo "Prisma db seed dilewati/gagal."

# PM2 Restart
pm2 delete licensing-server || true
pm2 start ecosystem.config.js --update-env
pm2 save

USER_HOME=`$(eval echo ~${NEW_USER})
echo '$SUDO_PASS' | sudo -S env PATH=`${PATH}:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u $NEW_USER --hp "`$USER_HOME" || true
if [ -f "/var/www/$TARGET_SUBDIR/scripts/add-wg-peer.sh" ]; then
    echo '$SUDO_PASS' | sudo -S cp /var/www/$TARGET_SUBDIR/scripts/add-wg-peer.sh /usr/local/bin/add-wg-peer.sh
    echo '$SUDO_PASS' | sudo -S chmod +x /usr/local/bin/add-wg-peer.sh
fi
echo '$SUDO_PASS' | sudo -S node scripts/sync-caddy.js
echo '$SUDO_PASS' | sudo -S systemctl enable wg-quick@wg0
echo '$SUDO_PASS' | sudo -S systemctl restart wg-quick@wg0 || true

# Verifikasi Caddy & Caddyfile
echo '$SUDO_PASS' | sudo -S systemctl enable caddy
echo '$SUDO_PASS' | sudo -S systemctl restart caddy

# Konfigurasi FreeRADIUS ke PostgreSQL orkestrator_licensing
if command -v freeradius &>/dev/null; then
    DB_HOST=`$(python3 -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).hostname or "127.0.0.1")' "$DB_URL")
    DB_PORT=`$(python3 -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).port or 5432)' "$DB_URL")
    DB_USER=`$(python3 -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).username or "postgres")' "$DB_URL")
    DB_PASS=`$(python3 -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).password or "123123123")' "$DB_URL")
    DB_NAME_RAD=`$(python3 -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).path.lstrip("/").split("?")[0] or "orkestrator_licensing")' "$DB_URL")

    echo '$SUDO_PASS' | sudo -S ln -sf /etc/freeradius/3.0/mods-available/sql /etc/freeradius/3.0/mods-enabled/sql
    echo '$SUDO_PASS' | sudo -S tee /etc/freeradius/3.0/mods-available/sql > /dev/null << RADEOF
sql {
    driver = "rlm_sql_postgresql"
    dialect = "postgresql"
    server = "`${DB_HOST}"
    port = `${DB_PORT}
    login = "`${DB_USER}"
    password = "`${DB_PASS}"
    radius_db = "`${DB_NAME_RAD}"
    acct_table1 = "radacct"
    acct_table2 = "radacct"
    postauth_table = "radpostauth"
    authcheck_table = "radcheck"
    groupcheck_table = "radgroupcheck"
    authreply_table = "radreply"
    groupreply_table = "radgroupreply"
    usergroup_table = "radusergroup"
    client_table = "nas"
    group_attribute = "SQL-Group"
    read_clients = yes
    delete_stale_sessions = yes
    pool {
        start = 5
        min = 4
        max = 10
        spare = 3
        uses = 0
        retry_delay = 30
        lifetime = 0
        idle_timeout = 60
    }
    \$INCLUDE \${modconfdir}/\${.:name}/main/\${dialect}/queries.conf
}
RADEOF
    echo '$SUDO_PASS' | sudo -S chown root:freerad /etc/freeradius/3.0/mods-available/sql
    echo '$SUDO_PASS' | sudo -S chmod 640 /etc/freeradius/3.0/mods-available/sql
    for site in /etc/freeradius/3.0/sites-available/default /etc/freeradius/3.0/sites-available/inner-tunnel; do
        if [ -f "`$site" ]; then
            echo '$SUDO_PASS' | sudo -S sed -i 's/^[[:space:]]*#[[:space:]]*sql`$/\tsql/' "`$site"
            echo '$SUDO_PASS' | sudo -S sed -i 's/^[[:space:]]*-sql`$/\tsql/' "`$site"
        fi
    done
    echo '$SUDO_PASS' | sudo -S systemctl enable freeradius || true
    echo '$SUDO_PASS' | sudo -S systemctl restart freeradius || true
fi
"@

Run-RemoteScript -ScriptContent $setupScript -KeyPath $SAFE_NEW_KEY -TargetUser $NEW_USER -TargetIP $NEW_IP

# ============================================================
# FASE 3: VERIFIKASI AKHIR
# ============================================================
Show-Header "VERIFIKASI STATUS LAYANAN"
Show-Log "Memeriksa status layanan Server Lisensi..." "Yellow"

$verifyScript = @"
echo "--- STATUS PROSES PM2 ---"
pm2 status

echo -n "Status Caddy Server: "
if systemctl is-active --quiet caddy; then echo -e "\e[1;32mACTIVE\e[0m"; else echo -e "\e[1;31mINACTIVE\e[0m"; fi

echo -n "Status WireGuard (wg0): "
if systemctl is-active --quiet wg-quick@wg0; then echo -e "\e[1;32mACTIVE\e[0m"; else echo -e "\e[1;31mINACTIVE\e[0m"; fi

echo -n "Status SNMP Daemon: "
if systemctl is-active --quiet snmpd; then echo -e "\e[1;32mACTIVE\e[0m"; else echo -e "\e[1;31mINACTIVE\e[0m"; fi

echo -n "Status SoftEther VPN Server: "
if systemctl is-active --quiet softether-vpnserver; then echo -e "\e[1;32mACTIVE\e[0m"; else echo -e "\e[1;31mINACTIVE\e[0m"; fi
"@

& ssh -i "$SAFE_NEW_KEY" -o StrictHostKeyChecking=no "${NEW_USER}@${NEW_IP}" "$verifyScript"

Show-Header "DEPLOY SELESAI!"
Show-Log "Server Lisensi berhasil di-deploy ke domain: $TARGET_DOMAIN!" "Green"
Show-Log "Gunakan dashboard admin di: https://$TARGET_DOMAIN/admin" "Green"
if (-not [string]::IsNullOrWhiteSpace($BrandDomains)) {
    Show-Log "Portal Client Multi-Brand aktif untuk: $BrandDomains (https://$(($BrandDomains -split ',')[0].Trim())/portal)" "Green"
}
Write-Host ""
Show-Log "Log deploy disimpan di: $LOG_FILE" "Cyan"
Write-Host ""

Stop-Transcript
if (-not $Silent) {
    Read-Host "Tekan [ENTER] untuk kembali ke menu utama..."
}

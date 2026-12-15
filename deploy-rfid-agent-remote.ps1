# deploy-rfid-agent-remote.ps1 - Skrip Instalasi Pertama Absenta RFID Agent (Headless Linux / Mini-PC)
# Menyiapkan Node.js 20 LTS, PM2, sparse clone absenta_rfid_agent, dan konfigurasi headless-devices.json

param(
    [switch]$Silent,
    [string]$TargetIP = "",
    [string]$TargetUser = "asepsuryadi",
    [string]$KeyPath = "",
    [string]$SudoPass = "",
    [string]$ServerUrl = "https://simulasi.absenta.id",
    [string]$DeviceId = "GATE-UHF-01",
    [string]$DeviceName = "Gerbang Utama 1",
    [string]$ReaderMode = "TCP_CLIENT",
    [string]$TcpHost = "192.168.1.201",
    [string]$TcpPort = "6000",
    [string]$SerialPath = "/dev/ttyUSB0"
)

$ErrorActionPreference = "Stop"

$LOG_DIR = Join-Path $PSScriptRoot "logs"
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
$LOG_FILE = Join-Path $LOG_DIR "deploy-rfid-agent-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force

function Show-Log {
    param([string]$Message, [string]$Color = "Cyan")
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message" -ForegroundColor $Color
}

if (-not $Silent) {
    if ([string]::IsNullOrWhiteSpace($TargetIP)) { $TargetIP = (Read-Host "Masukkan IP VM/Mini-PC Linux Target [10.10.10.99]").Trim() }
    if ([string]::IsNullOrWhiteSpace($TargetIP)) { $TargetIP = "10.10.10.99" }
    if ([string]::IsNullOrWhiteSpace($KeyPath)) { $KeyPath = Join-Path $PSScriptRoot "nginxonly.pem" }
    if ([string]::IsNullOrWhiteSpace($SudoPass)) { $SudoPass = (Read-Host "Password sudo (kosongkan jika passwordless)").Trim() }
}

if ([string]::IsNullOrWhiteSpace($TargetIP)) { throw "TargetIP wajib diisi." }
if ([string]::IsNullOrWhiteSpace($KeyPath)) { $KeyPath = Join-Path $PSScriptRoot "nginxonly.pem" }
if (-not (Test-Path $KeyPath)) { throw "File SSH Key tidak ditemukan: $KeyPath" }

$SAFE_KEY = "$env:TEMP\rfid-install-key-$PID-$([System.Guid]::NewGuid().ToString().Substring(0,8)).pem"
Get-Content -Path $KeyPath | Set-Content -Path $SAFE_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_KEY -AclObject $acl

$portInt = 6000
if (-not [int]::TryParse($TcpPort, [ref]$portInt)) { $portInt = 6000 }

$deviceObj = [ordered]@{
    id = "dev-initial-1"
    name = $(if ($DeviceName) { $DeviceName } else { "Gerbang Utama 1" })
    deviceId = $(if ($DeviceId) { $DeviceId } else { "GATE-UHF-01" })
    arah = "AUTO"
    targetMode = "GERBANG"
    kelasId = ""
    readerMode = $(if ($ReaderMode) { $ReaderMode } else { "TCP_CLIENT" })
    protocolMode = "HW_VX6330K"
    tcpHost = $(if ($TcpHost) { $TcpHost } else { "192.168.1.201" })
    tcpPort = $portInt
    serialPath = $(if ($SerialPath) { $SerialPath } else { "/dev/ttyUSB0" })
    serialBaudRate = 115200
    enabled = $true
}

$headlessConfigJson = @{
    serverUrl = $(if ($ServerUrl) { $ServerUrl } else { "https://simulasi.absenta.id" })
    devices = @($deviceObj)
} | ConvertTo-Json -Depth 5

$headlessConfigB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($headlessConfigJson))
$safeSudoPass = $SudoPass.Replace("'", "'""'""'")

$remoteScript = @"
set -e
echo "==== Memulai Instalasi Pertama Absenta RFID Agent (Headless Linux) ===="

SUDO_PASS_VAL='$safeSudoPass'
run_sudo() {
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S "`$@" 2>/dev/null || sudo "`$@"
    else
        sudo "`$@"
    fi
}

export DEBIAN_FRONTEND=noninteractive

echo "1. Memeriksa dependensi dasar (git, curl, ca-certificates)..."
if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    run_sudo apt-get update -y
    run_sudo apt-get install -y git curl ca-certificates gnupg
fi

echo "2. Memeriksa Node.js..."
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
    NEED_NODE=1
else
    NODE_MAJOR=`$(node -v | sed 's/v\([0-9]*\).*/\1/')
    if [ "`$NODE_MAJOR" -lt 18 ]; then
        NEED_NODE=1
    fi
fi

if [ "`$NEED_NODE" -eq 1 ]; then
    echo "   Memasang Node.js 20 LTS..."
    curl -fsSL https://deb.nodesource.com/setup_20.x | run_sudo -E bash -
    run_sudo apt-get install -y nodejs
fi
echo "   Node.js aktif: `$(node -v) | npm: `$(npm -v)"

echo "3. Memeriksa PM2..."
if ! command -v pm2 >/dev/null 2>&1; then
    run_sudo npm install -g pm2
fi
echo "   PM2 aktif: `$(pm2 -v)"

TARGET_DIR="/var/www/absenta-rfid-agent"
echo "4. Mengkloning Absenta RFID Agent ke `$TARGET_DIR..."
run_sudo mkdir -p "`$TARGET_DIR"
run_sudo chown -R ${TargetUser}:${TargetUser} "`$TARGET_DIR"

if [ ! -d "`$TARGET_DIR/.git" ]; then
    git clone --filter=blob:none --sparse https://github.com/sharemovie1993/Project-Absenta.git "`$TARGET_DIR"
    cd "`$TARGET_DIR"
    git sparse-checkout set absenta_rfid_agent
else
    cd "`$TARGET_DIR"
    git fetch origin main --quiet
    git reset --hard origin/main
fi

cd "`$TARGET_DIR/absenta_rfid_agent"
echo "5. Memasang paket Node.js (headless, tanpa Electron)..."
npm install --omit=dev

echo "6. Menyimpan konfigurasi awal reader ke data/headless-devices.json..."
mkdir -p data
echo "$headlessConfigB64" | base64 -d > data/headless-devices.json

echo "7. Menjalankan absenta-rfid-agent di PM2..."
pm2 delete absenta-rfid-agent 2>/dev/null || true
pm2 start ecosystem.config.js
pm2 save

echo "8. Mengaktifkan auto-start PM2 saat boot..."
STARTUP_CMD=`$(pm2 startup systemd -u ${TargetUser} --hp "`$HOME" 2>/dev/null | grep "sudo " | tail -n 1 || true)
if [ -n "`$STARTUP_CMD" ]; then
    STARTUP_NO_SUDO=`$(echo "`$STARTUP_CMD" | sed 's/^sudo //')
    if [ -n "`$SUDO_PASS_VAL" ]; then
        echo "`$SUDO_PASS_VAL" | sudo -S sh -c "`$STARTUP_NO_SUDO" 2>/dev/null || true
    else
        sudo sh -c "`$STARTUP_NO_SUDO" || true
    fi
fi
pm2 save || true

pm2 status absenta-rfid-agent

echo "9. Membuka port firewall UFW (jika UFW aktif)..."
if command -v ufw >/dev/null 2>&1 && run_sudo ufw status | grep -qi "Status: active"; then
    run_sudo ufw allow 3090/tcp comment "Absenta RFID Agent Web UI" || true
    if [ "$ReaderMode" = "TCP_SERVER" ]; then
        run_sudo ufw allow $portInt/tcp comment "Absenta RFID Reader TCP Server" || true
    fi
fi

echo "=========================================================="
echo "  ABSENTA RFID AGENT HEADLESS BERHASIL TERPASANG! 🎉      "
echo "=========================================================="
"@

try {
    Show-Log "Menghubungkan ke ${TargetUser}@${TargetIP} untuk instalasi Absenta RFID Agent..." "Yellow"
    $tempScript = "$env:TEMP\install_rfid_agent_$PID.sh"
    $remoteScript = $remoteScript -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($tempScript, $remoteScript)

    & scp -i "$SAFE_KEY" -o StrictHostKeyChecking=no "$tempScript" "${TargetUser}@${TargetIP}:/tmp/install_rfid_agent.sh"
    if ($LASTEXITCODE -ne 0) { throw "Gagal mengirim skrip instalasi ke server target via SCP." }

    $oldEAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & ssh -i "$SAFE_KEY" -o StrictHostKeyChecking=no "${TargetUser}@${TargetIP}" "bash /tmp/install_rfid_agent.sh" 2>&1 | ForEach-Object {
            $line = $_.ToString()
            if ($line -notmatch "\[sudo\] password for") { Write-Host $line }
        }
    } finally {
        $ErrorActionPreference = $oldEAP
    }
    if ($LASTEXITCODE -ne 0) { throw "Eksekusi instalasi di server target gagal." }
    Show-Log "Instalasi Absenta RFID Agent selesai!" "Green"
} finally {
    Remove-Item $SAFE_KEY -Force -ErrorAction SilentlyContinue
    Remove-Item "$env:TEMP\install_rfid_agent_$PID.sh" -Force -ErrorAction SilentlyContinue
    Stop-Transcript | Out-Null
}

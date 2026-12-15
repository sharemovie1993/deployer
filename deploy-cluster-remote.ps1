# ==============================================================================
# DEPLOY-CLUSTER-REMOTE.PS1
# 100% Dynamic Multi-Node Horizontal Scaling Orchestrator for Absenta Platform
#
# Fitur Utama (Zero-Touch .env, Zero Hardcoded Ports/Domains/Paths):
#  - Fase 1: Pre-Flight SSH Connectivity Verification & Dynamic Metadata Probe
#            (Mendeteksi APP_DIR, GIT_REPO_URL, BACKEND_PORT, FRONTEND_PORT,
#            PG_PORT, REDIS_PORT, S3_PORT, dan TARGET_DOMAIN langsung dari
#            Primary Node secara dinamis)
#  - Fase 2: Shared State Node Readiness ($DbNode) -> Buka PostgreSQL, Redis,
#            MinIO S3 & UFW Firewall secara dinamis untuk seluruh Subnet/IP Node
#  - Fase 3: Zero-Touch .env Sync & Provisioning ke seluruh $ApiNodes & $WaNode
#  - Fase 4: Smart Multi-App Caddy Load Balancer Merger di $LoadBalancerNode
#  - Mode -SwitchOnly: Saklar Load Balancer Instan (3 Detik) tanpa rebuild ulang
# ==============================================================================

[CmdletBinding()]
param (
    [Parameter(Mandatory = $false)]
    [string[]]$ApiNodes = @(),

    [Parameter(Mandatory = $false)]
    [string]$WaNode = "",

    [Parameter(Mandatory = $false)]
    [string]$LoadBalancerNode = "",

    [Parameter(Mandatory = $false)]
    [string]$DbNode = "",

    [Parameter(Mandatory = $false)]
    [string]$TargetUser = "",

    [Parameter(Mandatory = $false)]
    [string]$KeyPath = "",

    [Parameter(Mandatory = $false)]
    [string]$SudoPass = "1",

    [Parameter(Mandatory = $false)]
    [string]$Project = "absenta",

    [Parameter(Mandatory = $false)]
    [string]$Timezone = "",

    [Parameter(Mandatory = $false)]
    [string[]]$TargetProvisionNodes = @(),

    [Parameter(Mandatory = $false)]
    [switch]$SwitchOnly = $false,

    [Parameter(Mandatory = $false)]
    [switch]$Silent = $true
)

$ErrorActionPreference = "Stop"

# ── Logging: transkrip ke folder logs/ (paritas dengan deployer lain) ─────────
$LOG_DIR = Join-Path $PSScriptRoot "logs"
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
$LOG_FILE = Join-Path $LOG_DIR "deploy-cluster-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force | Out-Null

# Pastikan transcript selalu ditutup walau terjadi error / terminating throw
trap {
    try { Stop-Transcript | Out-Null } catch {}
    break
}

# Normalisasi daftar $ApiNodes jika dikirim sebagai satu string dipisahkan koma
$NormalizedApiNodes = @()
foreach ($item in $ApiNodes) {
    foreach ($sub in ($item -split ',')) {
        $clean = $sub.Trim()
        if ($clean) { $NormalizedApiNodes += $clean }
    }
}
$ApiNodes = $NormalizedApiNodes | Select-Object -Unique

# Normalisasi daftar $TargetProvisionNodes jika mode selektif 2B dipilih
$NormalizedTargetNodes = @()
foreach ($item in $TargetProvisionNodes) {
    foreach ($sub in ($item -split ',')) {
        $clean = $sub.Trim()
        if ($clean) { $NormalizedTargetNodes += $clean }
    }
}
$TargetProvisionList = $NormalizedTargetNodes | Select-Object -Unique

if ($ApiNodes.Count -eq 0 -and -not [string]::IsNullOrWhiteSpace($DbNode)) {
    $ApiNodes = @($DbNode)
}
if ([string]::IsNullOrWhiteSpace($DbNode) -and $ApiNodes.Count -gt 0) {
    $DbNode = $ApiNodes[0]
}
if ([string]::IsNullOrWhiteSpace($LoadBalancerNode)) {
    $LoadBalancerNode = $DbNode
}
if ([string]::IsNullOrWhiteSpace($WaNode)) {
    $WaNode = $DbNode
}

if ($ApiNodes.Count -eq 0 -or [string]::IsNullOrWhiteSpace($DbNode)) {
    throw "Parameter IP Node Cluster (-ApiNodes / -DbNode) wajib diisi dari UI atau CLI."
}

function Show-Header {
    param([string]$Title)
    Write-Host "`n==========================================================================" -ForegroundColor Cyan
    Write-Host "   $Title" -ForegroundColor Yellow
    Write-Host "==========================================================================" -ForegroundColor Cyan
}

function Show-Log {
    param([string]$Msg, [string]$Color = "White")
    $Timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$Timestamp] $Msg" -ForegroundColor $Color
}

if ([string]::IsNullOrWhiteSpace($KeyPath) -or -not (Test-Path $KeyPath)) {
    $CandidateKey = if (-not [string]::IsNullOrWhiteSpace($KeyPath)) { Join-Path $PSScriptRoot $KeyPath } else { Join-Path $PSScriptRoot "nginxonly.pem" }
    if (Test-Path $CandidateKey) {
        $KeyPath = $CandidateKey
    } else {
        throw "SSH Key file tidak ditemukan: $KeyPath"
    }
}

# Amankan permission SSH Key di Windows agar tidak ditolak oleh OpenSSH client
$SAFE_KEY = Join-Path $env:TEMP "safe-cluster-deploy-key.pem"
Remove-Item $SAFE_KEY -Force -ErrorAction SilentlyContinue
Get-Content -Path $KeyPath | Set-Content -Path $SAFE_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_KEY -AclObject $acl
$KeyPath = $SAFE_KEY

function Invoke-RemoteBash {
    param([string]$TargetIP, [string]$ScriptContent)
    $tempScript = Join-Path $env:TEMP ("cluster_remote_" + ($TargetIP -replace '\.', '_') + ".sh")
    $cleanScript = $ScriptContent -replace "`r`n", "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($tempScript, $cleanScript, $utf8NoBom)

    & scp -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o LogLevel=ERROR "$tempScript" "${TargetUser}@${TargetIP}:/tmp/cluster_step.sh" 2>&1 | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -ne 0) {
        throw "Gagal menyalin script orkestrasi ke node $TargetIP"
    }

    $oldEAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o LogLevel=ERROR "${TargetUser}@${TargetIP}" "bash /tmp/cluster_step.sh && rm -f /tmp/cluster_step.sh" 2>&1 | ForEach-Object {
            $line = $_.ToString()
            if ($line -notmatch "\[sudo\] password for") {
                Write-Host $line
            }
        }
    } finally {
        $ErrorActionPreference = $oldEAP
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Eksekusi script di node $TargetIP gagal (Exit Code: $LASTEXITCODE)"
    }
}

function Test-SSHConnection {
    param([string]$IP)
    Show-Log "Memeriksa konektivitas SSH ke node: $IP (user: $TargetUser)..." "Cyan"
    $oldEAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $Result = & ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=6 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 "${TargetUser}@${IP}" "echo 'SSH_OK'" 2>$null
    $ErrorActionPreference = $oldEAP
    if ($Result -match "SSH_OK") {
        Show-Log "✅ Koneksi SSH ke $IP BERHASIL!" "Green"
        return $true
    } else {
        Show-Log "❌ Koneksi SSH ke $IP GAGAL! Pastikan IP dapat diakses dan SSH Key terdaftar." "Red"
        return $false
    }
}

$ModeTitle = if ($SwitchOnly) { "MODE SAKLAR INSTAN (LOAD BALANCER SWITCH ONLY - 3 DETIK)" } else { "FULL MULTI-NODE CLUSTER PROVISIONING & ZERO-TOUCH .ENV SYNC" }
Show-Header "ABSENTA MULTI-NODE CLUSTER ORCHESTRATOR (100% DYNAMIC)"
Show-Log "Mode Eksekusi       : $ModeTitle" "Yellow"
Show-Log " - API Worker Nodes : $($ApiNodes -join ', ')" "White"
Show-Log " - WA Daemon Node   : $WaNode" "White"
Show-Log " - Load Balancer    : $LoadBalancerNode" "White"
Show-Log " - DB/Redis/MinIO   : $DbNode" "White"

# ── FASE 1: PRE-FLIGHT VERIFICATION & DYNAMIC METADATA PROBE ─────────────────
Show-Header "FASE 1: PRE-FLIGHT SSH VERIFICATION & DYNAMIC TOPOLOGY PROBE"
$AllNodes = if ($SwitchOnly) {
    @($LoadBalancerNode, $DbNode) + $ApiNodes | Select-Object -Unique
} else {
    ($ApiNodes + @($WaNode, $LoadBalancerNode, $DbNode)) | Select-Object -Unique
}

foreach ($NodeIP in $AllNodes) {
    if (-not (Test-SSHConnection -IP $NodeIP)) {
        Show-Log "Proses orkestrasi cluster dibatalkan karena node $NodeIP tidak dapat dijangkau via SSH." "Red"
        Stop-Transcript
        exit 1
    }
}

Show-Log "Melakukan Dynamic Discovery konfigurasi aktif pada Primary Node ($DbNode)..." "Cyan"
$ProbeScript = @'
APP_DIR="/var/www/project-absenta"
if [ ! -d "$APP_DIR" ]; then
    DETECTED_DIR=$(find /var/www -maxdepth 2 -name "ecosystem.config.js" 2>/dev/null | head -n 1 | xargs -r dirname)
    if [ -n "$DETECTED_DIR" ]; then APP_DIR="$DETECTED_DIR"; fi
fi
B_ENV="$APP_DIR/absenta_backend/.env"
F_ENV="$APP_DIR/absenta_frontend/.env"

GIT_URL=$(git -C "$APP_DIR" config --get remote.origin.url 2>/dev/null || echo "")
B_PORT=$(grep -E "^PORT=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
F_PORT=$(grep -E "^PORT=" "$F_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
DB_URL=$(grep -E "^DATABASE_URL=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
REDIS_RAW=$(grep -E "^REDIS_URL=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
S3_RAW=$(grep -E "^S3_ENDPOINT=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
DOMAIN_RAW=$(grep -E "^(MAIN_DOMAIN|PUBLIC_DOMAIN_BASE|TENANT_BASE_DOMAIN)=" "$B_ENV" 2>/dev/null | head -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
SCENARIO_RAW=$(grep -E "^DEPLOY_SCENARIO=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "saas-local")

PG_PORT=$(echo "$DB_URL" | sed -nE 's|.*:([0-9]+)/.*|\1|p')
REDIS_PORT=$(echo "$REDIS_RAW" | sed -nE 's|.*:([0-9]+).*|\1|p')
S3_PORT=$(echo "$S3_RAW" | sed -nE 's|.*:([0-9]+).*|\1|p')
ENV_TZ=$(grep -E "^DEFAULT_TIMEZONE=" "$B_ENV" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
OS_TZ=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo "Asia/Jakarta")

echo "APP_DIR=${APP_DIR}"
echo "GIT_URL=${GIT_URL}"
echo "B_PORT=${B_PORT:-3003}"
echo "F_PORT=${F_PORT:-5175}"
echo "PG_PORT=${PG_PORT:-5432}"
echo "REDIS_PORT=${REDIS_PORT:-6379}"
echo "S3_PORT=${S3_PORT:-9000}"
echo "DOMAIN=${DOMAIN_RAW}"
echo "SCENARIO=${SCENARIO_RAW:-onpremise}"
echo "ENV_TZ=${ENV_TZ}"
echo "OS_TZ=${OS_TZ:-Asia/Jakarta}"
'@

$ProbeB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($ProbeScript -replace "`r`n", "`n")))
$ProbeOutput = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 "${TargetUser}@${DbNode}" "echo '$ProbeB64' | base64 -d | bash")
$Discovered = @{}
foreach ($line in ($ProbeOutput -split "`r?`n")) {
    if ($line -match "^([A-Z0-9_]+)=(.*)$") {
        $Discovered[$Matches[1]] = $Matches[2].Trim()
    }
}

$AppDir       = if ($Discovered["APP_DIR"])    { $Discovered["APP_DIR"] }    else { "/var/www/project-absenta" }
$GitRepoUrl   = $Discovered["GIT_URL"]
$BackendPort  = if ($Discovered["B_PORT"])     { $Discovered["B_PORT"] }     else { "3003" }
$FrontendPort = if ($Discovered["F_PORT"])     { $Discovered["F_PORT"] }     else { "5175" }
$PgPort       = if ($Discovered["PG_PORT"])    { $Discovered["PG_PORT"] }    else { "5432" }
$EffectiveDbPort = $PgPort
$RedisPort    = if ($Discovered["REDIS_PORT"]) { $Discovered["REDIS_PORT"] } else { "6379" }
$S3Port       = if ($Discovered["S3_PORT"])    { $Discovered["S3_PORT"] }    else { "9000" }
$TargetDomain   = $Discovered["DOMAIN"]
$DeployScenario = if ($Discovered["SCENARIO"])   { $Discovered["SCENARIO"] }   else { "saas-local" }
$EnvTz          = $Discovered["ENV_TZ"]
$PrimaryOsTz    = if ($Discovered["OS_TZ"])      { $Discovered["OS_TZ"] }      else { "Asia/Jakarta" }
$ClusterTimezone = if (-not [string]::IsNullOrWhiteSpace($Timezone)) {
    $Timezone.Trim()
} elseif (-not [string]::IsNullOrWhiteSpace($EnvTz)) {
    $EnvTz
} elseif ($PrimaryOsTz -and $PrimaryOsTz -ne "UTC" -and $PrimaryOsTz -ne "Etc/UTC") {
    $PrimaryOsTz
} else {
    "Asia/Jakarta"
}

$TuningScriptLocal = Join-Path $PSScriptRoot "setup-tuning.sh"
$TuningScriptB64 = ""
if (Test-Path $TuningScriptLocal) {
    $rawTuning = (Get-Content -Path $TuningScriptLocal -Raw) -replace "`r`n", "`n"
    $TuningScriptB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rawTuning))
}

$LivekitScriptLocal = Join-Path $PSScriptRoot "setup-livekit.sh"
$LivekitScriptB64 = ""
if (Test-Path $LivekitScriptLocal) {
    $rawLivekit = (Get-Content -Path $LivekitScriptLocal -Raw) -replace "`r`n", "`n"
    $LivekitScriptB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rawLivekit))
}

Show-Log "Hasil Dynamic Discovery dari Primary Node ($DbNode):" "Green"
Show-Log " - App Directory   : $AppDir" "White"
Show-Log " - Deploy Scenario : $DeployScenario" "White"
Show-Log " - Cluster Timezone: $ClusterTimezone (Primary .env: $EnvTz | OS: $PrimaryOsTz)" "White"
Show-Log " - Domain Aktif    : $TargetDomain" "White"
Show-Log " - Dynamic Ports   : API=$BackendPort | Web=$FrontendPort | PG=$PgPort | Redis=$RedisPort | S3=$S3Port" "White"

# Hitung seluruh Subnet /24 unik dari semua node di cluster (mendukung Multi-Subnet / Multi-VLAN!)
$ClusterSubnets = @()
foreach ($nIp in $AllNodes) {
    $octs = $nIp -split '\.'
    if ($octs.Count -eq 4) {
        $ClusterSubnets += "$($octs[0]).$($octs[1]).$($octs[2]).0/24"
    }
}
$ClusterSubnets = $ClusterSubnets | Select-Object -Unique
$SubnetsJoined = $ClusterSubnets -join " "
$DynamicPortList = "$PgPort,6432,$RedisPort,$S3Port,$BackendPort,$FrontendPort"

if (-not $SwitchOnly) {
    # ── FASE 2: SHARED STATE NODE READINESS ($DbNode) ────────────────────────
    Show-Header "FASE 2: SHARED STATE NODE READINESS ($DbNode — Ports: $DynamicPortList)"
    Show-Log "Membuka akses jaringan internal LAN ($SubnetsJoined) di Primary State Node $DbNode..." "Cyan"

    $StateNodeScript = @"
set -e
echo "1. Mengonfigurasi Firewall UFW untuk seluruh Subnet Cluster ($SubnetsJoined) pada port $DynamicPortList..."
for SUBNET in $SubnetsJoined; do
    echo '$SudoPass' | sudo -S ufw allow from "`$SUBNET" to any port $DynamicPortList proto tcp comment 'Absenta Cluster LAN' 2>/dev/null || true
done

echo "2. Memastikan PostgreSQL (:$PgPort) mendengarkan koneksi dari Subnet Cluster..."
PG_CONF=`$(echo '$SudoPass' | sudo -S find /etc/postgresql -name "postgresql.conf" 2>/dev/null | head -n 1 || true)
PG_HBA=`$(echo '$SudoPass' | sudo -S find /etc/postgresql -name "pg_hba.conf" 2>/dev/null | head -n 1 || true)
NEEDS_PG_RELOAD=0

if [ -n "`$PG_CONF" ] && [ -f "`$PG_CONF" ]; then
    if ! echo '$SudoPass' | sudo -S grep -q "^listen_addresses = '\*'" "`$PG_CONF"; then
        echo '$SudoPass' | sudo -S sed -i "s/^#*listen_addresses\s*=.*/listen_addresses = '*'/" "`$PG_CONF"
        NEEDS_PG_RELOAD=1
    fi
fi

if [ -n "`$PG_HBA" ] && [ -f "`$PG_HBA" ]; then
    for SUBNET in $SubnetsJoined; do
        if ! echo '$SudoPass' | sudo -S grep -q "`$SUBNET" "`$PG_HBA"; then
            echo "host    all             all             `$SUBNET          scram-sha-256" | sudo tee -a "`$PG_HBA" >/dev/null
            NEEDS_PG_RELOAD=1
        fi
    done
fi

if [ "`$NEEDS_PG_RELOAD" -eq 1 ] || ! ss -tln | grep -Eq "(0\.0\.0\.0|\*|\[::\]):$PgPort\b"; then
    echo "Me-restart konfigurasi PostgreSQL agar mendengarkan LAN (0.0.0.0:$PgPort)..."
    echo '$SudoPass' | sudo -S systemctl restart postgresql 2>/dev/null || true
fi

echo "3. Memastikan Redis (:$RedisPort) mengizinkan koneksi dari IP LAN Primary Node ($DbNode)..."
if [ -f /etc/redis/redis.conf ]; then
    if ! grep -Eq "^bind .*($DbNode|0\.0\.0\.0)" /etc/redis/redis.conf; then
        echo '$SudoPass' | sudo -S sed -i "s/^bind 127.0.0.1.*/bind 0.0.0.0 ::1/" /etc/redis/redis.conf
        echo '$SudoPass' | sudo -S sed -i "s/^protected-mode yes/protected-mode no/" /etc/redis/redis.conf
        echo '$SudoPass' | sudo -S systemctl restart redis-server 2>/dev/null || echo '$SudoPass' | sudo -S systemctl restart redis 2>/dev/null || true
    fi
fi
redis-cli -p $RedisPort config set protected-mode no 2>/dev/null || true

echo "✅ Shared State Node ($DbNode) siap melayani koneksi internal cluster dari [$SubnetsJoined]!"
"@
    Invoke-RemoteBash -TargetIP $DbNode -ScriptContent $StateNodeScript

    # ── FASE 3: ZERO-TOUCH .ENV SYNC & PROVISIONING KE SELURUH WORKER NODES ──
    Show-Header "FASE 3: ZERO-TOUCH .ENV ORCHESTRATION & WORKER DEPLOYMENT"
    Show-Log "Mengambil master template .env dari Primary Node (${DbNode}:${AppDir})..." "Cyan"

    $MasterBackendEnvB64 = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 "${TargetUser}@${DbNode}" "base64 -w0 $AppDir/absenta_backend/.env 2>/dev/null || true")
    $MasterFrontendEnvB64 = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 "${TargetUser}@${DbNode}" "base64 -w0 $AppDir/absenta_frontend/.env 2>/dev/null || true")

    if ([string]::IsNullOrWhiteSpace($MasterBackendEnvB64)) {
        throw "Gagal membaca master .env dari Primary Node (${DbNode}:${AppDir}/absenta_backend/.env)."
    }

    $AllWorkerNodes = ($ApiNodes + @($WaNode)) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique
    if ($TargetProvisionList.Count -gt 0) {
        $WorkerNodesToProvision = @($AllWorkerNodes | Where-Object { $TargetProvisionList -contains $_ })
        if ($WorkerNodesToProvision.Count -eq 0) {
            throw "TargetProvisionNodes [$($TargetProvisionList -join ', ')] tidak ditemukan di daftar cluster [$($AllWorkerNodes -join ', ')]."
        }
        Show-Log "🎯 Mode Provisioning Selektif (2B): Hanya memproses node [$($WorkerNodesToProvision -join ', ')] (Node lain tetap aman tanpa restart)" "Yellow"
    } else {
        $WorkerNodesToProvision = $AllWorkerNodes
    }

    # ── FASE 2.5: SAFE STAGING BUILD GATE (ISOLATED PRE-FLIGHT CHECK) ─────────
    # Memastikan kode di origin/main benar-benar bisa di-build & lulus node --check
    # di folder terisolasi (-staging) SEBELUM menyentuh 1 byte pun di produksi!
    Show-Header "FASE 2.5: SAFE STAGING BUILD GATE ($DbNode — ${AppDir}-staging)"
    $StagingGateScript = @"
set -e
export NODE_OPTIONS="--max-old-space-size=4096"
STAGING_DIR="${AppDir}-staging"

if [ ! -d "$AppDir/.git" ]; then
    echo "ℹ️ Fresh install terdeteksi (belum ada repo produksi di $AppDir), melewati staging gate."
    exit 0
fi

GIT_URL_LOCAL=`$(git -C "$AppDir" config --get remote.origin.url 2>/dev/null || echo "$GitRepoUrl")
if [ -z "`$GIT_URL_LOCAL" ]; then
    echo "⚠️ URL Git tidak terdeteksi, melewati staging gate."
    exit 0
fi

if [ ! -d "`$STAGING_DIR/.git" ]; then
    echo "📦 Menyiapkan direktori staging terisolasi di `$STAGING_DIR..."
    echo '$SudoPass' | sudo -S mkdir -p "`$STAGING_DIR"
    echo '$SudoPass' | sudo -S chown -R ${TargetUser}:${TargetUser} "`$STAGING_DIR"
    git clone "`$GIT_URL_LOCAL" "`$STAGING_DIR"
fi

cd "`$STAGING_DIR"
# Self-healing ownership: pindai semua kedalaman (skip node_modules agar <50ms) untuk mencegah EACCES saat build
if find "`$STAGING_DIR" \( -path '*/node_modules' -prune \) -o \( ! -user "${TargetUser}" -print -quit \) 2>/dev/null | grep -q .; then
    echo "🔧 Memperbaiki kepemilikan file staging agar tidak EACCES saat build..."
    echo '$SudoPass' | sudo -S chown -R ${TargetUser}:${TargetUser} "`$STAGING_DIR"
fi
PROD_PREV_COMMIT=`$(git -C "$AppDir" rev-parse HEAD 2>/dev/null || echo "")
git fetch --force origin +refs/heads/main:refs/remotes/origin/main
git reset --hard FETCH_HEAD
STAGING_COMMIT=`$(git rev-parse --short HEAD)
echo "🔍 Staging Gate menguji commit: `$STAGING_COMMIT (remote: `$(git config --get remote.origin.url))"

# Salin .env produksi agar prisma generate & build berjalan dengan konteks nyata
mkdir -p absenta_backend absenta_frontend
cp -f "$AppDir/absenta_backend/.env" absenta_backend/.env 2>/dev/null || true
cp -f "$AppDir/absenta_frontend/.env" absenta_frontend/.env 2>/dev/null || true

cd "`$STAGING_DIR/absenta_backend"
if [ ! -d "node_modules" ] && [ -d "$AppDir/absenta_backend/node_modules" ]; then
    echo "⚡ Menautkan node_modules dari cache produksi untuk speed staging..."
    cp -al "$AppDir/absenta_backend/node_modules" node_modules 2>/dev/null || npm install --ignore-scripts --no-audit
    rm -rf node_modules/.prisma 2>/dev/null || true
elif [ ! -d "node_modules" ]; then
    npm install --ignore-scripts --no-audit
fi
if ! node -e "const p=require('./package.json');const fs=require('fs');for(const k of Object.keys(p.dependencies||{})){if(!fs.existsSync('node_modules/'+k))process.exit(1)}"; then
    echo "📦 Paket baru terdeteksi di package.json backend, menjalankan npm install..."
    npm install --ignore-scripts --no-audit
fi

# npm run build sudah menjalankan prisma-generate-with-retry.js secara otomatis (tidak perlu prisma generate 2x)
npm run build

echo "🔎 Memverifikasi sintaks seluruh hasil build JS (node --check)..."
BAD_COUNT=0
while IFS= read -r -d '' jsfile; do
    if ! node --check "`$jsfile" 2>/tmp/staging_chk.err; then
        echo "❌ SYNTAX ERROR di `$jsfile:"
        cat /tmp/staging_chk.err
        BAD_COUNT=`$((BAD_COUNT + 1))
    fi
done < <(find dist -name '*.js' -print0)

if [ "`$BAD_COUNT" -gt 0 ]; then
    echo "❌ STAGING GATE GAGAL: Ditemukan `$BAD_COUNT file JS tidak valid! Produksi TIDAK disentuh."
    exit 1
fi

rm -f /tmp/absenta_staging_backend_dist.tar.gz /tmp/absenta_staging_frontend_dist.tar.gz
tar -czf /tmp/absenta_staging_backend_dist.tar.gz -C "`$STAGING_DIR/absenta_backend" dist

# Build Frontend di Staging HANYA jika absenta_frontend berubah atau dist produksi belum ada
NEEDS_FE_BUILD=0
if [ ! -f "$AppDir/absenta_frontend/dist/index.html" ]; then
    NEEDS_FE_BUILD=1
elif [ -n "`$PROD_PREV_COMMIT" ] && [ "`$PROD_PREV_COMMIT" != "`$(git -C "`$STAGING_DIR" rev-parse HEAD)" ]; then
    if git -C "`$STAGING_DIR" diff --name-only "`$PROD_PREV_COMMIT" HEAD 2>/dev/null | grep -q '^absenta_frontend/'; then
        NEEDS_FE_BUILD=1
    fi
fi

if [ "`$NEEDS_FE_BUILD" -eq 1 ]; then
    echo "🌐 Mendeteksi perubahan Frontend — menjalankan build Vite di Staging..."
    cd "`$STAGING_DIR/absenta_frontend"
    if [ ! -d "node_modules" ] && [ -d "$AppDir/absenta_frontend/node_modules" ]; then
        cp -al "$AppDir/absenta_frontend/node_modules" node_modules 2>/dev/null || npm install --ignore-scripts --no-audit
        rm -rf node_modules/.vite 2>/dev/null || true
    elif [ ! -d "node_modules" ]; then
        npm install --ignore-scripts --no-audit
    fi
    if ! node -e "const p=require('./package.json');const fs=require('fs');for(const k of Object.keys(p.dependencies||{})){if(!fs.existsSync('node_modules/'+k))process.exit(1)}"; then
        echo "📦 Paket baru terdeteksi di package.json frontend, menjalankan npm install..."
        npm install --ignore-scripts --no-audit
    fi
    npm run build
    tar -czf /tmp/absenta_staging_frontend_dist.tar.gz -C "`$STAGING_DIR/absenta_frontend" dist
else
    echo "⚡ SMART BUILD: Tidak ada perubahan pada absenta_frontend/, melewati build Vite!"
fi

echo "✅ STAGING GATE LULUS 100% (Commit `$STAGING_COMMIT aman untuk rolling deploy ke produksi)!"
"@
    Invoke-RemoteBash -TargetIP $DbNode -ScriptContent $StagingGateScript
    Show-Log "✅ Staging Gate di $DbNode LULUS! Lanjut Rolling Deploy ke node produksi..." "Green"

    # ── FASE 2.6: SAFE SINGLE-SHOT PRISMA SCHEMA SYNC DI PRIMARY ($DbNode) ──
    # Hanya berjalan 1x di Primary State Node jika schema.prisma berubah, TANPA --accept-data-loss
    Show-Header "FASE 2.6: SAFE PRISMA SCHEMA SYNC ($DbNode — Single-Shot)"
    $SchemaSyncScript = @"
set -e
STAGING_DIR="${AppDir}-staging"
if [ ! -d "$AppDir/absenta_backend" ] || [ ! -d "`$STAGING_DIR/.git" ]; then
    echo "ℹ️ Direktori produksi/staging belum lengkap, melewati sinkronisasi skema."
    exit 0
fi

PROD_COMMIT=`$(git -C "$AppDir" rev-parse HEAD 2>/dev/null || echo "")
STAGING_COMMIT=`$(git -C "`$STAGING_DIR" rev-parse HEAD 2>/dev/null || echo "")

SCHEMA_CHANGED=0
if [ -n "`$PROD_COMMIT" ] && [ -n "`$STAGING_COMMIT" ] && [ "`$PROD_COMMIT" != "`$STAGING_COMMIT" ]; then
    if git -C "`$STAGING_DIR" diff --name-only "`$PROD_COMMIT" "`$STAGING_COMMIT" 2>/dev/null | grep -q '^absenta_backend/prisma/schema\.prisma$'; then
        SCHEMA_CHANGED=1
    fi
fi

if [ "`$SCHEMA_CHANGED" -eq 0 ]; then
    echo "⏩ schema.prisma tidak berubah — melewati sinkronisasi skema DB."
    exit 0
fi

echo "🗄️ Perubahan schema.prisma terdeteksi! Menjalankan 1x safe 'prisma db push --skip-generate' langsung ke PostgreSQL :5432 di Primary ($DbNode)..."
cp -f "$AppDir/absenta_backend/.env" "`$STAGING_DIR/absenta_backend/.env" 2>/dev/null || true
cd "`$STAGING_DIR/absenta_backend"
DIRECT_DB_URL=`$(grep -E "^DATABASE_URL=" "`$STAGING_DIR/absenta_backend/.env" | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " | sed -E 's|:6432/|:5432/|g; s/([?&])pgbouncer=true&?/\1/g; s/[?&]$//')
DATABASE_URL="`$DIRECT_DB_URL" npx prisma db push --skip-generate
echo "✅ Sinkronisasi skema PostgreSQL produksi selesai dengan aman (tanpa data loss)!"
"@
    Invoke-RemoteBash -TargetIP $DbNode -ScriptContent $SchemaSyncScript

    # ── FASE 2.6B: SAFE SINGLE-SHOT POLICY & CAPABILITY SYNC DI PRIMARY ($DbNode) ──
    # Berjalan 1x di Primary State Node jika action_catalog / position-capabilities / organization-structure / seed_policies berubah
    Show-Header "FASE 2.6B: SAFE POLICY & CAPABILITY SYNC ($DbNode — Single-Shot)"
    $PolicySyncScript = @"
set -e
STAGING_DIR="${AppDir}-staging"
if [ ! -d "$AppDir/absenta_backend" ] || [ ! -d "`$STAGING_DIR/.git" ]; then
    echo "ℹ️ Direktori produksi/staging belum lengkap, melewati sinkronisasi policy."
    exit 0
fi

PROD_COMMIT=`$(git -C "$AppDir" rev-parse HEAD 2>/dev/null || echo "")
STAGING_COMMIT=`$(git -C "`$STAGING_DIR" rev-parse HEAD 2>/dev/null || echo "")

POLICY_CHANGED=0
if [ -n "`$PROD_COMMIT" ] && [ -n "`$STAGING_COMMIT" ] && [ "`$PROD_COMMIT" != "`$STAGING_COMMIT" ]; then
    if git -C "`$STAGING_DIR" diff --name-only "`$PROD_COMMIT" "`$STAGING_COMMIT" 2>/dev/null | grep -qE '^absenta_backend/(docs/action_catalog\.md|src/config/position-capabilities\.ts|src/config/organization-structure\.ts|src/database/seeds/seed_policies\.ts)$'; then
        POLICY_CHANGED=1
    fi
fi

if [ "`$POLICY_CHANGED" -eq 0 ]; then
    echo "⏩ Policy/capability tidak berubah — melewati sinkronisasi seed_policies."
    exit 0
fi

STAGING_COMMIT_SHORT=`$(git -C "`$STAGING_DIR" rev-parse --short HEAD 2>/dev/null || echo "unknown")
echo "🛡️ Perubahan policy/capability terdeteksi (`$STAGING_COMMIT_SHORT)! Menjalankan 1x 'seed_policies.ts' langsung ke PostgreSQL :5432 di Primary ($DbNode)..."
cp -f "$AppDir/absenta_backend/.env" "`$STAGING_DIR/absenta_backend/.env" 2>/dev/null || true
cd "`$STAGING_DIR/absenta_backend"
DIRECT_DB_URL=`$(grep -E "^DATABASE_URL=" "`$STAGING_DIR/absenta_backend/.env" | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " | sed -E 's|:6432/|:5432/|g; s/([?&])pgbouncer=true&?/\1/g; s/[?&]$//')
DATABASE_URL="`$DIRECT_DB_URL" NODE_OPTIONS="--max-old-space-size=4096" npx ts-node -r tsconfig-paths/register src/database/seeds/seed_policies.ts
echo "✅ Sinkronisasi Policy Engine & Capability produksi selesai!"
"@
    Invoke-RemoteBash -TargetIP $DbNode -ScriptContent $PolicySyncScript

    # ── FASE 2.7: IDEMPOTENT PGBOUNCER CONNECTION POOLER (:6432) DI PRIMARY ($DbNode) ──
    Show-Header "FASE 2.7: PGBOUNCER CONNECTION POOLER ($DbNode:6432)"
    $PgBouncerScript = @"
set -e
ENV_FILE="$AppDir/absenta_backend/.env"
RAW_DB=`$(grep -E "^DATABASE_URL=" "`$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d'=' -f2- | tr -d "\"' " || echo "")
if [ -z "`$RAW_DB" ]; then
    echo "PGBOUNCER_READY=0"
    exit 0
fi

DB_USER=`$(node -e "const u=new URL(process.argv[1]);console.log(decodeURIComponent(u.username))" "`$RAW_DB" 2>/dev/null || echo "postgres")
DB_PASS=`$(node -e "const u=new URL(process.argv[1]);console.log(decodeURIComponent(u.password))" "`$RAW_DB" 2>/dev/null || echo "")
DB_NAME=`$(node -e "const u=new URL(process.argv[1]);console.log(u.pathname.replace(/^\//,''))" "`$RAW_DB" 2>/dev/null || echo "lokal")

if ! command -v pgbouncer >/dev/null 2>&1; then
    echo "📦 Menginstal PgBouncer di $DbNode..."
    echo '$SudoPass' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1
    echo '$SudoPass' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get install -y -qq pgbouncer >/dev/null 2>&1
fi

PG_SHADOW_HASH=`$(cd /tmp && echo '$SudoPass' | sudo -S -u postgres psql -t -A -c "SELECT passwd FROM pg_shadow WHERE usename='`$DB_USER' LIMIT 1;" 2>/dev/null || echo "")
if [ -z "`$PG_SHADOW_HASH" ]; then
    echo "⚠️ Gagal membaca hash pg_shadow untuk user `$DB_USER, tetap memakai port 5432."
    echo "PGBOUNCER_READY=0"
    exit 0
fi

USERLIST_TMP="/tmp/pgbouncer_userlist.tmp"
printf '"%s" "%s"\n' "`$DB_USER" "`$PG_SHADOW_HASH" > "`$USERLIST_TMP"
echo '$SudoPass' | sudo -S cp "`$USERLIST_TMP" /etc/pgbouncer/userlist.txt
rm -f "`$USERLIST_TMP"
echo '$SudoPass' | sudo -S chown postgres:postgres /etc/pgbouncer/userlist.txt
echo '$SudoPass' | sudo -S chmod 640 /etc/pgbouncer/userlist.txt

INI_TMP="/tmp/pgbouncer_ini.tmp"
cat > "`$INI_TMP" << 'PGBEOF'
[databases]
* = host=127.0.0.1 port=5432

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
pool_mode = transaction
max_client_conn = 1000
default_pool_size = 100
min_pool_size = 10
reserve_pool_size = 30
reserve_pool_timeout = 3
server_reset_query = DISCARD ALL
ignore_startup_parameters = extra_float_options,application_name
logfile = /var/log/postgresql/pgbouncer.log
pidfile = /run/postgresql/pgbouncer.pid
PGBEOF

NEED_RELOAD=0
if ! echo '$SudoPass' | sudo -S diff -q "`$INI_TMP" /etc/pgbouncer/pgbouncer.ini >/dev/null 2>&1; then
    echo '$SudoPass' | sudo -S cp "`$INI_TMP" /etc/pgbouncer/pgbouncer.ini
    echo '$SudoPass' | sudo -S chown postgres:postgres /etc/pgbouncer/pgbouncer.ini
    NEED_RELOAD=1
fi
rm -f "`$INI_TMP"

for SUBNET in $SubnetsJoined; do
    echo '$SudoPass' | sudo -S ufw allow from "`$SUBNET" to any port 6432 proto tcp comment 'Absenta PgBouncer LAN' 2>/dev/null || true
done
echo '$SudoPass' | sudo -S ufw reload >/dev/null 2>&1 || true

echo '$SudoPass' | sudo -S -p '' systemctl enable pgbouncer >/dev/null 2>&1 || true
if ! systemctl is-active --quiet pgbouncer || [ "`$NEED_RELOAD" -eq 1 ] || ! echo '$SudoPass' | sudo -S -p '' ss -tulpn 2>/dev/null | grep -qE '(0\.0\.0\.0|\*):6432'; then
    echo '$SudoPass' | sudo -S -p '' systemctl restart pgbouncer 2>/dev/null
    sleep 1
fi

if echo '$SudoPass' | sudo -S -p '' ss -tulpn 2>/dev/null | grep -qE '(0\.0\.0\.0|\*):6432' && PGPASSWORD="`$DB_PASS" psql -h 127.0.0.1 -p 6432 -U "`$DB_USER" -d "`$DB_NAME" -t -A -c "SELECT 1;" 2>/dev/null | grep -qx "1"; then
    echo "✅ PgBouncer aktif & terverifikasi di 0.0.0.0:6432 ($DbNode:6432, transaction pooling)!"
    echo "PGBOUNCER_READY=1"
else
    echo "⚠️ Verifikasi PgBouncer :6432 gagal, fallback aman ke :5432."
    echo "PGBOUNCER_READY=0"
fi
"@
    $PgBouncerB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($PgBouncerScript -replace "`r`n", "`n")))
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $PgBouncerOut = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=20 "${TargetUser}@${DbNode}" "echo '$PgBouncerB64' | base64 -d | bash" 2>&1)
    $ErrorActionPreference = $prevEap
    $PgBouncerOut | ForEach-Object { Write-Host $_ }
    $EffectiveDbPort = if ($PgBouncerOut -match "PGBOUNCER_READY=1") { "6432" } else { $PgPort }

    $LocalBackendDistTar = Join-Path $env:TEMP "absenta_staging_backend_dist.tar.gz"
    Remove-Item $LocalBackendDistTar -Force -ErrorAction SilentlyContinue
    $HasSecondaryTarget = (@($WorkerNodesToProvision | Where-Object { $_ -ne $DbNode })).Count -gt 0
    if ($WorkerNodesToProvision.Count -gt 1 -or $HasSecondaryTarget) {
        Show-Log "📦 Mengambil artifak dist tervalidasi dari Staging ($DbNode) untuk distribusi ke Secondary..." "Cyan"
        & scp -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o LogLevel=ERROR "${TargetUser}@${DbNode}:/tmp/absenta_staging_backend_dist.tar.gz" "$LocalBackendDistTar" 2>$null
        if ($LASTEXITCODE -ne 0) {
            Remove-Item $LocalBackendDistTar -Force -ErrorAction SilentlyContinue
        }
    }

    foreach ($WorkerIP in $WorkerNodesToProvision) {
        $IsPrimaryNode = ($WorkerIP -eq $DbNode)
        $IsApiMember = ($ApiNodes -contains $WorkerIP)
        $IsWaMember = ($WorkerIP -eq $WaNode)

        $ClusterRole = if ($IsPrimaryNode) {
            "primary"
        } elseif ($IsWaMember -and (-not $IsApiMember)) {
            "wa-only"
        } else {
            "secondary"
        }

        $EnableWaStandby = if ((-not $IsPrimaryNode) -and $IsWaMember -and $IsApiMember) { "true" } else { "false" }
        $LastOctet = ($WorkerIP -split '\.')[-1]
        $ResolvedNodeName = if ($IsPrimaryNode) { "absenta-node-1" } else { "absenta-node-$LastOctet" }
        $TargetDbHost = if ($IsPrimaryNode) { "localhost" } else { $DbNode }
        $TargetRedisHost = if ($IsPrimaryNode) { "127.0.0.1" } else { $DbNode }
        $TargetS3Host = if ($IsPrimaryNode) { "127.0.0.1" } else { $DbNode }

        Show-Log "Orkestrasi Node [$WorkerIP] -> Role: $($ClusterRole.ToUpper()) | NodeName: $ResolvedNodeName..." "Cyan"
        if ((-not $IsPrimaryNode) -and (Test-Path $LocalBackendDistTar)) {
            & scp -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o LogLevel=ERROR "$LocalBackendDistTar" "${TargetUser}@${WorkerIP}:/tmp/absenta_staging_backend_dist.tar.gz" 2>$null
        }

        $ProvisionWorkerScript = @"
set -e
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

echo "=== [Node $WorkerIP] Memeriksa Prasyarat OS (Fresh Ubuntu Auto-Bootstrap - 100% Parity dengan Primary) ==="
if ! command -v git &>/dev/null || ! command -v node &>/dev/null || ! command -v pm2 &>/dev/null || ! command -v redis-cli &>/dev/null || ! command -v psql &>/dev/null || ! command -v libreoffice &>/dev/null; then
    echo "📦 Memastikan seluruh paket OS di $WorkerIP identik 100% dengan Primary Node (git, build-essential, redis-tools, postgresql-client, LibreOffice, Node.js 20 LTS, PM2)..."
    _last_apt_line=""
    while echo '$SudoPass' | sudo -S fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/cache/apt/archives/lock >/dev/null 2>&1; do
        _cur_line=`$(echo '$SudoPass' | sudo -S tail -n 1 /var/log/unattended-upgrades/unattended-upgrades-dpkg.log 2>/dev/null | tr -d '\r')
        [ -z "`$_cur_line" ] && _cur_line=`$(ps -eo args | grep -E 'dpkg|apt|unattended-upgrade' | grep -v grep | head -n 1)
        if [ -n "`$_cur_line" ] && [ "`$_cur_line" != "`$_last_apt_line" ]; then
            echo "⏳ [apt-lock $WorkerIP] `$_cur_line"
            _last_apt_line="`$_cur_line"
        else
            echo "⏳ Menunggu proses unattended-upgrades Ubuntu di $WorkerIP selesai..."
        fi
        sleep 4
    done
    echo '$SudoPass' | sudo -S dpkg --configure -a 2>/dev/null || true
    echo '$SudoPass' | sudo -S apt-get -o DPkg::Lock::Timeout=180 update -y
    echo '$SudoPass' | sudo -S apt-get -o DPkg::Lock::Timeout=180 install -y curl git tar ufw build-essential python3 ca-certificates gnupg redis-tools postgresql-client

    if ! command -v libreoffice >/dev/null 2>&1; then
        echo '$SudoPass' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=180 install -y libreoffice-impress libreoffice-writer libreoffice-calc libreoffice-common fonts-crosextra-carlito fonts-crosextra-caladea || true
    fi

    if ! command -v node &>/dev/null; then
        curl -fsSL https://deb.nodesource.com/setup_20.x -o /tmp/nodesource_setup.sh
        echo '$SudoPass' | sudo -S -E bash /tmp/nodesource_setup.sh
        rm -f /tmp/nodesource_setup.sh
        echo '$SudoPass' | sudo -S apt-get -o DPkg::Lock::Timeout=180 install -y nodejs
    fi

    if ! command -v pm2 &>/dev/null; then
        echo '$SudoPass' | sudo -S npm install -g pm2
    fi
    echo "✅ OS Package Parity selesai di $WorkerIP (Node: `$(node -v), NPM: `$(npm -v), PM2: `$(pm2 -v))!"
fi

# Otomatis jalankan Kernel Sysctl, File Limits (nofile 1M), TCP BBR, & NTP Timezone Sync di Worker Node
if [ -n '$TuningScriptB64' ] && [ ! -f /etc/sysctl.d/99-absenta-tuning.conf ]; then
    echo "⚡ Menjalankan Auto-Tuning Kernel Linux, File Descriptor Limits & Sinkronisasi NTP ($ClusterTimezone) di Node $WorkerIP..."
    echo '$TuningScriptB64' | base64 -d > /tmp/setup-tuning-cluster.sh
    chmod +x /tmp/setup-tuning-cluster.sh
    TUNING_PROFILE=`$( [ "$ClusterRole" = "primary" ] && echo "all-in-one" || echo "secondary-worker" )
    echo '$SudoPass' | sudo -S bash /tmp/setup-tuning-cluster.sh "$ClusterTimezone" "`$TUNING_PROFILE"
    rm -f /tmp/setup-tuning-cluster.sh
else
    # Idempoten Zona Waktu & NTP: hanya ubah/restart jika belum sesuai agar NTPSynchronized tidak ter-reset
    CUR_TZ=`$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo "")
    if [ "`$CUR_TZ" != "$ClusterTimezone" ]; then
        echo '$SudoPass' | sudo -S timedatectl set-timezone "$ClusterTimezone" 2>/dev/null || echo '$SudoPass' | sudo -S ln -sf "/usr/share/zoneinfo/$ClusterTimezone" /etc/localtime || true
    fi
    if ! command -v chronyc >/dev/null 2>&1; then
        echo '$SudoPass' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y chrony >/dev/null 2>&1 || true
    fi
    if command -v chronyc >/dev/null 2>&1; then
        if [ ! -f /etc/chrony/conf.d/99-absenta-ntp.conf ] || (! systemctl is-active --quiet chrony 2>/dev/null && ! systemctl is-active --quiet chronyd 2>/dev/null); then
            echo '$SudoPass' | sudo -S mkdir -p /etc/chrony/conf.d
            cat << 'CHRONY_EOF' | sudo tee /etc/chrony/conf.d/99-absenta-ntp.conf >/dev/null
pool id.pool.ntp.org iburst
pool pool.ntp.org iburst
makestep 1.0 3
rtcsync
CHRONY_EOF
            echo '$SudoPass' | sudo -S systemctl disable --now systemd-timesyncd 2>/dev/null || true
            echo '$SudoPass' | sudo -S systemctl enable chrony 2>/dev/null || echo '$SudoPass' | sudo -S systemctl enable chronyd 2>/dev/null || true
            echo '$SudoPass' | sudo -S systemctl restart chrony 2>/dev/null || echo '$SudoPass' | sudo -S systemctl restart chronyd 2>/dev/null || true
            echo '$SudoPass' | sudo -S chronyc -a makestep >/dev/null 2>&1 || true
        fi
    else
        systemctl is-active --quiet systemd-timesyncd 2>/dev/null || echo '$SudoPass' | sudo -S systemctl enable --now systemd-timesyncd 2>/dev/null || true
        echo '$SudoPass' | sudo -S timedatectl set-ntp true 2>/dev/null || true
    fi
    NTP_SYNC=`$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo "unknown")
    echo "🕒 Sync Waktu [$WorkerIP]: TZ=$ClusterTimezone | NTPSynchronized=`$NTP_SYNC"
fi

# Pastikan Firewall UFW di Worker Node mengizinkan koneksi dari Load Balancer / Subnet Cluster ke BackendPort
for SUBNET in $SubnetsJoined; do
    echo '$SudoPass' | sudo -S ufw allow from "`$SUBNET" to any port $BackendPort proto tcp comment 'Absenta LB to API Worker' 2>/dev/null || true
done

echo "=== [Node $WorkerIP] Menyiapkan direktori $AppDir & sinkronisasi Zero-Touch .env ==="
if [ ! -d "$AppDir/.git" ]; then
    if [ -z "$GitRepoUrl" ]; then
        echo "ERROR: Repository belum ada di $WorkerIP dan URL Git tidak ditemukan di Primary Node."
        exit 1
    fi
    echo "Repository belum ada di $WorkerIP, melakukan git clone dari $GitRepoUrl..."
    echo '$SudoPass' | sudo -S mkdir -p "$AppDir"
    echo '$SudoPass' | sudo -S chown -R ${TargetUser}:${TargetUser} "$AppDir"
    git clone "$GitRepoUrl" "$AppDir"
fi

cd "$AppDir"
PREV_COMMIT=`$(git rev-parse HEAD 2>/dev/null || echo "")
if [ -d "absenta_backend/dist" ]; then
    rm -rf absenta_backend/dist.bak 2>/dev/null || true
    cp -a absenta_backend/dist absenta_backend/dist.bak 2>/dev/null || true
fi
if [ "$ClusterRole" = "primary" ] && [ -d "absenta_frontend/dist" ]; then
    rm -rf absenta_frontend/dist.bak 2>/dev/null || true
    cp -a absenta_frontend/dist absenta_frontend/dist.bak 2>/dev/null || true
fi

git fetch origin main
git reset --hard origin/main

# Self-Healing Ownership (hanya ubah file yang memang bukan milik $TargetUser)
echo '$SudoPass' | sudo -S find "$AppDir" -not -path '*/node_modules/*' ! -user ${TargetUser} -exec chown ${TargetUser}:${TargetUser} {} + 2>/dev/null || true

# Tulis Master .env dari Primary Node
mkdir -p absenta_backend absenta_frontend
echo '$MasterBackendEnvB64' | base64 -d > absenta_backend/.env
if [ -n '$MasterFrontendEnvB64' ]; then
    echo '$MasterFrontendEnvB64' | base64 -d > absenta_frontend/.env
fi

# Zero-Touch Dynamic .env Transformation untuk Node $WorkerIP (Otomatis port 6432 jika PgBouncer aktif)
TARGET_DB_PORT="$EffectiveDbPort"
sed -i -E "s|^(DATABASE_URL=.*@)[^:/]+:[0-9]+(/.*)|\1${TargetDbHost}:`${TARGET_DB_PORT}\2|g" absenta_backend/.env
if [ "`$TARGET_DB_PORT" = "6432" ] && grep -q "^DATABASE_URL=" absenta_backend/.env && ! grep -q "pgbouncer=true" absenta_backend/.env; then
    sed -i -E '/^DATABASE_URL=/{ /\?/{s/$/\&pgbouncer=true/}; /\?/!{s/$/?pgbouncer=true/} }' absenta_backend/.env
fi

if grep -q "^REDIS_URL=" absenta_backend/.env; then
    sed -i -E "s|^(REDIS_URL=\"?redis://([^:@/]*@)?)[^:/\"]+(:[0-9]+.*)|\1${TargetRedisHost}\3|g" absenta_backend/.env
else
    echo "REDIS_URL=\"redis://${TargetRedisHost}:${RedisPort}\"" >> absenta_backend/.env
fi

if grep -q "^S3_ENDPOINT=" absenta_backend/.env; then
    sed -i -E "s|^(S3_ENDPOINT=\"?https?://)[^:/\"]+(:[0-9]+.*)|\1${TargetS3Host}\2|g" absenta_backend/.env
else
    echo "S3_ENDPOINT=http://${TargetS3Host}:${S3Port}" >> absenta_backend/.env
fi

if grep -q "^NODE_NAME=" absenta_backend/.env; then
    sed -i "s|^NODE_NAME=.*|NODE_NAME=\"$ResolvedNodeName\"|g" absenta_backend/.env
else
    echo "NODE_NAME=\"$ResolvedNodeName\"" >> absenta_backend/.env
fi

if grep -q "^NODE_ID=" absenta_backend/.env; then
    sed -i "s|^NODE_ID=.*|NODE_ID=\"$ResolvedNodeName\"|g" absenta_backend/.env
else
    echo "NODE_ID=\"$ResolvedNodeName\"" >> absenta_backend/.env
fi

if grep -q "^CLUSTER_NODE_ROLE=" absenta_backend/.env; then
    sed -i "s|^CLUSTER_NODE_ROLE=.*|CLUSTER_NODE_ROLE=\"$ClusterRole\"|g" absenta_backend/.env
else
    echo "CLUSTER_NODE_ROLE=\"$ClusterRole\"" >> absenta_backend/.env
fi

if grep -q "^ENABLE_WA_STANDBY=" absenta_backend/.env; then
    sed -i "s|^ENABLE_WA_STANDBY=.*|ENABLE_WA_STANDBY=\"$EnableWaStandby\"|g" absenta_backend/.env
else
    echo "ENABLE_WA_STANDBY=\"$EnableWaStandby\"" >> absenta_backend/.env
fi

if grep -q "^DEFAULT_TIMEZONE=" absenta_backend/.env; then
    sed -i "s|^DEFAULT_TIMEZONE=.*|DEFAULT_TIMEZONE=$ClusterTimezone|g" absenta_backend/.env
else
    echo "DEFAULT_TIMEZONE=$ClusterTimezone" >> absenta_backend/.env
fi

if grep -q "^TZ=" absenta_backend/.env; then
    sed -i "s|^TZ=.*|TZ=$ClusterTimezone|g" absenta_backend/.env
else
    echo "TZ=$ClusterTimezone" >> absenta_backend/.env
fi

# Pastikan connection_limit & pool_timeout selalu terpasang pada DATABASE_URL
if grep -q "^DATABASE_URL=" absenta_backend/.env && ! grep -q "connection_limit=" absenta_backend/.env; then
    sed -i -E '/^DATABASE_URL=/{ /\?/{s/$/\&connection_limit=15\&pool_timeout=20/}; /\?/!{s/$/?connection_limit=15\&pool_timeout=20/} }' absenta_backend/.env
fi

# Kernel network backlog guard (mencegah RX packet drop saat burst trafik antar-node)
if [ "`$(sysctl -n net.core.netdev_max_backlog 2>/dev/null || echo 0)" -lt 16384 ]; then
    echo '$SudoPass' | sudo -S sysctl -w net.core.netdev_max_backlog=16384 >/dev/null 2>&1 || true
    echo "net.core.netdev_max_backlog = 16384" | echo '$SudoPass' | sudo -S tee /etc/sysctl.d/99-absenta-net.conf >/dev/null 2>&1 || true
fi

# Primary DB max_connections floor guard (>= 450 untuk cluster multi-node)
if [ "$ClusterRole" = "primary" ]; then
    PG_TUNING=`$(ls /etc/postgresql/*/main/conf.d/99-absenta-tuning.conf 2>/dev/null | head -n1 || true)
    if [ -n "`$PG_TUNING" ]; then
        CUR_MAX=`$(grep -E '^max_connections\s*=' "`$PG_TUNING" | awk -F'=' '{print `$2}' | tr -d ' ' | head -n1 || echo 0)
        if [ -n "`$CUR_MAX" ] && [ "`$CUR_MAX" -lt 450 ]; then
            echo "🐘 Menaikkan PostgreSQL max_connections (`$CUR_MAX -> 450) di `$PG_TUNING..."
            echo '$SudoPass' | sudo -S sed -i -E 's/^max_connections\s*=\s*[0-9]+/max_connections = 450/' "`$PG_TUNING"
            echo '$SudoPass' | sudo -S systemctl restart postgresql 2>/dev/null || true
        fi
    fi
fi

# Smart Physical-Core & RAM Auto-Sizing untuk PM2_INSTANCES (Mencegah Hyper-Threading Hybrid CPU & OOM)
LOGICAL_CPUS=`$(nproc 2>/dev/null || echo 4)
PHYS_CORES=`$(lscpu -p=CORE,SOCKET 2>/dev/null | grep -v '^#' | sort -u | wc -l || echo 0)
if [ "`$PHYS_CORES" -le 0 ]; then PHYS_CORES="`$LOGICAL_CPUS"; fi
TOTAL_RAM_MB=`$(free -m 2>/dev/null | awk '/^Mem:/{print `$2}' || echo 8192)
MAX_BY_RAM=`$(( (TOTAL_RAM_MB - 1800) / 900 ))
if [ "`$MAX_BY_RAM" -lt 2 ]; then MAX_BY_RAM=2; fi
OPTIMAL_INSTANCES="`$PHYS_CORES"
if [ "`$MAX_BY_RAM" -lt "`$OPTIMAL_INSTANCES" ]; then OPTIMAL_INSTANCES="`$MAX_BY_RAM"; fi
# Primary node menjalankan PostgreSQL + Redis + WA + Web, batasi maksimal 1 worker API agar DB tetap lega
if [ "$ClusterRole" = "primary" ] && [ "`$OPTIMAL_INSTANCES" -gt 1 ]; then
    OPTIMAL_INSTANCES=1
fi
echo "🧠 Smart Worker Sizing [$WorkerIP]: Logical=`$LOGICAL_CPUS | PhysicalCores=`$PHYS_CORES | RAM=`${TOTAL_RAM_MB}MB -> PM2_INSTANCES=`$OPTIMAL_INSTANCES"
if grep -q "^PM2_INSTANCES=" absenta_backend/.env; then
    sed -i "s|^PM2_INSTANCES=.*|PM2_INSTANCES=\"`$OPTIMAL_INSTANCES\"|g" absenta_backend/.env
else
    echo "PM2_INSTANCES=\"`$OPTIMAL_INSTANCES\"" >> absenta_backend/.env
fi

# Sinkronkan juga ke staging jika ada
if [ -d "${AppDir}-staging/absenta_backend" ]; then
    cp -f absenta_backend/.env "${AppDir}-staging/absenta_backend/.env" 2>/dev/null || true
fi

cd "$AppDir/absenta_backend"
if [ ! -d "node_modules" ]; then
    node -e '
    const fs = require("fs");
    if (fs.existsSync("package.json")) {
        const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
        if (p.dependencies && p.dependencies["redis-memory-server"]) delete p.dependencies["redis-memory-server"];
        if (p.devDependencies && p.devDependencies["redis-memory-server"]) delete p.devDependencies["redis-memory-server"];
        if (!p.dependencies) p.dependencies = {};
        p.dependencies["zod"] = "^3.23.8";
        if (!p.overrides) p.overrides = {};
        p.overrides["zod"] = "^3.23.8";
        fs.writeFileSync("package.json", JSON.stringify(p, null, 2));
    }
    ' || true
    export REDISMS_DISABLE_POSTINSTALL=1
    export PUPPETEER_SKIP_DOWNLOAD=true
    npm install --ignore-scripts --no-audit
    npm install zod@3.23.8 --save-exact --ignore-scripts --no-audit || true
    npm rebuild bcrypt 2>/dev/null || true
fi

PRISMA_CHANGED=0
if [ ! -d "node_modules/.prisma/client" ]; then
    PRISMA_CHANGED=1
elif [ -n "`$PREV_COMMIT" ] && [ "`$PREV_COMMIT" != "`$(git -C "$AppDir" rev-parse HEAD)" ]; then
    if git -C "$AppDir" diff --name-only "`$PREV_COMMIT" HEAD 2>/dev/null | grep -q '^absenta_backend/prisma/'; then
        PRISMA_CHANGED=1
    fi
fi

if [ -f /tmp/absenta_staging_backend_dist.tar.gz ]; then
    echo "⚡ Menggunakan artifak Backend dist tervalidasi dari Staging Gate (Zero Re-Compile)..."
    if [ "`$PRISMA_CHANGED" -eq 1 ]; then
        npx prisma generate
    fi
    rm -rf dist
    tar -xzf /tmp/absenta_staging_backend_dist.tar.gz -C "$AppDir/absenta_backend"
    rm -f /tmp/absenta_staging_backend_dist.tar.gz
else
    echo "Mem-build Backend di Node $WorkerIP..."
    npm run build
    echo "🔎 Memverifikasi sintaks dist sebelum PM2 reload [$WorkerIP]..."
    NODE_CHK_FAIL=0
    while IFS= read -r -d '' jsfile; do
        if ! node --check "`$jsfile" 2>/tmp/node_chk.err; then
            echo "❌ SYNTAX ERROR di `$jsfile:"
            cat /tmp/node_chk.err
            NODE_CHK_FAIL=1
        fi
    done < <(find dist -name '*.js' -print0)

    if [ "`$NODE_CHK_FAIL" -eq 1 ]; then
        echo "❌ Build tidak valid di $WorkerIP! Melakukan auto-rollback sebelum reload PM2..."
        cd "$AppDir"
        [ -n "`$PREV_COMMIT" ] && git reset --hard "`$PREV_COMMIT" 2>/dev/null || true
        if [ -d "absenta_backend/dist.bak" ]; then
            rm -rf absenta_backend/dist && mv absenta_backend/dist.bak absenta_backend/dist
        fi
        exit 1
    fi
fi

if [ "$ClusterRole" = "primary" ]; then
    cd "$AppDir/absenta_frontend"
    if [ -f /tmp/absenta_staging_frontend_dist.tar.gz ]; then
        echo "⚡ Menggunakan artifak Frontend dist dari Staging Gate..."
        rm -rf dist
        tar -xzf /tmp/absenta_staging_frontend_dist.tar.gz -C "$AppDir/absenta_frontend"
        rm -f /tmp/absenta_staging_frontend_dist.tar.gz
    elif [ -f "$AppDir/absenta_frontend/dist/index.html" ] && { [ -z "`$PREV_COMMIT" ] || ! git -C "$AppDir" diff --name-only "`$PREV_COMMIT" HEAD 2>/dev/null | grep -q '^absenta_frontend/'; }; then
        echo "⚡ SMART BUILD: Tidak ada perubahan pada absenta_frontend/, mempertahankan dist eksisting!"
    else
        echo "Mem-build Frontend Web di Primary Node ($WorkerIP)..."
        if [ ! -d "node_modules" ] || ! node -e "const p=require('./package.json');const fs=require('fs');for(const k of Object.keys(p.dependencies||{})){if(!fs.existsSync('node_modules/'+k))process.exit(1)}"; then
            npm install --ignore-scripts --no-audit
        fi
        NODE_OPTIONS="--max-old-space-size=4096" npm run build
    fi
    cd "$AppDir"
    pm2 startOrReload ecosystem.config.js --update-env
    pm2 scale "absenta-api:${BackendPort}" "`$OPTIMAL_INSTANCES" 2>/dev/null || true
else
    echo "Menjalankan Zero-Downtime PM2 Reload (CLUSTER_NODE_ROLE=$ClusterRole) di Secondary Worker Node ($WorkerIP)..."
    cd "$AppDir"
    pm2 delete absenta-redis "absenta-web:${FrontendPort}" 2>/dev/null || true
    if [ "$EnableWaStandby" != "true" ] && [ "$ClusterRole" != "wa-only" ]; then
        pm2 delete absenta-wa-service 2>/dev/null || true
    fi
    pm2 startOrReload ecosystem.config.js --update-env
    pm2 scale "absenta-api:${BackendPort}" "`$OPTIMAL_INSTANCES" 2>/dev/null || true
fi

# Idempoten PM2 Systemd Startup untuk Primary & Secondary (hanya pasang jika belum aktif)
if ! systemctl is-enabled "pm2-${TargetUser}" >/dev/null 2>&1; then
    echo '$SudoPass' | sudo -S env PATH=`${PATH}:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u ${TargetUser} --hp /home/${TargetUser} 2>/dev/null || \
    echo '$SudoPass' | sudo -S env PATH=`${PATH}:/usr/local/bin pm2 startup systemd -u ${TargetUser} --hp /home/${TargetUser} 2>/dev/null || true
fi

if [ "$ClusterRole" != "wa-only" ]; then
    echo "🩺 Rolling Health Gate: Memverifikasi API $WorkerIP merespons OK sebelum lanjut ke node berikutnya..."
    HEALTH_OK=0
    for attempt in `$(seq 1 15); do
        HTTP_CODE=`$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 2 "http://127.0.0.1:${BackendPort}/api/cluster/health" 2>/dev/null || echo "000")
        if [ "`$HTTP_CODE" = "200" ]; then
            HEALTH_OK=1
            break
        fi
        sleep 2
    done

    if [ "`$HEALTH_OK" -ne 1 ]; then
        echo "❌ ROLLING HEALTH GATE GAGAL di $WorkerIP (HTTP `$HTTP_CODE)! Memicu AUTO-ROLLBACK ke commit sebelumnya..."
        cd "$AppDir"
        if [ -n "`$PREV_COMMIT" ]; then
            git reset --hard "`$PREV_COMMIT" 2>/dev/null || true
        fi
        if [ -d "absenta_backend/dist.bak" ]; then
            rm -rf absenta_backend/dist && mv absenta_backend/dist.bak absenta_backend/dist
        fi
        if [ -d "absenta_frontend/dist.bak" ]; then
            rm -rf absenta_frontend/dist && mv absenta_frontend/dist.bak absenta_frontend/dist
        fi
        pm2 startOrReload ecosystem.config.js --update-env 2>/dev/null || true
        echo "🔄 Auto-Rollback selesai di $WorkerIP. Deploy cluster dihentikan agar node lain tetap aman!"
        exit 1
    fi
    echo "✅ Rolling Health Gate $WorkerIP OK (HTTP 200)!"
fi

rm -rf "$AppDir/absenta_backend/dist.bak" "$AppDir/absenta_frontend/dist.bak" 2>/dev/null || true

# Bersihkan proses absenta-api yatim (orphaned) di luar PM2 jlist agar tidak membocorkan koneksi PostgreSQL
LIVE_PM2_PIDS=`$(pm2 jlist 2>/dev/null | node -e "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.map(p=>p.pid).filter(Boolean).join('|'))}catch{}" 2>/dev/null || echo "")
if [ -n "`$LIVE_PM2_PIDS" ]; then
    ORPHAN_PIDS=`$(ps -eo pid,cmd 2>/dev/null | awk '`$2=="absenta-api"{print `$1}' | grep -Ev "^(`$LIVE_PM2_PIDS)$" || true)
    if [ -n "`$ORPHAN_PIDS" ]; then
        echo "🧹 Membersihkan proses absenta-api yatim (orphaned): `$ORPHAN_PIDS"
        kill -TERM `$ORPHAN_PIDS 2>/dev/null || true
        sleep 2
        kill -KILL `$ORPHAN_PIDS 2>/dev/null || true
    fi
fi

pm2 save
echo "✅ Node $WorkerIP ($ResolvedNodeName | Role: $ClusterRole) siap dan aktif!"
"@
        Invoke-RemoteBash -TargetIP $WorkerIP -ScriptContent $ProvisionWorkerScript
        Show-Log "✅ Node $WorkerIP ($ResolvedNodeName) berhasil dikonfigurasi & dijalankan!" "Green"
    }
}

# ── FASE 3B: PROVISIONING LIVEKIT SFU & MULTI-NODE ENV SYNC ──────────────────
if (-not $SwitchOnly -and -not [string]::IsNullOrWhiteSpace($LivekitScriptB64)) {
    Show-Log "Memasang/Memverifikasi LiveKit SFU Server (100+ Peserta) di Edge Node ($LoadBalancerNode)..." "Cyan"
    $lkSetupCmd = @"
set -e
echo '$LivekitScriptB64' | base64 -d > /tmp/setup-livekit-cluster.sh
chmod +x /tmp/setup-livekit-cluster.sh
echo '$SudoPass' | sudo -S bash /tmp/setup-livekit-cluster.sh
rm -f /tmp/setup-livekit-cluster.sh
"@
    Invoke-RemoteBash -TargetIP $LoadBalancerNode -ScriptContent $lkSetupCmd
    $lkCredOut = & ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 -o LogLevel=ERROR "${TargetUser}@${LoadBalancerNode}" "grep -E '^\s+absenta_' /etc/livekit.yaml 2>/dev/null | head -n 1 || true"
    $lkLine = ($lkCredOut | Out-String).Trim()
    if ($lkLine -match '([a-zA-Z0-9_]+)\s*:\s*([a-zA-Z0-9]+)') {
        $lkKey = $matches[1]
        $lkSecret = $matches[2]
        foreach ($nodeIp in $ApiNodes) {
            $syncLkEnv = @"
ENV_FILE="$AppDir/absenta_backend/.env"
if [ -f "`$ENV_FILE" ]; then
    sed -i '/^LIVEKIT_URL=/d;/^LIVEKIT_PUBLIC_URL=/d;/^LIVEKIT_API_KEY=/d;/^LIVEKIT_API_SECRET=/d' "`$ENV_FILE"
    echo "LIVEKIT_URL=ws://${LoadBalancerNode}:7880" >> "`$ENV_FILE"
    echo "LIVEKIT_PUBLIC_URL=auto" >> "`$ENV_FILE"
    echo "LIVEKIT_API_KEY=${lkKey}" >> "`$ENV_FILE"
    echo "LIVEKIT_API_SECRET=${lkSecret}" >> "`$ENV_FILE"
    pm2 restart absenta-api:$BackendPort --update-env 2>/dev/null || true
fi
"@
            Invoke-RemoteBash -TargetIP $nodeIp -ScriptContent $syncLkEnv
        }
        Show-Log " ✅ LiveKit SFU aktif di $LoadBalancerNode & kredensial tersinkron ke seluruh $($ApiNodes.Count) API node." "Green"
    }
}

# ── FASE 4: DYNAMIC CADDY LOAD BALANCER & EASYTUNNEL EDGE ROUTER ─────────────
Show-Header "FASE 4: SMART MULTI-APP CADDY LOAD BALANCER ($LoadBalancerNode)"

# Jika target upstream berada di mesin Load Balancer yang sama, gunakan 127.0.0.1:$BackendPort agar zero network hop
$UpstreamList = @()
foreach ($ip in $ApiNodes) {
    if ($ip -eq $LoadBalancerNode) {
        $UpstreamList += "127.0.0.1:${BackendPort}"
    } else {
        $UpstreamList += "${ip}:${BackendPort}"
    }
}
$UpstreamTargets = ($UpstreamList | Select-Object -Unique) -join " "
$PrimaryEdgeHost = if ($LoadBalancerNode -eq $DbNode) { "127.0.0.1" } else { $DbNode }
Show-Log "Menyusun Dynamic Upstream Caddy Load Balancer: [$UpstreamTargets]" "Cyan"

$CaddyLbScript = @"
set -e
echo "1. Mendeteksi domain aktif secara dinamis..."
TARGET_DOMAIN="$TargetDomain"
if [ -z "`$TARGET_DOMAIN" ]; then
    TARGET_DOMAIN=`$(grep -E "^(MAIN_DOMAIN|PUBLIC_DOMAIN_BASE|TENANT_BASE_DOMAIN)=" "$AppDir/absenta_backend/.env" 2>/dev/null | head -n 1 | cut -d'=' -f2- | tr -d '\"'\'' ' || true)
fi
if [ -z "`$TARGET_DOMAIN" ] && [ -f /etc/caddy/Caddyfile ]; then
    TARGET_DOMAIN=`$(sed -n '/# === BEGIN PROJECT: absenta ===/,/# === END PROJECT: absenta ===/p' /etc/caddy/Caddyfile 2>/dev/null | grep -oE 'https?://[a-zA-Z0-9.-]+' | head -n 1 | sed 's|https\?://||;s|^\*\.||' || true)
fi
if [ -z "`$TARGET_DOMAIN" ]; then
    echo "ERROR: Gagal mendeteksi MAIN_DOMAIN dari .env maupun Caddyfile."
    exit 1
fi
echo "   Deploy Scenario     : $DeployScenario"
echo "   Domain Cluster Aktif: `$TARGET_DOMAIN"
echo "   Daftar Upstream API : $UpstreamTargets"

# Tentukan baris TLS & Host Header berdasarkan DEPLOY_SCENARIO (onpremise / saas-local / saas-public)
TLS_DIRECTIVE="tls internal"
USE_AUTO_HTTPS_OFF="true"
CADDY_HTTP_HOSTS="http://`$TARGET_DOMAIN, http://*.`$TARGET_DOMAIN, :80"
CADDY_HTTPS_HOSTS="https://`$TARGET_DOMAIN, https://*.`$TARGET_DOMAIN"

if [ -f "/etc/caddy/ssl/cert.pem" ] && [ -f "/etc/caddy/ssl/key.pem" ]; then
    TLS_DIRECTIVE="tls /etc/caddy/ssl/cert.pem /etc/caddy/ssl/key.pem"
    USE_AUTO_HTTPS_OFF="true"
elif [ "$DeployScenario" = "saas-public" ]; then
    # Pada saas-public (Cloud VPS IP Publik langsung tanpa sync-ssl.sh), gunakan Let's Encrypt otomatis
    TLS_DIRECTIVE="# Public Let's Encrypt / ZeroSSL automated certificate (saas-public)"
    USE_AUTO_HTTPS_OFF="false"
    CADDY_HTTP_HOSTS="http://`$TARGET_DOMAIN, :80"
    CADDY_HTTPS_HOSTS="https://`$TARGET_DOMAIN"
fi

cat << EOF_CADDY_CLUSTER > /tmp/caddy_absenta_block.conf
`$CADDY_HTTP_HOSTS {
    @hashedAssets path /assets/*
    header @hashedAssets Cache-Control "public, max-age=31536000, immutable"

    # Pinning manajemen WireGuard EasyTunnel, Network & Dapodik Web Service ke Primary Edge Node (${PrimaryEdgeHost}:${BackendPort})
    reverse_proxy /api/system/easy-tunnel* ${PrimaryEdgeHost}:${BackendPort}
    reverse_proxy /api/system/network* ${PrimaryEdgeHost}:${BackendPort}
    reverse_proxy /api/dapodik* ${PrimaryEdgeHost}:${BackendPort}

    # LiveKit SFU WebSocket Signaling Proxy (100+ Peserta)
    handle_path /livekit* {
        reverse_proxy 127.0.0.1:7880
    }

    # Multi-Node Horizontal Load Balancer untuk REST API
    reverse_proxy /api/* $UpstreamTargets {
        lb_policy least_conn
        lb_try_duration 2s
        lb_retries 2
        health_uri /api/cluster/health
        health_interval 10s
        health_timeout 3s
        fail_duration 10s
        header_up X-Access-Gateway {http.request.header.X-Access-Gateway}
        header_up X-Wireguard-Tunnel {http.request.header.X-Wireguard-Tunnel}
        header_up X-Absenta-Access-Source {http.request.header.X-Absenta-Access-Source}
    }

    # Multi-Node Sticky Load Balancer untuk Socket.IO WebSocket (per-browser cookie + least_conn fallback)
    reverse_proxy /socket.io/* $UpstreamTargets {
        lb_policy cookie absenta_ws {
            fallback least_conn
        }
        lb_try_duration 2s
        lb_retries 1
        health_uri /api/cluster/health
        health_interval 10s
        health_timeout 3s
        fail_duration 10s
        header_up X-Access-Gateway {http.request.header.X-Access-Gateway}
    }

    reverse_proxy /absenta-storage/* ${PrimaryEdgeHost}:${S3Port}
    reverse_proxy ${PrimaryEdgeHost}:${FrontendPort}
    encode gzip zstd
}

`$CADDY_HTTPS_HOSTS {
    @hashedAssets path /assets/*
    header @hashedAssets Cache-Control "public, max-age=31536000, immutable"

    # Pinning manajemen WireGuard EasyTunnel, Network & Dapodik Web Service ke Primary Edge Node (${PrimaryEdgeHost}:${BackendPort})
    reverse_proxy /api/system/easy-tunnel* ${PrimaryEdgeHost}:${BackendPort}
    reverse_proxy /api/system/network* ${PrimaryEdgeHost}:${BackendPort}
    reverse_proxy /api/dapodik* ${PrimaryEdgeHost}:${BackendPort}

    # LiveKit SFU WebSocket Signaling Proxy (100+ Peserta)
    handle_path /livekit* {
        reverse_proxy 127.0.0.1:7880
    }

    # Multi-Node Horizontal Load Balancer untuk REST API
    reverse_proxy /api/* $UpstreamTargets {
        lb_policy least_conn
        lb_try_duration 2s
        lb_retries 2
        health_uri /api/cluster/health
        health_interval 10s
        health_timeout 3s
        fail_duration 10s
        header_up X-Access-Gateway {http.request.header.X-Access-Gateway}
        header_up X-Wireguard-Tunnel {http.request.header.X-Wireguard-Tunnel}
        header_up X-Absenta-Access-Source {http.request.header.X-Absenta-Access-Source}
    }

    # Multi-Node Sticky Load Balancer untuk Socket.IO WebSocket (per-browser cookie + least_conn fallback)
    reverse_proxy /socket.io/* $UpstreamTargets {
        lb_policy cookie absenta_ws {
            fallback least_conn
        }
        lb_try_duration 2s
        lb_retries 1
        health_uri /api/cluster/health
        health_interval 10s
        health_timeout 3s
        fail_duration 10s
        header_up X-Access-Gateway {http.request.header.X-Access-Gateway}
    }

    reverse_proxy /absenta-storage/* ${PrimaryEdgeHost}:${S3Port}
    reverse_proxy ${PrimaryEdgeHost}:${FrontendPort}
    encode gzip zstd
    `$TLS_DIRECTIVE
}
EOF_CADDY_CLUSTER

echo "2. Menggabungkan blok Load Balancer ke /etc/caddy/Caddyfile (Smart Multi-App Merger)..."
echo '$SudoPass' | sudo -S cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak 2>/dev/null || true

echo '$SudoPass' | sudo -S python3 -c "
import os, re
caddy_file = '/etc/caddy/Caddyfile'
content = ''
if os.path.exists(caddy_file):
    try:
        with open(caddy_file, 'r') as f:
            content = f.read()
    except Exception:
        content = ''

content = re.sub(r'# === BEGIN PROJECT: absenta ===.*?# === END PROJECT: absenta ===\n?', '', content, flags=re.DOTALL).strip()
use_auto_off = '$USE_AUTO_HTTPS_OFF' == 'true'
if use_auto_off and 'auto_https' not in content:
    content = '{\n    auto_https off\n}\n\n' + content.lstrip()

with open('/tmp/caddy_base.txt', 'w') as f:
    f.write(content.strip() + '\n\n' if content.strip() else '')
"

{
    cat /tmp/caddy_base.txt 2>/dev/null || true
    echo "# === BEGIN PROJECT: absenta ==="
    cat /tmp/caddy_absenta_block.conf
    echo ""
    echo "# === END PROJECT: absenta ==="
} > /tmp/Caddyfile.merged

echo '$SudoPass' | sudo -S cp /tmp/Caddyfile.merged /etc/caddy/Caddyfile
echo '$SudoPass' | sudo -S rm -f /tmp/caddy_base.txt /tmp/caddy_absenta_block.conf /tmp/Caddyfile.merged 2>/dev/null || true

echo "3. Memvalidasi & me-reload Caddy Load Balancer (Zero-Downtime)..."
if echo '$SudoPass' | sudo -S caddy validate --config /etc/caddy/Caddyfile; then
    echo "✅ Validasi Caddyfile Load Balancer BERHASIL!"
    echo '$SudoPass' | sudo -S systemctl reload caddy 2>/dev/null || echo '$SudoPass' | sudo -S systemctl restart caddy 2>/dev/null || true
else
    echo "❌ Validasi Caddyfile gagal! Memulihkan /etc/caddy/Caddyfile.bak..."
    echo '$SudoPass' | sudo -S cp /etc/caddy/Caddyfile.bak /etc/caddy/Caddyfile 2>/dev/null || true
    exit 1
fi
"@

Invoke-RemoteBash -TargetIP $LoadBalancerNode -ScriptContent $CaddyLbScript
Show-Log "✅ Dynamic Caddy Load Balancer aktif dengan upstream: $UpstreamTargets!" "Green"

if (-not $SwitchOnly -and ($WorkerNodesToProvision -notcontains $LoadBalancerNode)) {
    Show-Log "Menyelaraskan Zona Waktu ($ClusterTimezone) & NTP pada Dedicated Load Balancer ($LoadBalancerNode)..." "Cyan"
    $LbTimeSyncScript = @"
set -e
echo '$SudoPass' | sudo -S timedatectl set-timezone "$ClusterTimezone" 2>/dev/null || echo '$SudoPass' | sudo -S ln -sf "/usr/share/zoneinfo/$ClusterTimezone" /etc/localtime || true
if ! command -v chronyc >/dev/null 2>&1; then
    echo '$SudoPass' | sudo -S DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y chrony >/dev/null 2>&1 || true
fi
if command -v chronyc >/dev/null 2>&1; then
    echo '$SudoPass' | sudo -S systemctl disable --now systemd-timesyncd 2>/dev/null || true
    echo '$SudoPass' | sudo -S systemctl enable --now chrony 2>/dev/null || echo '$SudoPass' | sudo -S systemctl enable --now chronyd 2>/dev/null || true
    echo '$SudoPass' | sudo -S chronyc -a makestep >/dev/null 2>&1 || true
else
    echo '$SudoPass' | sudo -S systemctl enable --now systemd-timesyncd 2>/dev/null || true
    echo '$SudoPass' | sudo -S timedatectl set-ntp true 2>/dev/null || true
fi
echo "🕒 Dedicated LB [$LoadBalancerNode] TZ=`$(timedatectl show -p Timezone --value 2>/dev/null || echo unknown) | NTP=`$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown)"
"@
    Invoke-RemoteBash -TargetIP $LoadBalancerNode -ScriptContent $LbTimeSyncScript
}

# ── FASE 5: VERIFIKASI KESEHATAN CLUSTER ─────────────────────────────────────
Show-Header "FASE 5: VERIFIKASI LIVE HEALTH & CLOCK SKEW SELURUH NODE CLUSTER"
foreach ($ApiIP in $ApiNodes) {
    $HealthJson = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=8 "${TargetUser}@${ApiIP}" "curl -s --connect-timeout 3 http://127.0.0.1:${BackendPort}/api/cluster/health || echo 'OFFLINE'")
    Show-Log " • Node [$ApiIP] -> $HealthJson" "Green"
}

$ClockProbeB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes('TZ_VAL=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC); NTP_VAL=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown); EP_VAL=$(date +%s%3N 2>/dev/null || echo 0); printf "%s|%s|%s\n" "$TZ_VAL" "$NTP_VAL" "$EP_VAL"'))
$ClockSamples = @()
foreach ($NodeIP in $AllNodes) {
    $t0 = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $ClockRaw = (& ssh -n -i "$KeyPath" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=6 "${TargetUser}@${NodeIP}" "echo '$ClockProbeB64' | base64 -d | bash" 2>$null)
    $t1 = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $parts = ($ClockRaw -split '\|')
    $nodeTz = if ($parts.Count -ge 1 -and $parts[0]) { $parts[0].Trim() } else { "unknown" }
    $nodeNtp = if ($parts.Count -ge 2 -and $parts[1]) { $parts[1].Trim() } else { "unknown" }
    $nodeEpoch = 0L
    if ($parts.Count -ge 3) { [long]::TryParse($parts[2].Trim(), [ref]$nodeEpoch) | Out-Null }
    $localMid = [long](($t0 + $t1) / 2)
    $offsetMs = if ($nodeEpoch -gt 0) { $nodeEpoch - $localMid } else { $null }
    $ClockSamples += [PSCustomObject]@{ IP = $NodeIP; TZ = $nodeTz; NTP = $nodeNtp; OffsetMs = $offsetMs }
}

$ValidOffsets = @($ClockSamples | Where-Object { $null -ne $_.OffsetMs } | ForEach-Object { $_.OffsetMs })
$MaxSkewMs = if ($ValidOffsets.Count -ge 2) {
    (($ValidOffsets | Measure-Object -Maximum).Maximum - ($ValidOffsets | Measure-Object -Minimum).Minimum)
} else { 0 }

$HasClockIssue = $false
foreach ($s in $ClockSamples) {
    $skewLabel = if ($null -ne $s.OffsetMs) { "$($s.OffsetMs) ms vs local" } else { "N/A" }
    $isWarn = ($s.TZ -ne $ClusterTimezone) -or ($s.NTP -ne "yes")
    if ($isWarn) { $HasClockIssue = $true }
    $col = if ($isWarn) { "Yellow" } else { "Cyan" }
    Show-Log " 🕒 Clock [$($s.IP)] -> TZ=$($s.TZ) | NTPSync=$($s.NTP) | Offset=$skewLabel" $col
}

if ($MaxSkewMs -gt 1000 -or $HasClockIssue) {
    Show-Log " ⚠️ PERINGATAN CLOCK CLUSTER: MaxSkew=${MaxSkewMs} ms | TargetTZ=$ClusterTimezone (periksa NTP / UDP 123 jika selisih >1000 ms atau NTPSync != yes)" "Yellow"
} else {
    Show-Log " ✅ Sinkronisasi Jam Cluster OK: Δ Max Skew antar-node = ${MaxSkewMs} ms | TargetTZ=$ClusterTimezone" "Green"
}

Show-Header "ABSENTA MULTI-NODE CLUSTER ORCHESTRATION SUKSES! 🚀"
Show-Log " • Total API Worker Nodes : $($ApiNodes.Count) Node ($($ApiNodes -join ', '))" "White"
Show-Log " • Load Balancer Upstreams: $UpstreamTargets (Health Check: /api/cluster/health)" "White"
Show-Log " • Primary State Node     : $DbNode (PG:$PgPort, Redis:$RedisPort, MinIO:$S3Port)" "White"
Show-Log "==========================================================================" "Cyan"
Show-Log "Log deploy cluster disimpan di: $LOG_FILE" "Cyan"

Stop-Transcript

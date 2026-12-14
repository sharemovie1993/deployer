[CmdletBinding()]
param (
    [Parameter(Mandatory = $false)]
    [string]$TargetIP = "",

    [Parameter(Mandatory = $false)]
    [string]$TargetUser = "asepsuryadi",

    [Parameter(Mandatory = $false)]
    [string]$Password = "",

    [Parameter(Mandatory = $false)]
    [string]$KeyName = "nginxonly.pem",

    [Parameter(Mandatory = $false)]
    [switch]$Silent = $false
)

$ErrorActionPreference = "Stop"

$LOG_FILE = "$PSScriptRoot\logs\ssh-setup-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
$LOG_DIR = Split-Path -Parent $LOG_FILE
if (-not (Test-Path $LOG_DIR)) { New-Item -ItemType Directory -Path $LOG_DIR -Force | Out-Null }
Start-Transcript -Path $LOG_FILE -Append -Force | Out-Null

function Show-Log {
    param ([string]$Message, $Color = "Cyan")
    $Timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$Timestamp] $Message" -ForegroundColor $Color
}

function Show-Header {
    param ($Title)
    if (-not $Silent) { Clear-Host }
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "      $Title" -ForegroundColor Yellow -Bold
    Write-Host "==========================================================" -ForegroundColor Cyan
}

Show-Header "REGISTRASI SSH KEY (REMOTE)"
Write-Host "Script ini akan mendaftarkan public key dari nginxonly.pem ke VPS target."
Write-Host "Agar Anda dapat melakukan deployment remote tanpa mengetik password terus-menerus." -ForegroundColor Green
Write-Host "----------------------------------------------------------"

if ([string]::IsNullOrWhiteSpace($TargetIP)) {
    $TargetIP = (Read-Host "Masukkan IP VPS Target (Contoh: 10.10.10.163)").Trim()
}

if ([string]::IsNullOrWhiteSpace($TargetIP)) {
    Write-Host "Error: IP Target tidak boleh kosong!" -ForegroundColor Red
    Stop-Transcript
    exit 1
}

if ([string]::IsNullOrWhiteSpace($TargetUser) -or $TargetUser -eq "asepsuryadi") {
    $inputUser = (Read-Host "Masukkan Username VPS Target [Default: asep]").Trim()
    $TargetUser = if ([string]::IsNullOrWhiteSpace($inputUser)) { "asep" } else { $inputUser }
}

$resolvedKey = if ([string]::IsNullOrWhiteSpace($KeyName) -or $KeyName -eq "upload") { "nginxonly.pem" } else { $KeyName.Trim() }
$KEY_FILE = if ([System.IO.Path]::IsPathRooted($resolvedKey)) { $resolvedKey } else { Join-Path $PSScriptRoot $resolvedKey }
$KEY_LABEL = Split-Path -Leaf $KEY_FILE
if (-not (Test-Path $KEY_FILE)) {
    throw "Kunci private $KEY_LABEL tidak ditemukan di: $KEY_FILE"
}

# 1. Ekstrak Public Key secara lokal di Windows
Show-Log "Mengekstrak public key dari $KEY_LABEL..."
$pubKey = (ssh-keygen -y -f "$KEY_FILE").Trim()
if ([string]::IsNullOrWhiteSpace($pubKey)) {
    throw "Gagal mengekstrak public key dari $KEY_LABEL!"
}

# 2. Amankan permission SSH Key lokal di Windows agar tidak didecline OpenSSH
$SAFE_KEY = Join-Path $env:TEMP "safe-ssh-setup-key.pem"
Remove-Item $SAFE_KEY -Force -ErrorAction SilentlyContinue
Get-Content -Path $KEY_FILE | Set-Content -Path $SAFE_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_KEY -AclObject $acl

# 3. Jalankan perintah append remote (idempoten, tidak menduplikasi key)
Show-Log "Menghubungkan ke VPS ($TargetUser@$TargetIP) untuk mendaftarkan public key..."
$remoteCmd = "mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '$pubKey' ~/.ssh/authorized_keys || echo '$pubKey' >> ~/.ssh/authorized_keys)"

if (-not [string]::IsNullOrEmpty($Password)) {
    Show-Log "Menggunakan password SSH yang diberikan UI (non-interaktif via SSH_ASKPASS)..." -ForegroundColor Yellow
    $askPassScript = Join-Path $env:TEMP ("askpass-" + [guid]::NewGuid().ToString("N") + ".cmd")
    try {
        Set-Content -Path $askPassScript -Value "@echo off`r`npowershell -NoProfile -Command `"[Console]::Out.WriteLine(`$env:_DEPLOYER_SSH_PASS)`"" -Encoding ASCII
        $env:_DEPLOYER_SSH_PASS = $Password
        $env:SSH_ASKPASS = $askPassScript
        $env:SSH_ASKPASS_REQUIRE = "force"
        $env:DISPLAY = "dummy:0"

        & ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -o PreferredAuthentications=password,keyboard-interactive -o PubkeyAuthentication=no "${TargetUser}@${TargetIP}" "$remoteCmd"
    } finally {
        Remove-Item Env:_DEPLOYER_SSH_PASS -ErrorAction SilentlyContinue
        Remove-Item Env:SSH_ASKPASS -ErrorAction SilentlyContinue
        Remove-Item Env:SSH_ASKPASS_REQUIRE -ErrorAction SilentlyContinue
        Remove-Item Env:DISPLAY -ErrorAction SilentlyContinue
        Remove-Item -Path $askPassScript -Force -ErrorAction SilentlyContinue
    }
} else {
    Show-Log "Silakan masukkan password SSH user '$TargetUser' saat diminta:" -ForegroundColor Yellow
    & ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 "${TargetUser}@${TargetIP}" "$remoteCmd"
}

if ($LASTEXITCODE -ne 0) {
    throw "Registrasi SSH Key gagal. Pastikan password yang Anda masukkan benar."
}

Show-Header "REGISTRASI SSH KEY SELESAI"
Show-Log "Public key dari $KEY_LABEL berhasil didaftarkan di VPS!" "Green"
Show-Log "Sekarang Anda dapat login dan mendeploy secara remote tanpa password menggunakan key tersebut." "Green"
Write-Host ""
Write-Host "Seluruh jalannya proses ini telah dicatat di berkas log:" -ForegroundColor Yellow
Write-Host " -> $LOG_FILE" -ForegroundColor Cyan
Write-Host ""
Stop-Transcript | Out-Null
if (-not $Silent) {
    Read-Host "Tekan [ENTER] untuk kembali ke menu utama..."
}

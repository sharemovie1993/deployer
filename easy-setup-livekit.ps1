# ==============================================================================
# Script Otomasi PowerShell 1-Click Install LiveKit SFU Server (100+ Peserta)
# ==============================================================================
$ErrorActionPreference = "Stop"

function Show-Log {
    param ($Message, $Color = "Cyan")
    $Timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$Timestamp] $Message" -ForegroundColor $Color
}

$LOG_FILE = "$PSScriptRoot\livekit-setup-$(Get-Date -Format 'yyyy-MM-dd-HHmmss').log"
Start-Transcript -Path $LOG_FILE -Append -Force | Out-Null

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   PEMASANGAN LIVEKIT SFU SERVER ABSENTA (100+ PESERTA)   " -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan

$TARGET_IP = (Read-Host "Masukkan IP VPS/Node Target (Contoh: 10.10.10.116)").Trim()
$TARGET_USER = (Read-Host "Masukkan SSH User (Default: asep)").Trim()
if ([string]::IsNullOrWhiteSpace($TARGET_USER)) { $TARGET_USER = "asep" }

Write-Host "Pilih SSH Key untuk VPS tersebut:"
Write-Host " 1) nginxonly.pem"
Write-Host " 2) ls-key.pem"
Write-Host " 3) Input path file manual..."
$keyChoice = Read-Host "Pilih opsi [1-3]"

$KEY_FILE = ""
if ($keyChoice -eq "1") { $KEY_FILE = Join-Path $PSScriptRoot "nginxonly.pem" }
elseif ($keyChoice -eq "2") { $KEY_FILE = Join-Path $PSScriptRoot "ls-key.pem" }
elseif ($keyChoice -eq "3") { $KEY_FILE = (Read-Host "Masukkan path absolut file .pem").Trim() }
else { throw "Pilihan key tidak valid." }

if (-not (Test-Path $KEY_FILE)) {
    throw "SSH Key tidak ditemukan di: $KEY_FILE"
}

$SAFE_KEY = Join-Path $env:TEMP "safe-livekit-key.pem"
Remove-Item $SAFE_KEY -Force -ErrorAction SilentlyContinue
Get-Content -Path $KEY_FILE | Set-Content -Path $SAFE_KEY
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.WindowsIdentity]::GetCurrent().Name, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -Path $SAFE_KEY -AclObject $acl

Show-Log "Mengunggah script setup-livekit.sh ke VPS..."
$LOCAL_SETUP = Join-Path $PSScriptRoot "setup-livekit.sh"
& scp -i "$SAFE_KEY" -o StrictHostKeyChecking=no "$LOCAL_SETUP" "${TARGET_USER}@${TARGET_IP}:/tmp/setup-livekit.sh" 2>$null

Show-Log "Mengeksekusi instalasi LiveKit SFU di remote VPS ($TARGET_IP)..."
& ssh -i "$SAFE_KEY" -o StrictHostKeyChecking=no -t "${TARGET_USER}@${TARGET_IP}" "sudo bash /tmp/setup-livekit.sh"

Remove-Item $SAFE_KEY -Force -ErrorAction SilentlyContinue
Stop-Transcript | Out-Null
Show-Log "Proses instalasi LiveKit SFU selesai dengan sukses!" "Green"

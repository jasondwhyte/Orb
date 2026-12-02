$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$installer = Get-ChildItem -Path (Join-Path $root 'release') -Filter 'Orb Setup *.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1

if ($installer) {
    Write-Host "[Orb] Running silent per-user Windows installer: $($installer.FullName)"
    $proc = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
    if ($proc.ExitCode -ne 0) {
        throw "Installer exited with code $($proc.ExitCode)"
    }
    Write-Host "[Orb] Installed via NSIS installer."
    exit 0
}

$unpacked = Join-Path $root 'release\win-unpacked'
if (-not (Test-Path (Join-Path $unpacked 'Orb.exe'))) {
    throw "Neither NSIS installer nor release\win-unpacked\Orb.exe found. Run 'pnpm run package:nsis' or 'pnpm run package:dir' first."
}

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\Orb'
Write-Host "[Orb] Installing unpacked build -> $installDir"
Get-Process Orb, OrbEngine -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400
if (Test-Path $installDir) { Remove-Item -Recurse -Force $installDir }
Copy-Item -Recurse -Force $unpacked $installDir

$exePath = Join-Path $installDir 'Orb.exe'
$icoPath = Join-Path $installDir 'resources\assets\orb.ico'
$wsh = New-Object -ComObject WScript.Shell

foreach ($lnkPath in @(
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Orb.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Orb.lnk')
)) {
    $sc = $wsh.CreateShortcut($lnkPath)
    $sc.TargetPath = $exePath
    $sc.WorkingDirectory = $installDir
    if (Test-Path $icoPath) { $sc.IconLocation = $icoPath }
    $sc.Description = 'Orb — Multi-Network Ping, Discovery & Spatial Telemetry Observatory'
    $sc.Save()
}

Write-Host "[Orb] Installed cleanly to $exePath with Start Menu & Desktop shortcuts."

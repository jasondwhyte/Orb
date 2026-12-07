# End-to-end proof of silent updates on real Windows. Run after `pnpm run build`:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/update-e2e.ps1
#
# It builds two installers (the current version and a pretend newer one) that trust a throwaway key and a feed on
# 127.0.0.1, installs the current one for this user, and then checks both ways an update gets applied:
#   1. The user closes the app: the installer runs unseen after it has shut down, and the app stays closed.
#   2. The app is killed with an update waiting (as at shutdown): the next launch installs it and reopens.
# Nothing may show a window or ask a question on the way. It installs and uninstalls the app for the current user.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$product = $pkg.build.productName
$current = $pkg.version
$next = '99.0.0'
$port = 8377
$feedUrl = "http://127.0.0.1:$port/"
$work = Join-Path $root 'release\update-e2e'
$feed = Join-Path $work 'feed'
$updates = Join-Path $env:APPDATA "$($pkg.name)\updates"
$server = $null

function Step($text) { Write-Host "`n=== $text" -ForegroundColor Cyan }

function Get-Install {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -eq $product -or $_.DisplayName -like "$product *" } | Select-Object -First 1
}

function Get-InstalledVersion { $i = Get-Install; if ($i) { $i.DisplayVersion } }

function Get-App { Get-Process -Name $product -ErrorAction SilentlyContinue }

function Stop-App {
  Get-App | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name OrbEngine -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

function Wait-Until([string]$what, [int]$seconds, [scriptblock]$test) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $test) { Write-Host "ok: $what"; return }
    Start-Sleep -Seconds 2
  }
  Write-Host "--- feed log"; Get-Content (Join-Path $work 'feed.log') -ErrorAction SilentlyContinue | Write-Host
  Write-Host "--- staged files"; Get-ChildItem $updates -ErrorAction SilentlyContinue | Out-String | Write-Host
  Write-Host "--- installed version: $(Get-InstalledVersion)"
  throw "Timed out after $seconds s waiting until $what"
}

function Build-Installer([string]$version, [string]$publicKey) {
  # Out-Host keeps the build log out of this function's return value.
  pnpm exec electron-builder --win nsis --publish never "-c.extraMetadata.version=$version" `
    "-c.extraMetadata.updates.feedUrl=$feedUrl" "-c.extraMetadata.updates.publicKey=$publicKey" | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "electron-builder failed for $version" }
  $exe = Join-Path $root "release\$product-Setup-$version.exe"
  if (-not (Test-Path $exe)) { throw "Expected installer $exe was not built" }
  return $exe
}

function Start-App {
  $install = Get-Install
  if (-not $install) { throw "$product is not installed" }
  # The uninstall entry names the uninstaller, which sits next to the app.
  if ($install.UninstallString -notmatch '^"([^"]+)"') { throw "Can't read the install folder from '$($install.UninstallString)'" }
  $exe = Join-Path (Split-Path -Parent $Matches[1]) "$product.exe"
  if (-not (Test-Path $exe)) { throw "No $exe" }
  Start-Process -FilePath $exe
}

function Install-Old([string]$installer) {
  Stop-App
  $p = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "The $current installer exited with $($p.ExitCode)" }
  if ((Get-InstalledVersion) -ne $current) { throw "Expected $current to be installed, found '$(Get-InstalledVersion)'" }
  Remove-Item -Recurse -Force $updates -ErrorAction SilentlyContinue
}

function Wait-Staged {
  Wait-Until "version $next is downloaded and verified in the background" 180 { Test-Path (Join-Path $updates 'pending.json') }
  if (-not (Get-App)) { throw "$product stopped while downloading the update; it should keep running" }
  if ((Get-InstalledVersion) -ne $current) { throw 'The update was installed while the app was still in use' }
}

function Wait-Updated {
  Wait-Until "version $next is installed" 240 { (Get-InstalledVersion) -eq $next }
  Wait-Until "$product is running again" 120 { [bool](Get-App) }
  # Only a copy that is itself version $next clears the staged installer, so this shows the new version is what runs.
  Wait-Until "the new version cleaned up the downloaded installer" 120 { -not (Test-Path (Join-Path $updates 'pending.json')) }
  if (-not (Get-Process -Name OrbEngine -ErrorAction SilentlyContinue)) { throw 'The probe engine is not running after the update' }
}

# By default closing the window only hides the app in the tray. Turn that off in its settings, so that closing
# the window quits it the way "Quit" in the tray menu does. The app must not be running.
function Set-QuitOnClose {
  $db = Join-Path $env:APPDATA "$($pkg.name)\data\orb.db"
  if (-not (Test-Path $db)) { throw "No settings database at $db" }
  $script = Join-Path $work 'quit-on-close.mjs'
  @'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2]);
const row = db.prepare('SELECT value FROM kv WHERE key = ?').get('settings');
const settings = { ...(row ? JSON.parse(row.value) : {}), minimizeToTray: false };
db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('settings', JSON.stringify(settings));
db.close();
'@ | Set-Content -Path $script -Encoding utf8
  node $script $db
  if ($LASTEXITCODE -ne 0) { throw 'Could not change the minimize-to-tray setting' }
}

# Closes the app's window the way clicking its X does, and waits for the app to exit by itself.
function Close-App {
  $main = Get-App | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $main) { throw "$product has no window to close" }
  if (-not $main.CloseMainWindow()) { throw "$product did not accept the close request" }
  Wait-Until "$product quit by itself after its window was closed" 60 { -not (Get-App) }
}

try {
  Step 'Build the two installers'
  $keys = node scripts/update-keys.mjs --json | ConvertFrom-Json
  New-Item -ItemType Directory -Force $feed | Out-Null
  $newInstaller = Build-Installer $next $keys.publicKey
  Move-Item -Force $newInstaller $feed
  $env:UPDATE_SIGNING_KEY = $keys.privateKey
  $env:UPDATE_PUBLIC_KEY = $keys.publicKey
  node scripts/make-update-manifest.mjs (Join-Path $feed (Split-Path -Leaf $newInstaller)) --version $next | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'make-update-manifest failed' }
  $oldInstaller = Join-Path $work "$product-Setup-$current.exe"
  Move-Item -Force (Build-Installer $current $keys.publicKey) $oldInstaller

  Step 'Serve the feed'
  $server = Start-Process node -ArgumentList 'scripts/serve-update-feed.mjs', "`"$feed`"", $port -PassThru -NoNewWindow `
    -RedirectStandardOutput (Join-Path $work 'feed.log')

  Step "1. Install $current, let it find $next, then close the app"
  Install-Old $oldInstaller
  # A first, short run creates the settings database; it ends before the first update check (30 s after launch).
  Start-App
  Wait-Until 'the app created its settings database' 16 { Test-Path (Join-Path $env:APPDATA "$($pkg.name)\data\orb.db") }
  Start-Sleep -Seconds 2
  Stop-App
  if (Test-Path (Join-Path $updates 'pending.json')) { throw 'The update was staged before the test was ready for it' }
  Set-QuitOnClose
  Start-App
  Wait-Staged
  Close-App
  Wait-Until "version $next was installed after the app closed" 240 { (Get-InstalledVersion) -eq $next }
  Start-Sleep -Seconds 10
  if (Get-App) { throw "$product was reopened after a silent update on close; it should stay closed" }
  Start-App
  Wait-Updated

  Step "2. Install $current again, kill it with $next waiting, and launch it"
  Install-Old $oldInstaller
  Start-App
  Wait-Staged
  Stop-App
  Start-App
  Wait-Updated

  Write-Host "`nSilent updates work: $current updated itself to $next both ways." -ForegroundColor Green
}
finally {
  Stop-App
  if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  $install = Get-Install
  if ($install -and $install.QuietUninstallString) {
    cmd /c "$($install.QuietUninstallString)" | Out-Null
  }
}

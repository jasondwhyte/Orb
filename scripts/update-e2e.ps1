# End-to-end proof of silent updates on real Windows. Run after `pnpm run build`:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/update-e2e.ps1
#
# It builds two installers (the current version and a pretend newer one) that trust a throwaway key and a feed on
# 127.0.0.1, installs the current one for this user, and then checks both ways an update gets applied:
#   1. Settings > "Restart and update now": the app closes, the installer runs unseen, the new version reopens.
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

# -Accessible switches on Chromium's accessibility tree, which Invoke-AppButton reads.
function Start-App([switch]$Accessible) {
  $install = Get-Install
  if (-not $install) { throw "$product is not installed" }
  # The uninstall entry names the uninstaller, which sits next to the app.
  if ($install.UninstallString -notmatch '^"([^"]+)"') { throw "Can't read the install folder from '$($install.UninstallString)'" }
  $exe = Join-Path (Split-Path -Parent $Matches[1]) "$product.exe"
  if (-not (Test-Path $exe)) { throw "No $exe" }
  if ($Accessible) { Start-Process -FilePath $exe -ArgumentList '--force-renderer-accessibility' }
  else { Start-Process -FilePath $exe }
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

# Presses a button in the app's own window through Windows UI Automation, the way a screen reader would.
# $pattern is a -like pattern for the button's accessible name.
function Invoke-AppButton([string]$pattern, [int]$seconds = 90) {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $isButton = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $deadline = (Get-Date).AddSeconds($seconds)
  $seen = @()
  $windows = 0
  while ((Get-Date) -lt $deadline) {
    foreach ($proc in (Get-App | Where-Object { $_.MainWindowHandle -ne 0 })) {
      $windows++
      $window = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
      $buttons = @($window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isButton))
      $seen = $buttons | ForEach-Object { $_.Current.Name }
      $button = $buttons | Where-Object { $_.Current.Name -like $pattern } | Select-Object -First 1
      if ($button) {
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        Write-Host "ok: pressed '$($button.Current.Name)'"
        return
      }
    }
    Start-Sleep -Seconds 2
  }
  throw "Could not find a button like '$pattern' in the $product window. Windows inspected: $windows. Buttons seen: $($seen -join ' | ')"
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

  Step "1. Install $current, let it find $next, then Restart and update now"
  Install-Old $oldInstaller
  Start-App -Accessible
  Wait-Staged
  Invoke-AppButton 'Engine Options*'
  Invoke-AppButton 'Restart and update now'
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

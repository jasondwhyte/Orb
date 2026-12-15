# Proves on real Windows that the build about to be released can take over from the version people have installed:
#
#   pwsh -NoProfile -File scripts/upgrade-from-release.ps1 [-Installer <new installer>] [-DeleteMyOrbData]
#
# It downloads the installer of the latest published release, installs and runs it so it creates its settings,
# device list and browser profile, then installs the new build over it the way a silent update does and checks
# that the new version starts, shows its window, runs its probe engine and still has every device. A release that
# changes the Electron version underneath is the case this is for.
#
# IT UNINSTALLS ORB FOR THE CURRENT USER AND DELETES ITS SETTINGS, DEVICES AND HISTORY. It is meant for a
# throwaway CI runner and refuses to run anywhere else unless -DeleteMyOrbData is given.
param(
  # The installer of the new build. Default: the one scripts/update-e2e.ps1 leaves behind.
  [string]$Installer,
  # Outside GitHub Actions: confirms that this user's Orb installation and all of its data may be destroyed.
  [switch]$DeleteMyOrbData
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$product = $pkg.build.productName
$current = $pkg.version
$repo = if ($env:GITHUB_REPOSITORY) { $env:GITHUB_REPOSITORY } else { 'jasondwhyte/Orb' }
$work = Join-Path $root 'release\upgrade-from-release'
$data = Join-Path $env:APPDATA $pkg.name
$db = Join-Path $data 'data\orb.db'
$timing = Join-Path $data 'startup-timing.json'
$markerId = 'net-wan::upgrade-check.invalid'
$markerNote = "upgrade check $([guid]::NewGuid())"
if (-not $Installer) { $Installer = Join-Path $root "release\update-e2e\$product-Setup-$current.exe" }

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

function Uninstall-App {
  Stop-App
  $install = Get-Install
  if ($install -and $install.QuietUninstallString) {
    cmd /c "$($install.QuietUninstallString)" | Out-Null
    # The uninstaller hands over to a copy of itself and returns at once.
    Wait-Until 'the installed copy is uninstalled' 90 { -not (Get-Install) }
    Start-Sleep -Seconds 3
  }
}

function Wait-Until([string]$what, [int]$seconds, [scriptblock]$test) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (& $test) { Write-Host "ok: $what"; return }
    Start-Sleep -Seconds 1
  }
  Write-Host "--- installed version: $(Get-InstalledVersion)"
  Write-Host "--- data folder"; Get-ChildItem $data -ErrorAction SilentlyContinue | Out-String | Write-Host
  throw "Timed out after $seconds s waiting until $what"
}

function Install-Silently([string]$exe, [string]$version) {
  Stop-App
  $p = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "The $version installer exited with $($p.ExitCode)" }
  if ((Get-InstalledVersion) -ne $version) { throw "Expected $version to be installed, found '$(Get-InstalledVersion)'" }
}

function Start-App {
  $install = Get-Install
  if (-not $install) { throw "$product is not installed" }
  if ($install.UninstallString -notmatch '^"([^"]+)"') { throw "Can't read the install folder from '$($install.UninstallString)'" }
  $exe = Join-Path (Split-Path -Parent $Matches[1]) "$product.exe"
  if (-not (Test-Path $exe)) { throw "No $exe" }
  Start-Process -FilePath $exe
}

# True once the running copy has written how its launch went: window shown, network discovery finished.
function Test-Started {
  if (-not (Test-Path $timing)) { return $false }
  $marks = (Get-Content $timing -Raw | ConvertFrom-Json).marks
  return ($marks.windowShown -is [ValueType]) -and ($marks.discoveryDone -is [ValueType])
}

# The ids of the networks and devices in the app's database, and what it holds for the marker device, as JSON.
# With -AddMarker it first adds that device: one no fresh install would ever create, with a note only this run
# knows, so a database that was replaced by a new one cannot pass for the old one. The app must not be running.
function Read-Inventory([switch]$AddMarker) {
  $script = Join-Path $work 'inventory.mjs'
  @'
import { DatabaseSync } from 'node:sqlite';
const [, , file, markerId, markerNote, add] = process.argv;
const db = new DatabaseSync(file);
if (add === 'add') {
  const seed = db.prepare("SELECT network_id, json FROM hosts WHERE network_id = 'net-wan' ORDER BY id LIMIT 1").get();
  if (!seed) throw new Error('No device in the internet group to model the marker on');
  const ip = 'upgrade-check.invalid';
  const host = { ...JSON.parse(seed.json), id: markerId, ip, hostname: ip, alias: 'Upgrade check', notes: markerNote };
  host.monitoringEnabled = false;
  host.pinned = false;
  db.prepare('INSERT INTO hosts(id, network_id, ip, json) VALUES(?, ?, ?, ?)').run(markerId, seed.network_id, ip, JSON.stringify(host));
}
const ids = (table) => db.prepare(`SELECT id FROM ${table} ORDER BY id`).all().map((r) => r.id);
const row = db.prepare('SELECT json FROM hosts WHERE id = ?').get(markerId);
const marker = row ? JSON.parse(row.json) : null;
console.log(JSON.stringify({ networks: ids('networks'), hosts: ids('hosts'), markerNote: marker ? marker.notes : null }));
db.close();
'@ | Set-Content -Path $script -Encoding utf8
  $json = node --no-warnings $script $db $markerId $markerNote $(if ($AddMarker) { 'add' } else { 'read' })
  if ($LASTEXITCODE -ne 0) { throw "Could not read $db" }
  return $json | ConvertFrom-Json
}

if ($env:GITHUB_ACTIONS -ne 'true' -and -not $DeleteMyOrbData) {
  throw "This test uninstalls $product and deletes everything in $data. It only runs on a GitHub Actions runner, or with -DeleteMyOrbData."
}
if (-not (Test-Path $Installer)) { throw "No new installer at $Installer (run scripts/update-e2e.ps1 first, or pass -Installer)" }

Step 'Find the latest published release'
$headers = @{ 'User-Agent' = 'orb-ci'; 'Accept' = 'application/vnd.github+json' }
if ($env:GH_TOKEN) { $headers['Authorization'] = "Bearer $env:GH_TOKEN" }
# The token is only for the lookup below: the installers and apps started later must not inherit it.
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
try {
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers
} catch {
  if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) {
    Write-Host "::warning::Skipped the upgrade check: $repo has no published release to upgrade from."
    exit 0
  }
  throw
}
$previous = $release.tag_name -replace '^v', ''
if ([version]$previous -ge [version]$current) {
  Write-Host "::warning::Skipped the upgrade check: the latest published release ($previous) is not older than this build ($current)."
  exit 0
}
$asset = $release.assets | Where-Object { $_.name -like '*-Setup-*.exe' } | Select-Object -First 1
if (-not $asset) { throw "Release $($release.tag_name) has no installer" }

try {
  New-Item -ItemType Directory -Force $work | Out-Null
  $oldInstaller = Join-Path $work $asset.name
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $oldInstaller -Headers @{ 'User-Agent' = 'orb-ci' }
  Write-Host "Downloaded $($asset.name) ($([math]::Round((Get-Item $oldInstaller).Length / 1MB)) MB)"

  Step "Install $previous as a new user would, and run it"
  Uninstall-App
  if (Test-Path $data) { Remove-Item -Recurse -Force $data }
  if (Test-Path $data) { throw "Could not clear $data" }
  Install-Silently $oldInstaller $previous
  Start-App
  # By then it has saved its networks and devices and written its browser profile.
  Wait-Until "$previous showed its window and finished network discovery" 90 { Test-Started }
  Start-Sleep -Seconds 3
  if (-not (Get-App)) { throw "$previous is not running after it started" }
  Stop-App
  $before = Read-Inventory -AddMarker
  if ($before.markerNote -ne $markerNote) { throw 'The marker device was not saved' }
  Write-Host "$previous left $($before.networks.Count) networks and $($before.hosts.Count) devices"
  if ($before.hosts.Count -lt 1) { throw "$previous saved no devices, so there is nothing to carry over" }

  Step "Install $current over it, the way a silent update does, and run it"
  Remove-Item $timing -ErrorAction SilentlyContinue
  Install-Silently $Installer $current
  Start-App
  Wait-Until "$current showed its window and finished network discovery" 90 { Test-Started }
  if (-not (Get-App)) { throw "$current stopped after starting on $previous's data" }
  if (-not (Get-Process -Name OrbEngine -ErrorAction SilentlyContinue)) { throw "The probe engine is not running after the upgrade" }
  $written = Get-Content $timing -Raw | ConvertFrom-Json
  if ($written.version -ne $current) { throw "The copy that started is version '$($written.version)', not $current" }
  Get-Content $timing | Write-Host
  Stop-App
  $after = Read-Inventory
  $lostNetworks = @($before.networks | Where-Object { $after.networks -notcontains $_ })
  $lostHosts = @($before.hosts | Where-Object { $after.hosts -notcontains $_ })
  if ($lostNetworks.Count -gt 0) { throw "Networks lost in the upgrade: $($lostNetworks -join ', ')" }
  if ($lostHosts.Count -gt 0) { throw "Devices lost in the upgrade: $($lostHosts -join ', ')" }
  if ($after.markerNote -ne $markerNote) {
    throw "The device added before the upgrade came back with note '$($after.markerNote)' instead of '$markerNote': $current is not on $previous's database"
  }

  Write-Host "`n$previous upgraded to $current and kept its $($before.networks.Count) networks and $($before.hosts.Count) devices, the one added for this check included." -ForegroundColor Green
}
finally {
  Uninstall-App
}

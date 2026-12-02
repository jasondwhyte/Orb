$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'native\OrbEngine.cs'
$outDir = Join-Path $root 'dist\native'
$outExe = Join-Path $outDir 'OrbEngine.exe'

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "Could not find Windows .NET Framework 64-bit C# compiler at $csc"
}

Write-Host "[Orb] Compiling native Win32 probe engine -> $outExe"
& $csc /nologo /target:exe /platform:x64 /optimize+ `
    /r:System.dll `
    /r:System.Core.dll `
    /r:System.Web.Extensions.dll `
    /out:$outExe `
    $src

if ($LASTEXITCODE -ne 0) {
    throw "csc.exe failed with exit code $LASTEXITCODE"
}

Write-Host "[Orb] Native engine compiled successfully ($([Math]::Round((Get-Item $outExe).Length / 1KB, 1)) KB)"

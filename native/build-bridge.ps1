$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$outDir = Join-Path $scriptDir "bin"
$outExe = Join-Path $outDir "LiquidBridge.exe"

if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}

Get-ChildItem -Path $outDir -Filter "LiquidBridge.prev*.exe" -ErrorAction SilentlyContinue | ForEach-Object {
    Remove-Item -Path $_.FullName -Force -ErrorAction SilentlyContinue
}

if (Test-Path $outExe) {
    try {
        $fs = [System.IO.File]::Open($outExe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $fs.Close()
    } catch {
        $backupExe = Join-Path $outDir ("LiquidBridge.prev." + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ".exe")
        Move-Item -Path $outExe -Destination $backupExe -Force -ErrorAction SilentlyContinue
    }
}

$winDir = if ($env:WINDIR) { $env:WINDIR } else { "C:\Windows" }
$fxDir = Join-Path $winDir "Microsoft.NET\Framework64\v4.0.30319"
$csc = Join-Path $fxDir "csc.exe"
if (-not (Test-Path $csc)) {
    throw "csc.exe not found at $csc"
}

$sources = @(
    (Join-Path $scriptDir "Program.cs"),
    (Join-Path $scriptDir "SmtcMonitor.cs"),
    (Join-Path $scriptDir "TelemetryCollector.cs"),
    (Join-Path $scriptDir "AudioVisualizer.cs"),
    (Join-Path $scriptDir "WindowPinner.cs"),
    (Join-Path $scriptDir "TaskbarManager.cs"),
    (Join-Path $scriptDir "DockAppTracker.cs"),
    (Join-Path $scriptDir "SystemControls.cs")
)

function Resolve-FxDll([string]$name) {
    $facadePath = Join-Path (Join-Path $fxDir "Facades") $name
    if (Test-Path $facadePath) {
        return $facadePath
    }
    return (Join-Path $fxDir $name)
}

$winMdDir = Join-Path $winDir "System32\WinMetadata"

$args = @(
    "/platform:x64",
    "/optimize+",
    "/nologo",
    "/target:exe",
    "/out:$outExe",
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    "/r:System.Management.dll",
    "/r:System.Web.Extensions.dll",
    ("/r:" + (Join-Path $fxDir "System.Runtime.WindowsRuntime.dll")),
    ("/r:" + (Resolve-FxDll "System.Runtime.dll")),
    ("/r:" + (Resolve-FxDll "System.Threading.Tasks.dll")),
    ("/r:" + (Resolve-FxDll "System.IO.dll")),
    ("/r:" + (Resolve-FxDll "System.Runtime.InteropServices.WindowsRuntime.dll")),
    ("/r:" + (Join-Path $winMdDir "Windows.Media.winmd")),
    ("/r:" + (Join-Path $winMdDir "Windows.Foundation.winmd")),
    ("/r:" + (Join-Path $winMdDir "Windows.Storage.winmd"))
) + $sources

& $csc @args
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

Write-Host "Built $outExe successfully."

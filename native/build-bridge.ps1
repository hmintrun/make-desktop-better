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

function Resolve-WinMdReferences {
    $winMdDir = Join-Path $winDir "System32\WinMetadata"
    $sysWinMds = @(
        (Join-Path $winMdDir "Windows.Media.winmd"),
        (Join-Path $winMdDir "Windows.Foundation.winmd"),
        (Join-Path $winMdDir "Windows.Storage.winmd")
    )
    if (($sysWinMds | Where-Object { -not (Test-Path $_) }).Count -eq 0) {
        return @($sysWinMds | ForEach-Object { "/r:$_" })
    }

    $kitsRoots = @(
        ${env:ProgramFiles(x86)},
        $env:ProgramFiles
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique

    foreach ($progRoot in $kitsRoots) {
        $unionRoot = Join-Path $progRoot "Windows Kits\10\UnionMetadata"
        if (Test-Path $unionRoot) {
            $verDirs = Get-ChildItem -Path $unionRoot -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^\d+(\.\d+)+$' } |
                Sort-Object { [Version]$_.Name } -Descending

            foreach ($dir in $verDirs) {
                $unionWinMd = Join-Path $dir.FullName "Windows.winmd"
                if (Test-Path $unionWinMd) {
                    Write-Host "Using Windows SDK UnionMetadata: $unionWinMd"
                    return @("/r:$unionWinMd")
                }
            }

            $directWinMd = Join-Path $unionRoot "Windows.winmd"
            if (Test-Path $directWinMd) {
                Write-Host "Using Windows SDK UnionMetadata: $directWinMd"
                return @("/r:$directWinMd")
            }
        }

        $refRoot = Join-Path $progRoot "Windows Kits\10\References"
        if (Test-Path $refRoot) {
            $refDirs = Get-ChildItem -Path $refRoot -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^\d+(\.\d+)+$' } |
                Sort-Object { [Version]$_.Name } -Descending

            foreach ($dir in $refDirs) {
                $foundation = Get-ChildItem -Path (Join-Path $dir.FullName "Windows.Foundation.FoundationContract") -Recurse -Filter "Windows.Foundation.FoundationContract.winmd" -ErrorAction SilentlyContinue | Select-Object -First 1
                $universal = Get-ChildItem -Path (Join-Path $dir.FullName "Windows.Foundation.UniversalApiContract") -Recurse -Filter "Windows.Foundation.UniversalApiContract.winmd" -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($foundation -and $universal) {
                    Write-Host "Using Windows SDK Contract WinMDs from $($dir.FullName)"
                    return @("/r:$($foundation.FullName)", "/r:$($universal.FullName)")
                }
            }
        }
    }

    throw "Windows Runtime metadata (.winmd) not found in '$winMdDir' or 'Windows Kits\10\UnionMetadata'."
}

$winMdRefs = @(Resolve-WinMdReferences)

$cscArgs = @(
    "/platform:x64",
    "/optimize+",
    "/nologo",
    "/target:exe",
    "/out:$outExe",
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Management.dll",
    "/r:System.Web.Extensions.dll",
    ("/r:" + (Join-Path $fxDir "WPF\UIAutomationClient.dll")),
    ("/r:" + (Join-Path $fxDir "WPF\UIAutomationTypes.dll")),
    ("/r:" + (Join-Path $fxDir "System.Runtime.WindowsRuntime.dll")),
    ("/r:" + (Resolve-FxDll "System.Runtime.dll")),
    ("/r:" + (Resolve-FxDll "System.Threading.Tasks.dll")),
    ("/r:" + (Resolve-FxDll "System.IO.dll")),
    ("/r:" + (Resolve-FxDll "System.Runtime.InteropServices.WindowsRuntime.dll"))
) + $winMdRefs + $sources

& $csc @cscArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

Write-Host "Built $outExe successfully."

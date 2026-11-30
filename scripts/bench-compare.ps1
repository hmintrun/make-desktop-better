[CmdletBinding()]
param(
    [int]$Runs = 5,
    [string]$OutJson = ''
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = (Resolve-Path -LiteralPath (Join-Path $scriptDir '..')).Path.TrimEnd('\', '/')

# Ensure Rust/Cargo and MSYS2 UCRT64 toolchain binaries are on PATH
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$ucrtBin = 'C:\msys64\ucrt64\bin'
$extraPaths = @()
if (Test-Path -LiteralPath $cargoBin) { $extraPaths += $cargoBin }
if (Test-Path -LiteralPath $ucrtBin) { $extraPaths += $ucrtBin }
if ($extraPaths.Count -gt 0) {
    $env:PATH = ($extraPaths -join ';') + ';' + $env:PATH
}

if ($Runs -lt 1) {
    $Runs = 1
}

$bridgeExe = Join-Path $rootDir 'native\bin\LiquidBridge.exe'
$rustExe = Join-Path $rootDir 'target\release\liquid-desktop-studio.exe'
$rendererHtml = Join-Path $rootDir 'dist\index.html'

if (-not (Test-Path -LiteralPath $bridgeExe)) {
    Write-Host "[Bench] LiquidBridge.exe not found. Building via native/build-bridge.ps1..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $rootDir 'native\build-bridge.ps1')
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to build LiquidBridge.exe (exit code $LASTEXITCODE)."
    }
}

if (-not (Test-Path -LiteralPath $rendererHtml)) {
    Write-Host "[Bench] dist/index.html not found. Building frontend renderer..."
    Push-Location -LiteralPath $rootDir
    try {
        $npmCmd = if (Get-Command 'npm.cmd' -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
        & $npmCmd run build:renderer
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to build renderer (exit code $LASTEXITCODE)."
        }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path -LiteralPath $rustExe)) {
    Write-Host "[Bench] Release binary not found. Building src-tauri --release..."
    Push-Location -LiteralPath $rootDir
    try {
        & cargo build --manifest-path (Join-Path $rootDir 'src-tauri\Cargo.toml') --release
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to build Rust release binary (exit code $LASTEXITCODE)."
        }
    } finally {
        Pop-Location
    }
}

function Get-Stats([double[]]$values) {
    $sorted = @($values | Sort-Object)
    $count = $sorted.Count
    $sum = 0.0
    foreach ($v in $sorted) { $sum += $v }
    $avg = if ($count -gt 0) { $sum / $count } else { 0.0 }
    $median = if ($count -eq 0) {
        0.0
    } elseif ($count % 2 -eq 1) {
        $sorted[[int][Math]::Floor($count / 2)]
    } else {
        ($sorted[($count / 2) - 1] + $sorted[$count / 2]) / 2.0
    }
    return [PSCustomObject]@{
        Min    = [Math]::Round($sorted[0], 2)
        Median = [Math]::Round($median, 2)
        Mean   = [Math]::Round($avg, 2)
        Max    = [Math]::Round($sorted[$count - 1], 2)
    }
}

function Get-DirectoryBytes([string]$dirPath) {
    if (-not (Test-Path -LiteralPath $dirPath)) {
        return [int64]0
    }
    $sum = (Get-ChildItem -LiteralPath $dirPath -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $sum) { return [int64]0 }
    return [int64]$sum
}

Write-Host "[Bench] Running $Runs iterations: C# LiquidBridge.exe --once vs Rust liquid-desktop-studio.exe --bench-once..."

$csharpWallMs = @()
for ($i = 1; $i -le $Runs; $i++) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $null = & $bridgeExe --once 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "LiquidBridge --once failed on run $i with exit code $LASTEXITCODE."
    }
    $sw.Stop()
    $csharpWallMs += [Math]::Round($sw.Elapsed.TotalMilliseconds, 2)
}

$rustWallMs = @()
$rustInternalMs = @()
$rustReports = @()
$tempBenchFile = Join-Path ([System.IO.Path]::GetTempPath()) ("liquid-rust-bench-" + [Guid]::NewGuid().ToString('N') + ".json")

try {
    for ($i = 1; $i -le $Runs; $i++) {
        if (Test-Path -LiteralPath $tempBenchFile) {
            Remove-Item -LiteralPath $tempBenchFile -Force -ErrorAction SilentlyContinue
        }
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $proc = Start-Process -FilePath $rustExe -ArgumentList @('--bench-once', '--bench-out', $tempBenchFile) -NoNewWindow -RedirectStandardOutput 'NUL' -Wait -PassThru
        $sw.Stop()
        if ($proc.ExitCode -ne 0) {
            throw "Rust --bench-once failed on run $i with exit code $($proc.ExitCode)."
        }
        $rustWallMs += [Math]::Round($sw.Elapsed.TotalMilliseconds, 2)
        $parsed = Get-Content -LiteralPath $tempBenchFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $rustReports += $parsed
        $rustInternalMs += [double]$parsed.timings.totalMs
    }
} finally {
    if (Test-Path -LiteralPath $tempBenchFile) {
        Remove-Item -LiteralPath $tempBenchFile -Force -ErrorAction SilentlyContinue
    }
}

$csharpStats = Get-Stats $csharpWallMs
$rustWallStats = Get-Stats $rustWallMs
$rustInternalStats = Get-Stats $rustInternalMs

$lastReport = $rustReports[$rustReports.Count - 1]

# Median microsecond metrics across runs
$telemPrimeStats   = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.telemetryPrimeUs })
$telemCollectStats = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.telemetryCollectUs })
$topProcStats      = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.topProcessesUs })
$audioInitStats    = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.audioInitUs })
$audioSampleStats  = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.audioSampleUs })
$audioFft1000Stats = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.audioFft1000xUs })
$smtcStats         = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.smtcSnapshotUs })
$dockStats         = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.dockSnapshotUs })
$sysStatusStats    = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.systemStatusUs })
$wpLoadStats       = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.wallpaperLoadUs })
$wpBlurStats       = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.wallpaperBlurUs })
$domColorStats     = Get-Stats @($rustReports | ForEach-Object { [double]$_.timings.dominantColorUs })

# Apples-to-apples active work comparison:
# - C# LiquidBridge.exe --once includes a hardcoded 350ms Thread.Sleep(350) PDH warmup in Program.cs.
# - Rust --bench-once runs extra optical & FFT benchmarks (wallpaper load + blur + dominant color + 1000x FFT)
#   that C# LiquidBridge.exe does not perform.
$csharpHardcodedSleepMs = 350.0
$csharpActiveWallMs = @($csharpWallMs | ForEach-Object { [Math]::Max(0.0, [Math]::Round($_ - $csharpHardcodedSleepMs, 2)) })
$rustExtraOpticsMs = @()
$rustCoreWallMs = @()
$rustCoreInternalMs = @()
for ($i = 0; $i -lt $rustReports.Count; $i++) {
    $t = $rustReports[$i].timings
    $extraMs = ([double]$t.wallpaperLoadUs + [double]$t.wallpaperBlurUs + [double]$t.dominantColorUs + [double]$t.audioFft1000xUs) / 1000.0
    $rustExtraOpticsMs += [Math]::Round($extraMs, 2)
    $rustCoreWallMs += [Math]::Max(0.0, [Math]::Round($rustWallMs[$i] - $extraMs, 2))
    $rustCoreInternalMs += [Math]::Max(0.0, [Math]::Round($rustInternalMs[$i] - $extraMs, 2))
}
$csharpActiveStats = Get-Stats $csharpActiveWallMs
$rustExtraOpticsStats = Get-Stats $rustExtraOpticsMs
$rustCoreWallStats = Get-Stats $rustCoreWallMs
$rustCoreInternalStats = Get-Stats $rustCoreInternalMs
$activeSpeedupWall = if ($rustCoreWallStats.Median -gt 0) { [Math]::Round($csharpActiveStats.Median / $rustCoreWallStats.Median, 2) } else { 0.0 }
$activeSpeedupInternal = if ($rustCoreInternalStats.Median -gt 0) { [Math]::Round($csharpActiveStats.Median / $rustCoreInternalStats.Median, 2) } else { 0.0 }

# Footprint comparison
$rustBinaryBytes = (Get-Item -LiteralPath $rustExe).Length
$bridgeBytes = (Get-Item -LiteralPath $bridgeExe).Length
$electronDistBytes = Get-DirectoryBytes (Join-Path $rootDir 'node_modules\electron\dist')
$distElectronBytes = Get-DirectoryBytes (Join-Path $rootDir 'dist-electron')
$rendererDistBytes = Get-DirectoryBytes (Join-Path $rootDir 'dist')
$electronTotalBytes = $electronDistBytes + $bridgeBytes + $distElectronBytes + $rendererDistBytes

$rustBinaryMb = [Math]::Round($rustBinaryBytes / 1MB, 2)
$bridgeKb = [Math]::Round($bridgeBytes / 1KB, 1)
$electronTotalMb = [Math]::Round($electronTotalBytes / 1MB, 2)

$speedupWall = if ($rustWallStats.Median -gt 0) { [Math]::Round($csharpStats.Median / $rustWallStats.Median, 2) } else { 0.0 }
$sizeReduction = if ($rustBinaryMb -gt 0 -and $electronTotalMb -gt 0) { [Math]::Round($electronTotalMb / $rustBinaryMb, 1) } else { 0.0 }
$fftPerOpUs = [Math]::Round($audioFft1000Stats.Median / 1000.0, 2)

$summary = [ordered]@{
    timestampUtc = [DateTime]::UtcNow.ToString('o')
    runs = $Runs
    coldStartWallMs = [ordered]@{
        csharpBridge = $csharpStats
        rustTauri    = $rustWallStats
        rustInternal = $rustInternalStats
        speedupRatio = $speedupWall
    }
    applesToApplesActiveWorkMs = [ordered]@{
        csharpHardcodedSleepMs = $csharpHardcodedSleepMs
        csharpActiveWall       = $csharpActiveStats
        rustExtraOpticsMs      = $rustExtraOpticsStats
        rustCoreWall           = $rustCoreWallStats
        rustCoreInternal       = $rustCoreInternalStats
        activeSpeedupWall      = $activeSpeedupWall
        activeSpeedupInternal  = $activeSpeedupInternal
    }
    footprint = [ordered]@{
        rustSingleBinaryMb = $rustBinaryMb
        rustSingleBinaryBytes = $rustBinaryBytes
        csharpBridgeExeKb = $bridgeKb
        electronRuntimeTotalMb = $electronTotalMb
        sizeReductionFactor = $sizeReduction
    }
    rustSubsystemMedianUs = [ordered]@{
        telemetryPrimeUs   = $telemPrimeStats.Median
        telemetryCollectUs = $telemCollectStats.Median
        topProcessesUs     = $topProcStats.Median
        audioInitUs        = $audioInitStats.Median
        audioSampleUs      = $audioSampleStats.Median
        audioFft1000xUs    = $audioFft1000Stats.Median
        audioFftPerOpUs    = $fftPerOpUs
        smtcSnapshotUs     = $smtcStats.Median
        dockSnapshotUs     = $dockStats.Median
        systemStatusUs     = $sysStatusStats.Median
        wallpaperLoadUs    = $wpLoadStats.Median
        wallpaperBlurUs    = $wpBlurStats.Median
        dominantColorUs    = $domColorStats.Median
    }
    liveSnapshotCounts = [ordered]@{
        displays          = $lastReport.displaysCount
        processes         = $lastReport.processesCount
        dockPinned        = $lastReport.dockPinnedCount
        dockRunning       = $lastReport.dockRunningCount
        wallpaperAvailable = $lastReport.wallpaperAvailable
        wallpaperBlurBytes = $lastReport.wallpaperBlurredBytes
        dominantColorHex  = $lastReport.dominantColorHex
    }
}

$summaryJson = $summary | ConvertTo-Json -Depth 6
if (-not [string]::IsNullOrWhiteSpace($OutJson)) {
    $parent = Split-Path -Parent $OutJson
    if (-not [string]::IsNullOrWhiteSpace($parent) -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Set-Content -LiteralPath $OutJson -Value $summaryJson -Encoding UTF8
}

Write-Host ""
Write-Host "## Head-to-Head Benchmark Report ($Runs runs)"
Write-Host ""
Write-Host "| Metric | Electron + C# Bridge | Rust Tauri v2 (Single Binary) | Delta |"
Write-Host "| :--- | ---: | ---: | ---: |"
Write-Host "| Cold-Start Full Snapshot (Median Wall) | $($csharpStats.Median) ms | $($rustWallStats.Median) ms | **${speedupWall}x** |"
Write-Host "| Apples-to-Apples Active Work (excl. C# 350ms sleep & Rust extra optics/FFT) | $($csharpActiveStats.Median) ms | $($rustCoreWallStats.Median) ms wall / $($rustCoreInternalStats.Median) ms core | **${activeSpeedupWall}x wall / ${activeSpeedupInternal}x core** |"
Write-Host "| Cold-Start Range (Min / Max) | $($csharpStats.Min) / $($csharpStats.Max) ms | $($rustWallStats.Min) / $($rustWallStats.Max) ms | — |"
Write-Host "| Runtime Disk Footprint | $electronTotalMb MB (Electron + ${bridgeKb} KB Bridge) | **$rustBinaryMb MB** (embeds dist/) | **${sizeReduction}x smaller** |"
Write-Host ""
Write-Host "### Rust Native Subsystem Breakdown (Median across $Runs runs)"
Write-Host ""
Write-Host "| Subsystem | Median Latency |"
Write-Host "| :--- | ---: |"
Write-Host "| Telemetry Prime (`GetSystemTimes` + PDH) | $($telemPrimeStats.Median) us |"
Write-Host "| Telemetry Collect (CPU/RAM/GPU/NIC/Battery) | $($telemCollectStats.Median) us |"
Write-Host "| Top Processes (`NtQuerySystemInformation`) | $($topProcStats.Median) us |"
Write-Host "| WASAPI Audio Init | $($audioInitStats.Median) us |"
Write-Host "| WASAPI Sample Once | $($audioSampleStats.Median) us |"
Write-Host "| 256-pt Radix-2 FFT (1000x / per-op) | $($audioFft1000Stats.Median) us ($fftPerOpUs us/op) |"
Write-Host "| WinRT SMTC Media Snapshot | $($smtcStats.Median) us |"
Write-Host "| Dock Apps Snapshot (Pinned + Running + PNG) | $($dockStats.Median) us |"
Write-Host "| System Status (Wi-Fi/BT/Audio/LCD IOCTL) | $($sysStatusStats.Median) us |"
Write-Host "| Wallpaper Load (Win32 Registry + SHA-1) | $($wpLoadStats.Median) us |"
Write-Host "| Wallpaper Pre-Blur (0.5x Sat + Gaussian JPEG) | $($wpBlurStats.Median) us ($($lastReport.wallpaperBlurredBytes) B) |"
Write-Host "| Dominant Album Color Extraction (12-bucket HSL) | $($domColorStats.Median) us ($($lastReport.dominantColorHex)) |"
Write-Host ""
Write-Host "### JSON Summary"
Write-Output $summaryJson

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

$rustExe = Join-Path $rootDir 'target\release\liquid-desktop-studio.exe'
$rendererHtml = Join-Path $rootDir 'dist\index.html'

if (-not (Test-Path -LiteralPath $rendererHtml) -or -not (Test-Path -LiteralPath $rustExe)) {
    Write-Host "[Bench] Release binary or dist/index.html missing. Building via npm run build..."
    Push-Location -LiteralPath $rootDir
    try {
        $npmCmd = if (Get-Command 'npm.cmd' -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
        & $npmCmd run build
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to build Liquid Desktop Studio (exit code $LASTEXITCODE)."
        }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path -LiteralPath $rustExe)) {
    throw "Release binary not found after build: $rustExe"
}

function Get-Stats([double[]]$values) {
    $sorted = @($values | Sort-Object)
    $count = $sorted.Count
    if ($count -eq 0) {
        return [PSCustomObject]@{ Min = 0.0; Median = 0.0; Mean = 0.0; Max = 0.0 }
    }
    $sum = 0.0
    foreach ($v in $sorted) { $sum += $v }
    $avg = $sum / $count
    $median = if ($count % 2 -eq 1) {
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

Write-Host "[Bench] Running $Runs iterations of liquid-desktop-studio.exe --bench-once..."

$coldStartWallMs = @()
$internalTotalMs = @()
$workingSetMb = @()
$privateMemMb = @()
$reports = @()

$tempBenchFile = Join-Path ([System.IO.Path]::GetTempPath()) ("liquid-rust-bench-" + [Guid]::NewGuid().ToString('N') + ".json")

try {
    for ($i = 1; $i -le $Runs; $i++) {
        if (Test-Path -LiteralPath $tempBenchFile) {
            Remove-Item -LiteralPath $tempBenchFile -Force -ErrorAction SilentlyContinue
        }

        $maxWorkingSetBytes = [int64]0
        $maxPrivateBytes = [int64]0

        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $proc = Start-Process -FilePath $rustExe -ArgumentList @('--bench-once', '--bench-out', $tempBenchFile) -NoNewWindow -RedirectStandardOutput 'NUL' -PassThru

        while (-not $proc.HasExited) {
            try {
                $proc.Refresh()
                if ($proc.PeakWorkingSet64 -gt $maxWorkingSetBytes) { $maxWorkingSetBytes = $proc.PeakWorkingSet64 }
                if ($proc.WorkingSet64 -gt $maxWorkingSetBytes) { $maxWorkingSetBytes = $proc.WorkingSet64 }
                if ($proc.PrivateMemorySize64 -gt $maxPrivateBytes) { $maxPrivateBytes = $proc.PrivateMemorySize64 }
                if ($proc.PeakPagedMemorySize64 -gt $maxPrivateBytes) { $maxPrivateBytes = $proc.PeakPagedMemorySize64 }
            } catch {}
            Start-Sleep -Milliseconds 5
        }
        $proc.WaitForExit()
        $sw.Stop()

        try {
            if ($proc.PeakWorkingSet64 -gt $maxWorkingSetBytes) { $maxWorkingSetBytes = $proc.PeakWorkingSet64 }
            if ($proc.PeakPagedMemorySize64 -gt $maxPrivateBytes) { $maxPrivateBytes = $proc.PeakPagedMemorySize64 }
        } catch {}

        if ($proc.ExitCode -ne 0) {
            throw "Rust --bench-once failed on run $i with exit code $($proc.ExitCode)."
        }

        $coldStartWallMs += [Math]::Round($sw.Elapsed.TotalMilliseconds, 2)
        $workingSetMb += [Math]::Round($maxWorkingSetBytes / 1MB, 2)
        $privateMemMb += [Math]::Round($maxPrivateBytes / 1MB, 2)

        $parsed = Get-Content -LiteralPath $tempBenchFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $reports += $parsed
        $internalTotalMs += [double]$parsed.timings.totalMs
    }
} finally {
    if (Test-Path -LiteralPath $tempBenchFile) {
        Remove-Item -LiteralPath $tempBenchFile -Force -ErrorAction SilentlyContinue
    }
}

$wallStats = Get-Stats $coldStartWallMs
$internalStats = Get-Stats $internalTotalMs
$wsStats = Get-Stats $workingSetMb
$privStats = Get-Stats $privateMemMb

$lastReport = $reports[$reports.Count - 1]

$telemPrimeStats   = Get-Stats @($reports | ForEach-Object { [double]$_.timings.telemetryPrimeUs })
$telemCollectStats = Get-Stats @($reports | ForEach-Object { [double]$_.timings.telemetryCollectUs })
$topProcStats      = Get-Stats @($reports | ForEach-Object { [double]$_.timings.topProcessesUs })
$audioInitStats    = Get-Stats @($reports | ForEach-Object { [double]$_.timings.audioInitUs })
$audioSampleStats  = Get-Stats @($reports | ForEach-Object { [double]$_.timings.audioSampleUs })
$audioFft1000Stats = Get-Stats @($reports | ForEach-Object { [double]$_.timings.audioFft1000xUs })
$smtcStats         = Get-Stats @($reports | ForEach-Object { [double]$_.timings.smtcSnapshotUs })
$dockStats         = Get-Stats @($reports | ForEach-Object { [double]$_.timings.dockSnapshotUs })
$sysStatusStats    = Get-Stats @($reports | ForEach-Object { [double]$_.timings.systemStatusUs })
$wpLoadStats       = Get-Stats @($reports | ForEach-Object { [double]$_.timings.wallpaperLoadUs })
$wpBlurStats       = Get-Stats @($reports | ForEach-Object { [double]$_.timings.wallpaperBlurUs })
$domColorStats     = Get-Stats @($reports | ForEach-Object { [double]$_.timings.dominantColorUs })

$fftPerOpUs = [Math]::Round($audioFft1000Stats.Median / 1000.0, 2)
$wpBlurMs = [Math]::Round($wpBlurStats.Median / 1000.0, 2)
$rustBinaryBytes = (Get-Item -LiteralPath $rustExe).Length
$rustBinaryMb = [Math]::Round($rustBinaryBytes / 1MB, 2)

$summary = [ordered]@{
    timestampUtc = [DateTime]::UtcNow.ToString('o')
    engine       = $lastReport.engine
    version      = $lastReport.version
    runs         = $Runs
    coldStartMs  = [ordered]@{
        wall     = $wallStats
        internal = $internalStats
    }
    memoryMb     = [ordered]@{
        workingSet = $wsStats
        private    = $privStats
    }
    binaryFootprint = [ordered]@{
        singleBinaryMb    = $rustBinaryMb
        singleBinaryBytes = $rustBinaryBytes
    }
    subsystemsMedianUs = [ordered]@{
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
        displays           = $lastReport.displaysCount
        processes          = $lastReport.processesCount
        dockPinned         = $lastReport.dockPinnedCount
        dockRunning        = $lastReport.dockRunningCount
        wallpaperAvailable = $lastReport.wallpaperAvailable
        wallpaperBlurBytes = $lastReport.wallpaperBlurredBytes
        dominantColorHex   = $lastReport.dominantColorHex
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
Write-Host "## Liquid Desktop Studio — Rust/Tauri Benchmark ($Runs runs)"
Write-Host ""
Write-Host "| Headline Metric | Median | Min / Max |"
Write-Host "| :--- | ---: | ---: |"
Write-Host "| Cold-Start Wall Time | $($wallStats.Median) ms | $($wallStats.Min) / $($wallStats.Max) ms |"
Write-Host "| Cold-Start Internal Snapshot | $($internalStats.Median) ms | $($internalStats.Min) / $($internalStats.Max) ms |"
Write-Host "| Peak Working Set Memory | $($wsStats.Median) MB | $($wsStats.Min) / $($wsStats.Max) MB |"
Write-Host "| Peak Private Memory | $($privStats.Median) MB | $($privStats.Min) / $($privStats.Max) MB |"
Write-Host "| 16-Band Radix-2 FFT Latency | $fftPerOpUs us/op ($($audioFft1000Stats.Median) us / 1000x) | $($audioFft1000Stats.Min) / $($audioFft1000Stats.Max) us |"
Write-Host "| Wallpaper Optical Pre-Blur | $wpBlurMs ms ($($wpBlurStats.Median) us, $($lastReport.wallpaperBlurredBytes) B) | $($wpBlurStats.Min) / $($wpBlurStats.Max) us |"
Write-Host "| Single Release Binary Size | $rustBinaryMb MB | — |"
Write-Host ""
Write-Host "### Native Subsystem Breakdown (Median across $Runs runs)"
Write-Host ""
Write-Host "| Subsystem | Median Latency |"
Write-Host "| :--- | ---: |"
Write-Host "| Telemetry Prime (GetSystemTimes + PDH) | $($telemPrimeStats.Median) us |"
Write-Host "| Telemetry Collect (CPU/RAM/GPU/NIC/Battery) | $($telemCollectStats.Median) us |"
Write-Host "| Top Processes (NtQuerySystemInformation) | $($topProcStats.Median) us |"
Write-Host "| WASAPI Audio Init | $($audioInitStats.Median) us |"
Write-Host "| WASAPI Sample Once | $($audioSampleStats.Median) us |"
Write-Host "| 16-Band Radix-2 FFT (256-pt, per op) | $fftPerOpUs us |"
Write-Host "| WinRT SMTC Media Snapshot | $($smtcStats.Median) us |"
Write-Host "| Dock Apps Snapshot (Pinned + Running + PNG) | $($dockStats.Median) us |"
Write-Host "| System Status (Wi-Fi/BT/Audio/LCD IOCTL) | $($sysStatusStats.Median) us |"
Write-Host "| Wallpaper Load (Win32 Registry + SHA-1) | $($wpLoadStats.Median) us |"
Write-Host "| Wallpaper Optical Pre-Blur (0.5x Sat + Gaussian JPEG) | $($wpBlurStats.Median) us |"
Write-Host "| Dominant Color Extraction (12-bucket HSL) | $($domColorStats.Median) us ($($lastReport.dominantColorHex)) |"
Write-Host ""
Write-Host "### JSON Summary"
Write-Output $summaryJson

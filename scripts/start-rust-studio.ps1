[CmdletBinding()]
param(
    [switch]$Dev,
    [switch]$Background,
    [switch]$StopOnly
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = (Resolve-Path -LiteralPath (Join-Path $scriptDir '..')).Path.TrimEnd('\', '/')
$rootPrefix = "$rootDir\"

# Ensure Rust/Cargo and MSYS2 UCRT64 toolchain binaries are on PATH
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$ucrtBin = 'C:\msys64\ucrt64\bin'
$extraPaths = @()
if (Test-Path -LiteralPath $cargoBin) { $extraPaths += $cargoBin }
if (Test-Path -LiteralPath $ucrtBin) { $extraPaths += $ucrtBin }
if ($extraPaths.Count -gt 0) {
    $env:PATH = ($extraPaths -join ';') + ';' + $env:PATH
}

function Get-AllStudioProcesses {
    $results = @()
    $seenPids = @{}

    $filter = "Name = 'electron.exe' OR Name = 'LiquidBridge.exe' OR Name = 'LiquidDesktopStudio.exe' OR Name = 'liquid-desktop-studio.exe'"
    $cimProcs = Get-CimInstance Win32_Process -Filter $filter -ErrorAction SilentlyContinue
    foreach ($p in $cimProcs) {
        if ($null -ne $p.ExecutablePath -and
            $p.ProcessId -ne $PID -and
            $p.ExecutablePath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $seenPids[[int]$p.ProcessId] = $true
            $cmdLine = if ($null -ne $p.CommandLine) { [string]$p.CommandLine } else { '' }
            $isWatchdog = $cmdLine -like '*--taskbar-watchdog*'
            $results += [PSCustomObject]@{
                ProcessId      = [int]$p.ProcessId
                Name           = [string]$p.Name
                ExecutablePath = [string]$p.ExecutablePath
                IsWatchdog     = $isWatchdog
            }
        }
    }

    $psProcs = Get-Process -Name 'electron', 'LiquidBridge', 'LiquidDesktopStudio', 'liquid-desktop-studio' -ErrorAction SilentlyContinue
    foreach ($p in $psProcs) {
        $procPath = $null
        try { $procPath = $p.Path } catch { $procPath = $null }
        if (-not [string]::IsNullOrEmpty($procPath) -and
            $p.Id -ne $PID -and
            -not $seenPids.ContainsKey([int]$p.Id) -and
            $procPath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $seenPids[[int]$p.Id] = $true
            $results += [PSCustomObject]@{
                ProcessId      = [int]$p.Id
                Name           = "$($p.ProcessName).exe"
                ExecutablePath = [string]$procPath
                IsWatchdog     = $p.ProcessName -in 'LiquidDesktopStudio', 'liquid-desktop-studio'
            }
        }
    }

    return $results
}

# Stop main studio processes first (Electron & Rust GUI) so LiquidBridge and --taskbar-watchdog
# can detect parent exit and restore native Windows 11 Taskbar state cleanly before final cleanup.
$existing = @(Get-AllStudioProcesses)
if ($existing.Count -gt 0) {
    $mainProcs = @($existing | Where-Object { $_.Name -ne 'LiquidBridge.exe' -and -not $_.IsWatchdog })
    foreach ($proc in $mainProcs) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    $restoreDeadline = [DateTime]::UtcNow.AddSeconds(4)
    while ([DateTime]::UtcNow -lt $restoreDeadline) {
        $remainingHelpers = @(Get-AllStudioProcesses | Where-Object { $_.Name -eq 'LiquidBridge.exe' -or $_.IsWatchdog })
        if ($remainingHelpers.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 50
    }

    if (@(Get-AllStudioProcesses | Where-Object { $_.Name -eq 'LiquidBridge.exe' -or $_.IsWatchdog }).Count -gt 0) {
        throw 'A Studio helper or unidentified Rust process is still running. Close Studio from the system tray before restarting.'
    }
}

$releaseDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
while ([DateTime]::UtcNow -lt $releaseDeadline) {
    $remaining = @(Get-AllStudioProcesses)
    if ($remaining.Count -eq 0) {
        break
    }
    foreach ($proc in @($remaining | Where-Object { $_.Name -ne 'LiquidBridge.exe' -and -not $_.IsWatchdog })) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 75
}

$leftover = @(Get-AllStudioProcesses)
if ($leftover.Count -gt 0) {
    throw 'The previous Studio process is still running.'
}

if ($StopOnly) {
    Write-Host "[Liquid Desktop Studio (Rust)] Stopped all studio processes cleanly."
    exit 0
}

$npmCmd = if (Get-Command 'npm.cmd' -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }

if ($Dev) {
    Write-Host "[Liquid Desktop Studio (Rust)] Starting Vite dev server + Tauri v2 Rust backend..."
    $viteProc = $null
    Push-Location -LiteralPath $rootDir
    try {
        $viteAlreadyUp = $false
        try {
            $tcp = New-Object System.Net.Sockets.TcpClient
            $ar = $tcp.BeginConnect('127.0.0.1', 5173, $null, $null)
            if ($ar.AsyncWaitHandle.WaitOne(250, $false) -and $tcp.Connected) {
                $viteAlreadyUp = $true
            }
            $tcp.Close()
        } catch {
            $viteAlreadyUp = $false
        }

        if (-not $viteAlreadyUp) {
            $viteProc = Start-Process -FilePath $npmCmd -ArgumentList @('exec', 'vite', '--', '--port', '5173') -WorkingDirectory $rootDir -PassThru -WindowStyle Hidden
            $waitDeadline = [DateTime]::UtcNow.AddSeconds(20)
            while ([DateTime]::UtcNow -lt $waitDeadline) {
                try {
                    $tcp = New-Object System.Net.Sockets.TcpClient
                    $ar = $tcp.BeginConnect('127.0.0.1', 5173, $null, $null)
                    if ($ar.AsyncWaitHandle.WaitOne(250, $false) -and $tcp.Connected) {
                        $tcp.Close()
                        $viteAlreadyUp = $true
                        break
                    }
                    $tcp.Close()
                } catch {}
                Start-Sleep -Milliseconds 200
            }
        }

        if (-not $viteAlreadyUp) { throw 'The Vite development server did not start.' }
        $env:LIQUID_STUDIO_DEV = '1'
        & cargo run --manifest-path (Join-Path $rootDir 'src-tauri\Cargo.toml') --locked
        $exitCode = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }
        exit $exitCode
    } finally {
        if ($null -ne $viteProc -and -not $viteProc.HasExited) {
            Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
        }
        Pop-Location
    }
}

$rustReleaseExe = Join-Path $rootDir 'target\release\liquid-desktop-studio.exe'
Push-Location -LiteralPath $rootDir
try {
    & $npmCmd run build:rust
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri build failed with exit code $LASTEXITCODE."
    }
} finally {
    Pop-Location
}

if ($Background) {
    Start-Process -FilePath $rustReleaseExe -WorkingDirectory $rootDir -WindowStyle Hidden | Out-Null
    Write-Host "[Liquid Desktop Studio (Rust)] Launched in background: $rustReleaseExe"
    exit 0
}

$proc = Start-Process -FilePath $rustReleaseExe -WorkingDirectory $rootDir -Wait -PassThru
exit $proc.ExitCode

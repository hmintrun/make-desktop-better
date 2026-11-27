[CmdletBinding()]
param(
    [switch]$Background,
    [switch]$StopOnly
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = (Resolve-Path -LiteralPath (Join-Path $scriptDir '..')).Path.TrimEnd('\', '/')
$rootPrefix = "$rootDir\"

$appDataDir = if ($env:APPDATA) {
    $env:APPDATA
} else {
    [System.Environment]::GetFolderPath('ApplicationData')
}
$lockfilePath = Join-Path $appDataDir 'liquid-desktop-studio\lockfile'

function Get-StudioProcesses {
    $results = @()
    $seenPids = @{}

    $cimProcs = Get-CimInstance Win32_Process -Filter "Name = 'electron.exe' OR Name = 'LiquidBridge.exe' OR Name = 'LiquidDesktopStudio.exe'" -ErrorAction SilentlyContinue
    foreach ($p in $cimProcs) {
        if ($null -ne $p.ExecutablePath -and
            $p.ProcessId -ne $PID -and
            $p.ExecutablePath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $seenPids[[int]$p.ProcessId] = $true
            $results += [PSCustomObject]@{
                ProcessId      = [int]$p.ProcessId
                Name           = [string]$p.Name
                ExecutablePath = [string]$p.ExecutablePath
            }
        }
    }

    $psProcs = Get-Process -Name 'electron', 'LiquidBridge', 'LiquidDesktopStudio' -ErrorAction SilentlyContinue
    foreach ($p in $psProcs) {
        $procPath = $null
        try {
            $procPath = $p.Path
        } catch {
            $procPath = $null
        }
        if (-not [string]::IsNullOrEmpty($procPath) -and
            $p.Id -ne $PID -and
            -not $seenPids.ContainsKey([int]$p.Id) -and
            $procPath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $seenPids[[int]$p.Id] = $true
            $results += [PSCustomObject]@{
                ProcessId      = [int]$p.Id
                Name           = "$($p.ProcessName).exe"
                ExecutablePath = [string]$procPath
            }
        }
    }

    return $results
}

function Test-LockfileReleased {
    param([string]$Path)

    if ([string]::IsNullOrEmpty($Path) -or -not (Test-Path -LiteralPath $Path)) {
        return $true
    }

    try {
        $stream = [System.IO.File]::Open(
            $Path,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
        $stream.Dispose()
        Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
        return $true
    } catch [System.IO.FileNotFoundException] {
        return $true
    } catch [System.IO.DirectoryNotFoundException] {
        return $true
    } catch {
        return $false
    }
}

$existing = @(Get-StudioProcesses)
if ($existing.Count -gt 0) {
    # Stop Electron processes first so LiquidBridge's parent-PID watchdog / stdin EOF
    # can restore native Windows Taskbar state cleanly before forced cleanup.
    $electronProcs = @($existing | Where-Object { $_.Name -ne 'LiquidBridge.exe' })
    foreach ($proc in $electronProcs) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    $bridgeWaitDeadline = [DateTime]::UtcNow.AddMilliseconds(350)
    while ([DateTime]::UtcNow -lt $bridgeWaitDeadline) {
        $remainingBridge = @(Get-StudioProcesses | Where-Object { $_.Name -eq 'LiquidBridge.exe' })
        if ($remainingBridge.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 50
    }

    foreach ($proc in @(Get-StudioProcesses)) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

$releaseDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
while ($true) {
    $remaining = @(Get-StudioProcesses)
    foreach ($proc in $remaining) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    $lockReleased = Test-LockfileReleased -Path $lockfilePath
    if ($remaining.Count -eq 0 -and $lockReleased) {
        break
    }

    if ([DateTime]::UtcNow -ge $releaseDeadline) {
        break
    }

    Start-Sleep -Milliseconds 75
}

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
[System.Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')

if ($StopOnly) {
    $leftover = @(Get-StudioProcesses)
    Write-Host "[Liquid Desktop Studio] Stopped studio processes cleanly (remaining: $($leftover.Count))."
    exit 0
}

$electronExe = Join-Path $rootDir 'node_modules\electron\dist\electron.exe'
$packagedExe = Join-Path $rootDir 'LiquidDesktopStudio.exe'

if (Test-Path -LiteralPath $electronExe) {
    $bridgeExe = Join-Path $rootDir 'native\bin\LiquidBridge.exe'
    $mainJs = Join-Path $rootDir 'dist-electron\main.js'
    $rendererHtml = Join-Path $rootDir 'dist\index.html'

    if (-not (Test-Path -LiteralPath $bridgeExe) -or
        -not (Test-Path -LiteralPath $mainJs) -or
        -not (Test-Path -LiteralPath $rendererHtml)) {
        Write-Host "[Liquid Desktop Studio] First-run or missing build artifacts detected. Building studio..."
        Push-Location -LiteralPath $rootDir
        try {
            $npmCmd = if (Get-Command 'npm.cmd' -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
            & $npmCmd run build
            if ($LASTEXITCODE -ne 0) {
                Write-Error "Build failed with exit code $LASTEXITCODE."
                exit $LASTEXITCODE
            }
        } finally {
            Pop-Location
        }
    }

    $targetExe = $electronExe
    $targetArgs = '.'
} elseif (Test-Path -LiteralPath $packagedExe) {
    $targetExe = $packagedExe
    $targetArgs = $null
} else {
    Write-Error "Electron executable not found at: $electronExe"
    exit 1
}

if ($Background) {
    if (-not $env:NODE_ENV) {
        $env:NODE_ENV = 'production'
    }
    if ($null -ne $targetArgs) {
        Start-Process -FilePath $targetExe -ArgumentList $targetArgs -WorkingDirectory $rootDir -WindowStyle Hidden | Out-Null
    } else {
        Start-Process -FilePath $targetExe -WorkingDirectory $rootDir -WindowStyle Hidden | Out-Null
    }
    Write-Host "[Liquid Desktop Studio] Launched in background."
    exit 0
}

Set-Location -LiteralPath $rootDir
if ($null -ne $targetArgs) {
    & $targetExe $targetArgs
} else {
    & $targetExe
}
if ($null -ne $LASTEXITCODE) {
    exit $LASTEXITCODE
}
exit 0

[CmdletBinding()]
param(
    [switch]$Dev,
    [switch]$Background,
    [switch]$StopOnly,
    [switch]$ForceBuild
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

$appDataDir = if ($env:APPDATA) {
    $env:APPDATA
} else {
    [System.Environment]::GetFolderPath('ApplicationData')
}
$userDataDir = Join-Path $appDataDir 'liquid-desktop-studio'

function Get-StudioLockPipeName {
    param([string]$UserDataPath)

    # Must stay 100% identical to src-tauri/src/runtime_lock.rs::studio_pipe_name
    $normalized = $UserDataPath.Replace('/', '\').TrimEnd('\').ToLowerInvariant()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($normalized)
    $sha1 = [System.Security.Cryptography.SHA1]::Create()
    try {
        $hashBytes = $sha1.ComputeHash($bytes)
    } finally {
        $sha1.Dispose()
    }
    $hashHex = ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant()
    return "liquid-desktop-studio-$hashHex"
}

$lockPipeName = Get-StudioLockPipeName -UserDataPath $userDataDir
$lockPipeFullPath = "\\.\pipe\$lockPipeName"

function Test-IsLegacyStudioProcess {
    param(
        [string]$ExecutablePath,
        [string]$CommandLine
    )

    if (-not [string]::IsNullOrEmpty($ExecutablePath) -and
        $ExecutablePath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $haystack = "$ExecutablePath $CommandLine"
    return ($haystack -match 'liquid-desktop-studio|make-desktop-better')
}

function Get-AllStudioProcesses {
    $results = @()
    $seenPids = @{}

    $filter = "Name = 'liquid-desktop-studio.exe' OR Name = 'LiquidDesktopStudio.exe' OR Name = 'electron.exe' OR Name = 'LiquidBridge.exe'"
    $cimProcs = Get-CimInstance Win32_Process -Filter $filter -ErrorAction SilentlyContinue
    foreach ($p in $cimProcs) {
        $procId = [int]$p.ProcessId
        if ($procId -eq $PID) { continue }

        $name = [string]$p.Name
        $exePath = if ($null -ne $p.ExecutablePath) { [string]$p.ExecutablePath } else { '' }
        $cmdLine = if ($null -ne $p.CommandLine) { [string]$p.CommandLine } else { '' }

        $isNativeStudio = ($name -ieq 'liquid-desktop-studio.exe' -or $name -ieq 'LiquidDesktopStudio.exe')
        $isLegacyStudio = (-not $isNativeStudio) -and (Test-IsLegacyStudioProcess -ExecutablePath $exePath -CommandLine $cmdLine)

        if ($isNativeStudio -or $isLegacyStudio) {
            $seenPids[$procId] = $true
            $isWatchdog = $isNativeStudio -and ($cmdLine -like '*--taskbar-watchdog*')
            $results += [PSCustomObject]@{
                ProcessId      = $procId
                Name           = $name
                ExecutablePath = $exePath
                IsWatchdog     = $isWatchdog
                IsLegacyBridge = ($name -ieq 'LiquidBridge.exe')
            }
        }
    }

    $psProcs = Get-Process -Name 'liquid-desktop-studio', 'LiquidDesktopStudio', 'electron', 'LiquidBridge' -ErrorAction SilentlyContinue
    foreach ($p in $psProcs) {
        $procId = [int]$p.Id
        if ($procId -eq $PID -or $seenPids.ContainsKey($procId)) { continue }

        $procPath = ''
        try {
            if ($null -ne $p.Path) { $procPath = [string]$p.Path }
        } catch {
            $procPath = ''
        }

        $isNativeStudio = ($p.ProcessName -ieq 'liquid-desktop-studio' -or $p.ProcessName -ieq 'LiquidDesktopStudio')
        $isLegacyStudio = (-not $isNativeStudio) -and (Test-IsLegacyStudioProcess -ExecutablePath $procPath -CommandLine '')

        if ($isNativeStudio -or $isLegacyStudio) {
            $seenPids[$procId] = $true
            # Default IsWatchdog = $false when CommandLine is unavailable so the main GUI process
            # is always terminated first, allowing --taskbar-watchdog to restore the Taskbar cleanly.
            $results += [PSCustomObject]@{
                ProcessId      = $procId
                Name           = "$($p.ProcessName).exe"
                ExecutablePath = $procPath
                IsWatchdog     = $false
                IsLegacyBridge = ($p.ProcessName -ieq 'LiquidBridge')
            }
        }
    }

    return $results
}

function Test-StudioLockPipeActive {
    param([string]$TargetPipePath)

    try {
        $pipes = [System.IO.Directory]::GetFiles('\\.\pipe\', 'liquid-desktop-studio-*')
        foreach ($pipe in $pipes) {
            if ($pipe.Equals($TargetPipePath, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }
        }
        return $false
    } catch {
        return $false
    }
}

# Stop main Studio processes first across the entire user session (any worktree/build)
# so --taskbar-watchdog (or any legacy LiquidBridge.exe) detects parent exit and restores
# the native Windows 11 Taskbar cleanly before launching a new instance.
$existing = @(Get-AllStudioProcesses)
if ($existing.Count -gt 0) {
    $mainProcs = @($existing | Where-Object { -not $_.IsWatchdog -and -not $_.IsLegacyBridge })
    foreach ($proc in $mainProcs) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    $restoreDeadline = [DateTime]::UtcNow.AddSeconds(4)
    while ([DateTime]::UtcNow -lt $restoreDeadline) {
        $remainingHelpers = @(Get-AllStudioProcesses | Where-Object { $_.IsWatchdog -or $_.IsLegacyBridge })
        if ($remainingHelpers.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 50
    }

    if (@(Get-AllStudioProcesses | Where-Object { $_.IsWatchdog -or $_.IsLegacyBridge }).Count -gt 0) {
        throw 'A Studio taskbar watchdog process is still restoring the Windows Taskbar. Wait a moment or close Studio from the system tray before restarting.'
    }
}

$releaseDeadline = [DateTime]::UtcNow.AddMilliseconds(1500)
while ([DateTime]::UtcNow -lt $releaseDeadline) {
    $remaining = @(Get-AllStudioProcesses)
    if ($remaining.Count -eq 0) {
        break
    }
    foreach ($proc in @($remaining | Where-Object { -not $_.IsWatchdog -and -not $_.IsLegacyBridge })) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 75
}

$leftover = @(Get-AllStudioProcesses)
if ($leftover.Count -gt 0) {
    throw 'The previous Studio process is still running.'
}

# Wait up to 3s for the kernel named-pipe runtime lock (\\.\pipe\liquid-desktop-studio-<sha1>)
# to be fully released before spawning a new Studio instance.
$pipeDeadline = [DateTime]::UtcNow.AddSeconds(3)
while (Test-StudioLockPipeActive -TargetPipePath $lockPipeFullPath) {
    if ([DateTime]::UtcNow -ge $pipeDeadline) {
        throw "The previous Studio runtime lock pipe ($lockPipeFullPath) was not released in time."
    }
    Start-Sleep -Milliseconds 50
}

if ($StopOnly) {
    Write-Host "[Liquid Desktop Studio] Stopped all Studio processes cleanly (lock pipe released)."
    exit 0
}

$npmCmd = if (Get-Command 'npm.cmd' -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }

if ($Dev) {
    Write-Host "[Liquid Desktop Studio] Starting Vite dev server + Tauri v2 Rust backend..."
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

        if (-not $viteAlreadyUp) {
            throw 'The Vite development server did not start on http://127.0.0.1:5173.'
        }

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
$webviewLoaderDll = Join-Path $rootDir 'target\release\WebView2Loader.dll'
$rendererHtml = Join-Path $rootDir 'dist\index.html'

function Test-ExeImportsWebView2LoaderDll {
    param([string]$ExePath)
    try {
        $bytes = [System.IO.File]::ReadAllBytes($ExePath)
        $ascii = [System.Text.Encoding]::ASCII.GetString($bytes)
        return $ascii.IndexOf('WebView2Loader.dll', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    } catch {
        return $true
    }
}

function Test-StudioArtifactsUpToDate {
    if (-not (Test-Path -LiteralPath $rustReleaseExe) -or -not (Test-Path -LiteralPath $rendererHtml)) {
        return $false
    }
    if ((-not (Test-Path -LiteralPath $webviewLoaderDll)) -and (Test-ExeImportsWebView2LoaderDll -ExePath $rustReleaseExe)) {
        return $false
    }
    $exeTime = (Get-Item -LiteralPath $rustReleaseExe).LastWriteTimeUtc
    $htmlTime = (Get-Item -LiteralPath $rendererHtml).LastWriteTimeUtc
    $artifactTime = if ($exeTime -lt $htmlTime) { $exeTime } else { $htmlTime }

    $rootFiles = @('Cargo.toml', 'Cargo.lock', 'package.json', 'index.html', 'vite.config.ts')
    foreach ($rf in $rootFiles) {
        $full = Join-Path $rootDir $rf
        if ((Test-Path -LiteralPath $full) -and ((Get-Item -LiteralPath $full).LastWriteTimeUtc -gt $artifactTime)) {
            return $false
        }
    }
    foreach ($sub in @('src', 'src-tauri\src', 'rust\crates')) {
        $dir = Join-Path $rootDir $sub
        if (Test-Path -LiteralPath $dir) {
            $newer = Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue |
                Where-Object { $_.LastWriteTimeUtc -gt $artifactTime } |
                Select-Object -First 1
            if ($null -ne $newer) {
                return $false
            }
        }
    }
    return $true
}

if ($ForceBuild -or -not (Test-StudioArtifactsUpToDate)) {
    Push-Location -LiteralPath $rootDir
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $rootDir 'node_modules\.bin\vite.cmd'))) {
            Write-Host "[Liquid Desktop Studio] Installing frontend dependencies..."
            & $npmCmd install
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed with exit code $LASTEXITCODE."
            }
        }
        & $npmCmd run build
        if ($LASTEXITCODE -ne 0) {
            throw "Build failed with exit code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path -LiteralPath $rustReleaseExe)) {
    throw "Release executable not found after build: $rustReleaseExe"
}
if ((-not (Test-Path -LiteralPath $webviewLoaderDll)) -and (Test-ExeImportsWebView2LoaderDll -ExePath $rustReleaseExe)) {
    throw "WebView2Loader.dll not found next to executable: $webviewLoaderDll"
}

if ($Background) {
    $launchedViaCim = $false
    try {
        $cimRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine      = "`"$rustReleaseExe`""
            CurrentDirectory = $rootDir
        } -ErrorAction Stop
        if ($null -ne $cimRes -and $cimRes.ReturnValue -eq 0) {
            $launchedViaCim = $true
        }
    } catch {
        $launchedViaCim = $false
    }
    if (-not $launchedViaCim) {
        Start-Process -FilePath $rustReleaseExe -WorkingDirectory $rootDir | Out-Null
    }
    Write-Host "[Liquid Desktop Studio] Launched in background: $rustReleaseExe"
    exit 0
}

$proc = Start-Process -FilePath $rustReleaseExe -WorkingDirectory $rootDir -Wait -PassThru
exit $proc.ExitCode

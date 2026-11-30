<div align="center">

# Liquid Desktop Studio

**An optical Liquid Glass desktop environment, Dynamic Island, multi-window Dock, and living audio-reactive canvas for Windows 11.**

[Features](#features) • [Screenshots](#screenshots) • [Architecture](#architecture) • [Quick Start](#quick-start) • [Shortcuts](#shortcuts) • [Performance](#performance) • [Security](#security)

[![CI](https://github.com/hmintrun/make-desktop-better/actions/workflows/ci.yml/badge.svg)](https://github.com/hmintrun/make-desktop-better/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-Windows%2011-0078D4?style=flat-square&logo=windows11&logoColor=white)](https://www.microsoft.com/windows)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=0B1220)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](./LICENSE)

<br />

<img src="docs/screenshots/showcase.png" alt="Liquid Desktop Studio — Showcase workspace on Windows 11" width="100%" />

<sub><em>Showcase scene featuring the optical Liquid Glass widget suite, editorial Hero Clock, WASAPI Horizon Audio Visualizer, Dynamic Island, and Hybrid Multi-Window Dock.</em></sub>

</div>

---

## Why Liquid Desktop Studio?

Customizing a Windows 11 desktop typically requires stitching together **four or five separate background utilities**—Rainmeter for desktop widgets, a third-party Dock, a Taskbar translucent hook, a desktop audio spectrum overlay, and a media Dynamic Island. Running them side by side duplicates system polling loops, fragments visual design languages, burns battery on laptops, and risks stranding a hidden Windows Taskbar when a process crashes.

**Liquid Desktop Studio** consolidates the entire stack into **one cohesive Electron + native C# Win32 runtime**:

- **Unified Visual & Optical System** — Every surface shares real-time wallpaper alignment, procedural SVG squircle refraction, Fresnel specular highlights, and per-widget luminance contrast adaptation.
- **Zero-Dependency Native Win32 Bridge** — `LiquidBridge.exe` compiles locally in seconds via the built-in Windows `.NET Framework 4.x` compiler (`csc.exe`) with zero NuGet packages and zero unsigned binaries tracked in Git.
- **Engineered for Low Overhead** — Capped V8 heap (`--max-old-space-size=192`), adaptive native telemetry cadence, and automatic `0 FPS` occlusion/fullscreen suspension keep idle iGPU usage at **~0%** whenever you focus a maximized app or launch a game.

---

<a id="screenshots"></a>

## Screenshots

| Multi-Window Switcher & Dynamic Dock | System Status Pill & Quick Controls |
| :---: | :---: |
| <img src="docs/screenshots/multiwindow-dock.png" alt="Multi-Window Switcher and Dynamic Dock" width="100%" /> | <img src="docs/screenshots/system-tray-popover.png" alt="System Status Pill and Quick Control Popover" width="100%" /> |
| <sub>Hover or click multi-instance apps to inspect open windows, focus or close individual instances, or spawn a new window on middle-click.</sub> | <sub>Live <code>wlanapi</code> Wi-Fi SSID & signal, Bluetooth audio status, CoreAudio volume, WMI brightness, and 8-second native Taskbar peek.</sub> |
| **Tinted Crystal vs. Full-Color Squircle Icons** | **Workspace Scenes & Optical Canvas** |
| <img src="docs/screenshots/crystal-icons.png" alt="Tinted Crystal vs Full-Color Squircle Icons" width="100%" /> | <img src="docs/screenshots/showcase.png" alt="Full Liquid Glass Desktop Studio Canvas" width="100%" /> |
| <sub>Switch instantly between vibrant <strong>Liquid Squircle</strong> brand emblems and sculpted <strong>Tinted Crystal</strong> monochrome glass glyphs.</sub> | <sub>One-click <strong>Showcase</strong>, <strong>Focus</strong>, <strong>Dev</strong>, and <strong>Zen</strong> presets calibrated across multi-DPI laptop and external displays.</sub> |

---

<a id="features"></a>

## Features

### Optical Liquid Glass Engine
- **Pre-Blurred Wallpaper Alignment** — Serves the active desktop wallpaper from an in-memory `liquid-asset://wallpaper` cache so glass surfaces refract aligned background detail without filesystem thrashing.
- **Procedural SVG Squircle Refraction** — Combines `feTurbulence` and `feDisplacementMap` rim distortion with Fresnel inner specular highlights and tunable blur (`8–36px`), refraction (`0–24`), and tint opacity (`15–75%`).
- **Per-Widget Luminance Contrast** — Samples regional wallpaper brightness beneath each individual widget to adapt light/dark glass polarity and typography contrast automatically.

### Living Desktop Atmosphere & Horizon Audio
- **Weather-Driven Particles** — Ambient rain streaks, dusk fireflies, and sunlit motes react dynamically to live Open-Meteo weather codes.
- **Contextual Edge Aurora** — Soft atmospheric edge glow shifts palette with active Spotify / SMTC album artwork or Pomodoro focus phases.
- **16-Band WASAPI Horizon Visualizer** — Native loopback capture (`AudioVisualizer.cs`) drives a logarithmic Radix-2 FFT across the desktop horizon in **Ribbon**, **Bars**, or **Halo** modes, dropping to **0% CPU** the moment audio pauses or goes silent.

### Hybrid macOS-Style Dock & Multi-Window Switcher
- **Complete Window Discovery** — Imports pinned apps automatically and tracks Win32, elevated, hidden-owner, and UWP (`ApplicationFrameHost`) windows using **Two-Pass executable matching** so sibling installs never collide.
- **60 FPS GPU Cosine Magnification** — Smooth spring-interpolated hover magnification with automatic density scaling for `20+` concurrent apps and drag-to-reorder pinning.
- **Dual Icon Modes** — Toggle on the fly between full-color **Liquid Squircle** emblems (curated vector icons + `48×48` Win32 `SHIL_EXTRALARGE` extraction) and **Tinted Crystal** frosted monochrome glyphs.
- **Multi-Window Picker** — Frosted window count badges, hover/click live window switcher with active/minimized states, per-window `×` close, `+ New Window`, and middle-click instance spawning.

### System Status Pill & Quick Control Popover
- **Native Hardware Status** — Real-time `wlanapi.dll` Wi-Fi SSID & signal percentage, Ethernet detection, and `BluetoothApis.dll` connected device reporting directly inside the Dock pill.
- **Direct Audio & Brightness Controls** — CoreAudio master endpoint slider, scroll-wheel volume adjustment (`±5%`) right over the status pill, and WMI laptop display brightness control.
- **Windows Shell Shortcuts** — One-click `Win+A` Quick Settings, `Win+N` Notification Center, `Win+I` Windows Settings, and an **8-second native System Tray peek** that works seamlessly even when the Taskbar is hidden.

### Safe Windows 11 Taskbar Makeover
- **Collision-Free Hybrid Auto-Hide** — Pairs `SW_HIDE` with `ABS_AUTOHIDE` across primary (`Shell_TrayWnd`) and secondary (`Shell_SecondaryTrayWnd`) displays so the native Taskbar never fights the Liquid Glass Dock.
- **Composition Styling** — Supports `Clear`, `Acrylic`, and `Blur` `SetWindowCompositionAttribute` accent policies plus center alignment and 1-click **Restore Original Taskbar**.
- **Kernel Parent-PID Crash Watchdog** — `LiquidBridge.exe` opens a Win32 `SYNCHRONIZE` handle on the parent Electron PID (verified by process creation timestamp) alongside `SetConsoleCtrlHandler`, `ProcessExit`, and `UnhandledException` hooks—guaranteeing instant Taskbar restoration even if Electron is force-terminated.

### Dynamic Island, Hero Clock & Desktop Widgets
- **Obstruction-Aware Dynamic Island** — Automatically tucks away when a window enters the top zone, peeks smoothly on `180ms` top-edge cursor dwell, displays live SMTC media artwork/waveforms and Pomodoro progress, and expands into the full **Control Center**.
- **Editorial Hero Clock & Desktop Suite** — Borderless centerpiece clock (`Liquid`, `Editorial`, and `Mono` typefaces) with custom countdown pills, paired with **Spotify / SMTC Media**, **System Telemetry**, **Weather & Calendar**, and **Pomodoro & Tasks** widgets.
- **1-Click Workspace Scenes** — Switch instantly between **Showcase**, **Focus**, **Dev**, and **Zen** layouts with symmetric multi-DPI placement across `1280×800` (`150%` DPI) laptops and `1920×1080+` (`100%` DPI) monitors.

### Smart Eco Resource Guard
- **Three Performance Profiles** — Choose between **Epic** (full refraction, particles, and 60 FPS visualizer), **Balanced**, and **Ultra-Light** (static frosted glass, zero particle overhead).
- **Automatic Occlusion & Fullscreen Freeze** — Freezes desktop rendering to `0 FPS` (`~0%` iGPU) whenever a maximized window covers `≥72%` of the workspace or a fullscreen game/video is active.
- **Battery Auto-Eco** — Steps down visual effects automatically on battery power and switches to `Ultra-Light` below your configured battery percentage threshold.

---

<a id="architecture"></a>

## Architecture

Liquid Desktop Studio splits UI rendering, state orchestration, and low-level Windows OS integration across three strictly isolated layers connected by typed preload IPC and a newline-delimited JSON (`NDJSON`) `stdio` stream:

```mermaid
flowchart LR
  subgraph Renderer["Renderer Views (React 19 + Tailwind v4)"]
    Desktop["Desktop Canvas (#/desktop)"]
    Island["Dynamic Island (#/island)"]
    Dock["Hybrid Dock (#/dock)"]
    Preview["Browser Preview (#/preview)"]
  end

  subgraph Main["Electron Main Process (TypeScript)"]
    IPC["Window & Edge Coordinator"]
    Eco["EcoManager (Occlusion & Power)"]
    Assets["Wallpaper Cache (liquid-asset://)"]
    Weather["WeatherService (Open-Meteo HTTPS)"]
    Store["ConfigStore (Atomic JSON)"]
    Bridge["BridgeClient Supervisor"]
  end

  subgraph Native["LiquidBridge.exe (C# / .NET Framework 4.x)"]
    Pinner["WindowPinner (Progman & WinEvents)"]
    Audio["AudioVisualizer (WASAPI 16-Band FFT)"]
    SMTC["SmtcMonitor (WinRT Media Sessions)"]
    Tracker["DockAppTracker (EnumWindows & Icons)"]
    SysCtrl["SystemControls (WLAN / BT / CoreAudio / WMI)"]
    Taskbar["TaskbarManager (Accent & PID Watchdog)"]
    Telem["TelemetryCollector (PDH CPU / GPU / Net)"]
  end

  Renderer <-->|"Context-Isolated Preload IPC"| IPC
  IPC --- Eco
  IPC --- Assets
  IPC --- Weather
  IPC --- Store
  IPC --- Bridge
  Bridge <-->|"NDJSON over stdio (--parent-pid)"| Native
```

### How the Native NDJSON Bridge Works

1. **Zero-SDK Local Compilation** — `native/build-bridge.ps1` compiles eight self-contained C# files directly with `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`, resolving WinRT `.winmd` contracts from `System32\WinMetadata` on Windows 11 or falling back automatically to `Windows Kits\10\UnionMetadata` on Windows Server / CI runners.
2. **Bidirectional `NDJSON` Stream** — Electron's `BridgeClient` spawns `LiquidBridge.exe --parent-pid <pid>` over UTF-8 `stdin`/`stdout`. Commands (`pinDesktop`, `setWorkspaceZones`, `setAudioEnabled`, `dockAction`, `systemControl`, `applyTaskbar`, `setTelemetryPolicy`) stream down `stdin`, while event-driven snapshots (`dockApps`, `media`, `audio`, `telemetry`, `workspaceVisibility`, `systemStatus`, `taskbarState`) stream back as single-line JSON payloads.
3. **Fault-Isolated Supervision** — `BridgeClient` supervises `LiquidBridge.exe` with bounded exponential backoff (`1s → 15s`) and replays active HWND pins, workspace obstruction zones, and Taskbar policies transparently on reconnect.

---

<a id="performance"></a>

## Performance

| Runtime State / Profile | Desktop Canvas & Particles | Horizon Audio FFT | Telemetry Cadence | Target CPU / iGPU Budget |
| :--- | :--- | :--- | :--- | :--- |
| **Epic** *(AC Power)* | Full SVG refraction + weather particles (`60 FPS` cap) | Active while media plays (`0%` when silent) | `1,000 ms` | `< 2%` CPU • Low active iGPU |
| **Balanced** *(Default)* | Optical glass + subtle ambient motion (`30–60 FPS`) | Active while media plays (`0%` when silent) | `2,000 ms` | `< 1%` CPU • Minimal iGPU |
| **Ultra-Light** *(Battery Saver)* | Static frosted glass, particles & ripples disabled | Disabled | `4,000 ms` | `~0.2%` CPU • `~0%` iGPU |
| **Occluded / Fullscreen Freeze** | **Suspended (`0 FPS`)** when desktop covered `≥72%` or fullscreen active | **Paused (`0%` CPU)** | `10,000 ms` / Paused | **`~0%` CPU • `~0%` iGPU** |

- **Memory Footprint**: Electron's V8 old-generation heap is capped at `192 MB` (`--max-old-space-size=192`), while `LiquidBridge.exe` runs in a lean `~18–28 MB` native working set.

---

<a id="quick-start"></a>

## Quick Start

### Prerequisites

- **OS**: Windows 11 x64 *(Windows 10 22H2 x64 also supported for core widgets and Dock)*
- **Node.js**: `v22.12+` and `npm`
- **Compiler**: Built-in Windows `.NET Framework 4.x` (`csc.exe` ships pre-installed with Windows—no Visual Studio or external SDK required)

### Installation & Launch

```powershell
git clone https://github.com/hmintrun/make-desktop-better.git
cd make-desktop-better
npm install

# Launch silently in the background (auto-builds on first run)
npm run launch
```

To run attached to your terminal instead, or cleanly stop the studio and restore the native Windows Taskbar:

```powershell
# Start in foreground (idempotent: restarts any existing studio instance cleanly)
npm start

# Stop all studio processes and restore original Windows 11 Taskbar settings
npm run stop
```

### NPM Scripts Reference

| Script | Description |
| :--- | :--- |
| `npm run launch` | Builds missing artifacts automatically and launches Liquid Desktop Studio silently in the background. |
| `npm start` | Cleanly stops any running instance, builds if needed, and starts the studio in the foreground. |
| `npm run stop` | Gracefully terminates Electron and `LiquidBridge.exe`, restoring the native Windows 11 Taskbar. |
| `npm run dev` | Starts Vite HMR (`http://localhost:5173`, plus browser showcase at `/#/preview`) alongside Electron. |
| `npm run build` | Compiles `native/bin/LiquidBridge.exe`, `dist-electron/`, and the production Vite renderer bundle in `dist/`. |
| `npm run build:bridge` | Compiles only the native C# Win32/WinRT helper (`native/build-bridge.ps1`). |
| `npm run build:electron` | Compiles Electron main and preload TypeScript (`tsconfig.electron.json`). |
| `npm run build:renderer` | Builds the React 19 + Tailwind CSS v4 renderer bundle with Vite. |
| `npm run typecheck` | Runs strict `--noEmit` TypeScript verification across both renderer and Electron main configs. |
| `npm test` | Executes the Vitest + React Testing Library unit and component test suite. |
| `npm run build:rust` | Builds the shared renderer and the Tauri release executable. Requires a Rust toolchain targeting Windows, a compatible Windows linker, and WebView2. |
| `npm run launch:rust` / `npm run stop:rust` | Starts the current Tauri build in the background or stops it and allows the taskbar recovery helper to finish. |
| `cargo test --workspace --locked` | Runs the Tauri and Rust crate tests. Build the renderer first with `npm run build:renderer`. |

---

<a id="shortcuts"></a>

## Shortcuts

| Shortcut / Interaction | Action |
| :--- | :--- |
| `Ctrl + Alt + D` | **Toggle Desktop Studio** — Hide or show Desktop Widgets, Dynamic Island, and Dock simultaneously (restores Windows Taskbar while hidden). |
| `Ctrl + Alt + E` | **Toggle Ultra-Light Eco Mode** — Switch instantaneously between `Ultra-Light` battery saver and your active `Balanced` / `Epic` profile. |
| **Hover / Click Multi-Window Dock Icon** | Opens the **Multi-Window Switcher** popover to focus or close individual windows, or spawn a new window. |
| **Middle-Click Dock Icon** | Launches a new window instance of the application (`--new-window` / `-n` where supported). |
| **Right-Click Dock Icon** | Opens the glass context menu: focus/launch app, open new window, pin/unpin from Dock, or close all open windows. |
| **Scroll Wheel on System Status Pill** | Adjusts master system audio volume in `±5%` increments directly from the Dock. |
| **Top-Edge Cursor Dwell (`180ms`)** | Peeks the Dynamic Island over a maximized window when Smart Auto-Hide is active. |
| **Bottom-Edge Cursor Dwell (`120ms`)** | Peeks the Liquid Glass Dock when Smart Auto-Hide has tucked it away. |
| **System Tray Liquid Orb** | Left-click to open Control Center; right-click for quick Scene presets, Eco profiles, monitor selection, layout reset, and Taskbar restore. |

---

## Project Structure

```text
make-desktop-better/
├── .github/workflows/
│   └── ci.yml                       # Windows x64 CI: parity check, typecheck, Vitest & full native/Electron build
├── docs/screenshots/                # High-DPI showcase, Dock switcher, status popover & icon mode captures
├── electron/
│   ├── main.ts                      # Multi-window coordinator, edge peek sensors & IPC handlers
│   ├── preload.ts                   # Context-isolated window.liquidAPI bridge
│   ├── bridge-client.ts             # NDJSON stdio supervisor for LiquidBridge.exe
│   ├── eco-manager.ts               # Occlusion, fullscreen & battery state machine
│   ├── store.ts                     # Atomic JSON configuration store & scene presets
│   ├── tray.ts                      # Programmatic Liquid Orb tray icon & quick menu
│   ├── wallpaper.ts                 # In-memory liquid-asset:// wallpaper protocol handler
│   └── weather.ts                   # Cached Open-Meteo HTTPS forecast & geocoding client
├── native/
│   ├── Program.cs                   # NDJSON stdio dispatcher & kernel parent-PID SYNCHRONIZE watchdog
│   ├── WindowPinner.cs              # Progman desktop Z-order pinning & workspace obstruction detector
│   ├── AudioVisualizer.cs           # WASAPI loopback capture & 16-band Radix-2 FFT
│   ├── SmtcMonitor.cs               # Windows Runtime SMTC media session & artwork listener
│   ├── DockAppTracker.cs            # Win32/UWP window enumeration & 48x48 SHIL_EXTRALARGE icons
│   ├── SystemControls.cs            # Native WlanApi, BluetoothApis, CoreAudio & WMI brightness controls
│   ├── TaskbarManager.cs            # Collision-free hybrid auto-hide, accent policy & crash-safe restore
│   ├── TelemetryCollector.cs        # PDH CPU/GPU/Network counters, memory & battery telemetry
│   └── build-bridge.ps1             # Zero-NuGet C# build script (Windows 11 + Windows Server SDK fallback)
├── scripts/
│   ├── start-studio.ps1             # Idempotent foreground/background launcher & clean shutdown tool
│   └── launch-hidden.vbs            # Console-free background process wrapper
├── src/
│   ├── components/
│   │   ├── atmosphere/              # LivingAtmosphereCanvas & HorizonAudioVisualizer
│   │   ├── controls/                # Expandable ControlCenter settings studio
│   │   ├── dock/                    # LiquidGlassDock, SquircleAppIcon, WindowSwitcher & SystemTrayPopover
│   │   ├── glass/                   # Procedural SVG LiquidGlassFilters & LiquidGlassSurface
│   │   ├── island/                  # Top-edge DynamicIsland media, timer & telemetry pill
│   │   └── widgets/                 # HeroClock, ClockWeather, Spotify, Telemetry & StudyFocus widgets
│   ├── lib/                         # Shared types, contrast math, Eco rules, Pomodoro FSM & layout utilities
│   └── views/                       # DesktopView, IslandView, DockView & synthetic Preview mode
└── tests/                           # Vitest + React Testing Library unit & component test suites
```

---

<a id="security"></a>

## Security & Privacy

- **Zero Unsigned Binaries in Source Control** — `native/bin/LiquidBridge.exe` and all `.exe` / `.dll` outputs are gitignored and compiled locally on your machine from auditable C# source in [`native/`](./native).
- **Hardened Electron Sandboxing** — Every `BrowserWindow` enforces `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`, `setWindowOpenHandler(() => ({ action: 'deny' }))`, and strict origin navigation guards.
- **Memory-Scoped Custom Protocol** — `liquid-asset://` serves exclusively the in-memory desktop wallpaper buffer (`liquid-asset://wallpaper`) with `X-Content-Type-Options: nosniff` and never exposes arbitrary filesystem paths.
- **Strict External URI Allowlist** — External launch requests validate URLs through `new URL()`, permitting only `https://`, `http://`, and argument-safe `spotify:` URIs while blocking `file://`, UNC paths, and shell command injection.
- **Local-First & Zero Telemetry** — All preferences, pinned apps, and Pomodoro tasks stay locally in `%APPDATA%\liquid-desktop-studio\`. No analytics, tracking SDKs, or API keys are used; the sole external request is an anonymous HTTPS weather query to [Open-Meteo](https://open-meteo.com/).

---

## Contributing

Contributions, bug reports, and multi-DPI/hardware edge-case fixes are welcome!

1. Fork the repository and create a feature branch (`git checkout -b feat/your-improvement`).
2. Keep `src/lib/types.ts` and `src/lib/types.electron.d.ts` byte-identical when updating shared IPC contracts.
3. Verify all checks pass before opening a Pull Request:
   ```powershell
   npm run typecheck
   npm test
   npm run build
   ```

---

## License

Released under the [MIT License](./LICENSE).

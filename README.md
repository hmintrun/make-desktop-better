<div align="center">

# Liquid Desktop Studio

**An optical Liquid Glass desktop environment, Dynamic Island, multi-window Dock, and living audio-reactive canvas for Windows 11 — powered by Tauri v2 & Pure Rust.**

[Features](#features) • [Screenshots](#screenshots) • [Architecture](#architecture) • [Quick Start](#quick-start) • [Shortcuts](#shortcuts) • [Performance](#performance) • [Security](#security)

[![CI](https://github.com/hmintrun/make-desktop-better/actions/workflows/ci.yml/badge.svg)](https://github.com/hmintrun/make-desktop-better/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-Windows%2011-0078D4?style=flat-square&logo=windows11&logoColor=white)](https://www.microsoft.com/windows)
[![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?style=flat-square&logo=tauri&logoColor=0B1220)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Stable-CE422B?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=0B1220)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](./LICENSE)

<br />

<img src="docs/screenshots/showcase.png" alt="Liquid Desktop Studio — Showcase workspace on Windows 11" width="100%" />

<sub><em>Showcase scene featuring the optical Liquid Glass widget suite, editorial Hero Clock, 60 Hz WASAPI Horizon Audio Visualizer, Dynamic Island, and Hybrid Multi-Window Dock.</em></sub>

</div>

---

## Why Liquid Desktop Studio?

Customizing a Windows 11 desktop typically requires stitching together **four or five separate background utilities**—Rainmeter for desktop widgets, a third-party Dock, a Taskbar translucent hook, a desktop audio spectrum overlay, and a media Dynamic Island. Running them side by side duplicates system polling loops, fragments visual design languages, burns battery on laptops, and risks stranding a hidden Windows Taskbar when a process crashes.

**Liquid Desktop Studio** consolidates the entire stack into **one single native Tauri v2 + Pure Rust binary**:

- **Unified Visual & Optical System** — Every surface shares real-time wallpaper alignment, worker-thread Gaussian optical pre-blur, procedural SVG squircle refraction, Fresnel specular highlights, and per-widget luminance contrast adaptation.
- **Pure Rust Native Win32/WinRT Engine** — Three modular Rust crates (`liquid-core`, `liquid-media-telem`, `liquid-desktop-win32`) interface directly with Win32, NT (`NtQuerySystemInformation`), WinRT SMTC, WASAPI, PDH, and DWM—with zero bundled Chromium, zero Node.js runtime, and zero `.NET` bridge subprocesses.
- **Engineered for Ultra-Low Overhead** — Uses Windows 11's built-in WebView2 runtime, event-driven `SetWinEventHook` / WASAPI callbacks, adaptive telemetry cadence, and automatic `0 FPS` occlusion/fullscreen suspension so idle CPU and iGPU usage drop to **~0%** whenever you focus a maximized app or launch a game.

---

<a id="screenshots"></a>

## Screenshots

| Multi-Window Switcher & Dynamic Dock | System Status Pill & Quick Controls |
| :---: | :---: |
| <img src="docs/screenshots/multiwindow-dock.png" alt="Multi-Window Switcher and Dynamic Dock" width="100%" /> | <img src="docs/screenshots/system-tray-popover.png" alt="System Status Pill and Quick Control Popover" width="100%" /> |
| <sub>Hover or click multi-instance apps to inspect open windows with live previews, focus or close individual instances, or spawn a new window on middle-click.</sub> | <sub>Live <code>wlanapi</code> Wi-Fi SSID & signal, Bluetooth audio status, CoreAudio volume, LCD IOCTL brightness, and 8-second native Taskbar peek.</sub> |
| **Tinted Crystal vs. Full-Color Squircle Icons** | **Workspace Scenes & Optical Canvas** |
| <img src="docs/screenshots/crystal-icons.png" alt="Tinted Crystal vs Full-Color Squircle Icons" width="100%" /> | <img src="docs/screenshots/showcase.png" alt="Full Liquid Glass Desktop Studio Canvas" width="100%" /> |
| <sub>Switch instantly between vibrant <strong>Liquid Squircle</strong> brand emblems and sculpted <strong>Tinted Crystal</strong> monochrome glass glyphs.</sub> | <sub>One-click <strong>Showcase</strong>, <strong>Focus</strong>, <strong>Dev</strong>, and <strong>Zen</strong> presets calibrated across multi-DPI laptop and external displays.</sub> |

---

<a id="features"></a>

## Features

### Optical Liquid Glass Engine
- **Rust Worker-Thread Pre-Blurred Wallpaper** — Reads the active wallpaper directly from the Win32 Registry (`winreg`), watches changes via `notify`, and serves `0.5x` saturated Gaussian-blurred JPEGs from an in-memory 4-entry LRU cache over `http://liquid-asset.localhost/` without blocking the UI thread.
- **Procedural SVG Squircle Refraction** — Combines `feTurbulence` and `feDisplacementMap` rim distortion with Fresnel inner specular highlights and tunable blur (`8–36px`), refraction (`0–24`), and tint opacity (`15–75%`).
- **O(1) Album Palette & Per-Widget Luminance** — Extracts dominant 12-bucket HSL album colors (`dominantColorHex`) natively in Rust and adapts glass polarity and typography contrast beneath each widget automatically.

### Living Desktop Atmosphere & Horizon Audio
- **Weather-Driven Particles** — Ambient rain streaks, dusk fireflies, and sunlit motes react dynamically to live Open-Meteo weather codes.
- **Contextual Edge Aurora** — Soft atmospheric edge glow shifts palette with active Spotify / SMTC album artwork or Pomodoro focus phases.
- **60 Hz 16-Band WASAPI Horizon Visualizer** — Event-driven WASAPI loopback capture (`AUDCLNT_STREAMFLAGS_EVENTCALLBACK`) drives a zero-allocation 256-point Radix-2 FFT across the desktop horizon in **Ribbon**, **Bars**, or **Halo** modes, dropping to **0% CPU** the moment audio pauses or goes silent.

### Hybrid macOS-Style Dock & Multi-Window Switcher
- **Event-Driven Window Discovery (`< 5ms`)** — Tracks pinned apps plus Win32, elevated, hidden-owner, and UWP (`ApplicationFrameHost`) windows via `SetWinEventHook` with a 512-entry `SHIL_EXTRALARGE` PNG LRU icon cache and two-pass executable matching so sibling installs never collide.
- **60 FPS GPU Cosine Magnification** — Smooth spring-interpolated hover magnification with automatic density scaling for `20+` concurrent apps and drag-to-reorder pinning.
- **Dual Icon Modes** — Toggle on the fly between full-color **Liquid Squircle** emblems and sculpted **Tinted Crystal** frosted monochrome glyphs.
- **Multi-Window Picker & Native Tray Overflow** — Frosted window count badges, live DWM window preview switcher with active/minimized states, per-window `×` close, `+ New Window`, middle-click spawning, and a rebuilt Liquid Glass System Tray overflow popover (`tray_monitor.rs`).

### System Status Pill & Quick Control Popover
- **Native Hardware Status** — Real-time `wlanapi.dll` Wi-Fi SSID & signal percentage, Ethernet detection, and `BluetoothApis.dll` connected device reporting directly inside the Dock pill.
- **Direct Audio & LCD Brightness Controls** — CoreAudio master endpoint slider, scroll-wheel volume adjustment (`±5%`) over the status pill, and direct `IOCTL_VIDEO_QUERY/SET_DISPLAY_BRIGHTNESS` (with WMI fallback) laptop display brightness control.
- **Windows Shell Shortcuts** — One-click `Win+A` Quick Settings, `Win+N` Notification Center, `Win+I` Windows Settings, and an **8-second native System Tray peek** that works seamlessly even when the Taskbar is hidden.

### Safe Windows 11 Taskbar Makeover
- **Collision-Free Hybrid Auto-Hide** — Pairs `SW_HIDE` with `ABS_AUTOHIDE` across primary (`Shell_TrayWnd`) and secondary (`Shell_SecondaryTrayWnd`) displays so the native Taskbar never fights the Liquid Glass Dock.
- **Composition Styling** — Supports `Clear`, `Acrylic`, and `Blur` `SetWindowCompositionAttribute` accent policies plus center alignment and 1-click **Restore Original Taskbar**.
- **Self-Spawned Crash-Safe `--taskbar-watchdog`** — Whenever Taskbar customization is active, `liquid-desktop-studio.exe` spawns itself in a tiny, zero-WebView watchdog mode (`~1.5 MB RAM`, `0% CPU`). The watchdog opens the parent PID with `OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)`, validates `GetProcessTimes` against PID reuse, blocks on `WaitForSingleObject(INFINITE)`, and immediately restores `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`, and modified Registry keys if the main app crashes or is force-killed via Task Manager.

### Dynamic Island, Hero Clock & Desktop Widgets
- **Obstruction-Aware Dynamic Island** — Automatically tucks away when a window enters the top zone, peeks smoothly on `180ms` top-edge cursor dwell, displays live SMTC media artwork/waveforms and Pomodoro progress, and expands into the full **Control Center**.
- **Editorial Hero Clock & Desktop Suite** — Borderless centerpiece clock (`Liquid`, `Editorial`, and `Mono` typefaces) with custom countdown pills, paired with **Spotify / SMTC Media**, **System Telemetry**, **Weather & Calendar**, and **Pomodoro & Tasks** widgets.
- **1-Click Workspace Scenes** — Switch instantly between **Showcase**, **Focus**, **Dev**, and **Zen** layouts with symmetric multi-DPI placement across `1280×800` (`150%` DPI) laptops and `1920×1080+` (`100%` DPI) monitors.

### Smart Eco Resource Guard
- **Three Performance Profiles** — Choose between **Epic** (full refraction, particles, and 60 Hz visualizer), **Balanced**, and **Ultra-Light** (static frosted glass, zero particle overhead).
- **Automatic Occlusion & Fullscreen Freeze** — Freezes desktop rendering to `0 FPS` (`~0%` iGPU) whenever a maximized window covers `≥72%` of the workspace or a fullscreen game/video is active.
- **Battery Auto-Eco** — Steps down visual effects automatically on battery power and switches to `Ultra-Light` below your configured battery percentage threshold.

---

<a id="architecture"></a>

## Architecture

Liquid Desktop Studio pairs a React 19 optical UI running inside Windows 11's native WebView2 runtime with a Tauri v2 shell and three modular Pure Rust crates compiled into a single native binary:

```mermaid
flowchart LR
  subgraph Renderer["React 19 Views (WebView2 + Tailwind v4)"]
    Desktop["Desktop Canvas (#/desktop)"]
    Island["Dynamic Island (#/island)"]
    Dock["Hybrid Dock (#/dock)"]
    Preview["Browser Preview (#/preview)"]
  end

  subgraph Shell["Tauri v2 Shell (src-tauri/)"]
    IPC["28 Commands & 15 Events (tauri-api.ts)"]
    HitTest["Cursor Hit-Test & Edge Dwell (hit_test.rs)"]
    AssetProto["liquid-asset:// Protocol (Wallpaper & Pre-Blur)"]
    TrayLock["Liquid Orb Tray & Named-Pipe Lock"]
  end

  subgraph Core["Pure Rust Crate: liquid-core"]
    Store["ConfigStore, Multi-DPI Layout & Scenes"]
    Eco["EcoManager (Occlusion, Fullscreen & Battery)"]
    Optics["WallpaperManager (Gaussian Blur LRU & HSL)"]
    Weather["WeatherService (Open-Meteo rustls HTTPS)"]
  end

  subgraph MediaTelem["Pure Rust Crate: liquid-media-telem"]
    Audio["AudioVisualizer (60 Hz WASAPI 16-Band FFT)"]
    SMTC["SmtcMonitor (WinRT Media & Dominant Color)"]
    Telem["TelemetryCollector (NT/Win32/PDH Metrics)"]
  end

  subgraph DesktopWin32["Pure Rust Crate: liquid-desktop-win32"]
    Pinner["WindowPinner (Progman & SetWinEventHook)"]
    Tracker["DockAppTracker & Window Previews (512 Icon LRU)"]
    SysCtrl["SystemControls (WLAN / BT / CoreAudio / IOCTL)"]
    Taskbar["TaskbarManager & --taskbar-watchdog"]
    TrayMon["TrayMonitor (Native Tray Overflow)"]
  end

  Renderer <-->|"Tauri v2 IPC & liquid-asset://"| Shell
  Shell --- Core
  Shell --- MediaTelem
  Shell --- DesktopWin32
```

### How the Pure Rust Runtime Works

1. **Zero-Copy Click-Through Hit-Testing** — On Windows WebView2, each view reports its active `InteractiveRect[]` boxes to `src-tauri/src/hit_test.rs`, which samples `GetCursorPos` natively and toggles `WS_EX_TRANSPARENT` so clicks pass cleanly to underlying desktop icons and apps.
2. **Crash-Safe `--taskbar-watchdog`** — When Taskbar auto-hide or accent styling is enabled, `liquid-desktop-studio.exe` spawns a lightweight self-invocation (`--taskbar-watchdog <parent_pid> ...`) that skips Tauri/WebView2 initialization entirely, waits on the parent kernel handle at `0% CPU`, and restores the native Windows Taskbar on any abnormal exit.
3. **Single-Instance Kernel Lock** — `src-tauri/src/runtime_lock.rs` acquires a `FILE_FLAG_FIRST_PIPE_INSTANCE` named pipe (`\\.\pipe\liquid-desktop-studio-<sha1>`) keyed by `%APPDATA%\liquid-desktop-studio`, preventing conflicting instances across worktrees or builds.

---

<a id="performance"></a>

## Performance

| Runtime State / Profile | Desktop Canvas & Particles | Horizon Audio FFT | Telemetry Cadence | Target CPU / iGPU & RAM Budget |
| :--- | :--- | :--- | :--- | :--- |
| **Epic** *(AC Power)* | Full SVG refraction + weather particles (`30 FPS` canvas cap) | Event-driven `60 Hz` WASAPI (`0%` when silent) | `1,000 ms` | `< 1.5%` CPU • Low active iGPU • `~45–75 MB` total |
| **Balanced** *(Default)* | Optical glass + subtle ambient motion (`24 FPS` canvas cap) | Event-driven `60 Hz` WASAPI (`0%` when silent) | `2,000 ms` | `< 0.8%` CPU • Minimal iGPU • `~40–65 MB` total |
| **Ultra-Light** *(Battery Saver)* | Static frosted glass, particles & ripples disabled (`0 FPS`) | Disabled | `4,000 ms` | `~0.1%` CPU • `~0%` iGPU • `~35–55 MB` total |
| **Occluded / Fullscreen Freeze** | **Suspended (`0 FPS`)** when desktop covered `≥72%` or fullscreen active | **Paused (`0%` CPU)** | `10,000 ms` / Paused | **`~0%` CPU • `~0%` iGPU** |

- **Native Footprint**: Single self-contained release binary (`~5–10 MB` with embedded `dist/` frontend assets), `< 5 ms` cold telemetry prime, sub-millisecond 16-band Radix-2 FFT, and `~1.5 MB` RAM / `0%` CPU for the `--taskbar-watchdog` recovery guard.
- Run `npm run bench` at any time to measure live cold-start latency, working-set & private memory, 16-band FFT latency, and wallpaper optical pre-blur latency on your machine.

---

<a id="quick-start"></a>

## Quick Start

### Prerequisites

- **OS**: Windows 11 x64 with Microsoft Edge WebView2 Runtime *(pre-installed on Windows 11; Windows 10 22H2 x64 also supported for core widgets and Dock)*
- **Node.js**: `v22.12+` and `npm`
- **Rust Toolchain**: `rustup` (`stable` toolchain) + a Windows linker (either [MSYS2 UCRT64](https://www.msys2.org/) with `stable-x86_64-pc-windows-gnu`, or Visual Studio C++ Build Tools with `stable-x86_64-pc-windows-msvc`)

### Installation & Launch

```powershell
git clone https://github.com/hmintrun/make-desktop-better.git
cd make-desktop-better
npm install

# Build and launch silently in the background
npm run launch
```

To run attached to your terminal, develop with Vite HMR, benchmark, or cleanly stop the studio and restore the native Windows Taskbar:

```powershell
# Start in foreground (cleanly stops any existing instance, builds if needed, and launches)
npm start

# Stop all studio processes cleanly and restore original Windows 11 Taskbar settings
npm run stop

# Live development with Vite HMR (http://127.0.0.1:5173, browser preview at /#/preview) + Tauri v2
npm run dev

# Build production renderer (dist/) and optimized Rust release binary
npm run build

# Run 5-iteration Rust/Tauri native benchmark (cold start, RAM, FFT, optical blur)
npm run bench
```

### NPM Scripts Reference

| Script | Description |
| :--- | :--- |
| `npm run launch` | Stops any running instance cleanly, builds if needed, and launches Liquid Desktop Studio silently in the background. |
| `npm start` | Stops any running instance cleanly, builds if needed, and runs the release binary in the foreground. |
| `npm run stop` | Gracefully stops all Studio processes across the session, allows `--taskbar-watchdog` to restore the Taskbar, and verifies the named-pipe lock is released. |
| `npm run dev` | Starts Vite HMR (`http://127.0.0.1:5173`, plus standalone browser preview at `/#/preview`) alongside `cargo run` for the Tauri v2 backend. |
| `npm run build` | Builds the Vite renderer (`dist/`, skipped when up to date) and compiles `target/release/liquid-desktop-studio.exe` (`--release --locked`). |
| `npm run build:renderer` | Builds only the React 19 + Tailwind CSS v4 renderer bundle into `dist/`. |
| `npm run bench` | Runs `scripts/bench.ps1` (`--bench-once`) across 5 iterations and prints cold-start ms, peak working-set/private MB, 16-band FFT latency, and wallpaper optical blur metrics. |
| `npm run typecheck` | Runs strict TypeScript verification (`tsc --noEmit`). |
| `npm test` | Executes the Vitest + React Testing Library unit and component test suite. |
| `cargo test --workspace --locked` | Runs all Rust unit and Windows integration tests across `liquid-core`, `liquid-media-telem`, `liquid-desktop-win32`, and `src-tauri`. |

<sub><em>Note: Legacy `*:rust` aliases (`dev:rust`, `build:rust`, `start:rust`, `launch:rust`, `stop:rust`, `bench:rust`) remain wired to the primary scripts above for muscle-memory compatibility.</em></sub>

---

<a id="shortcuts"></a>

## Shortcuts

| Shortcut / Interaction | Action |
| :--- | :--- |
| `Ctrl + Alt + D` | **Toggle Desktop Studio** — Hide or show Desktop Widgets, Dynamic Island, and Dock simultaneously (restores Windows Taskbar while hidden). |
| `Ctrl + Alt + E` | **Toggle Ultra-Light Eco Mode** — Switch instantaneously between `Ultra-Light` battery saver and your active `Balanced` / `Epic` profile. |
| **Hover / Click Multi-Window Dock Icon** | Opens the **Multi-Window Switcher** popover with live previews to focus or close individual windows, or spawn a new window. |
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
│   └── ci.yml                       # Windows x64 CI: typecheck, Vitest, rustfmt, release build & cargo test
├── Cargo.toml                       # Rust workspace root (liquid-core, liquid-media-telem, liquid-desktop-win32, src-tauri)
├── docs/screenshots/                # High-DPI showcase, Dock switcher, status popover & icon mode captures
├── rust/
│   ├── DECISIONS.md                 # Architecture Decision Records (ADR-001 .. ADR-007)
│   ├── GLOSSARY.md                  # Canonical TypeScript <-> Rust domain & wire contract glossary
│   ├── MAP.md                       # Workspace crate ownership & migration completion map
│   └── crates/
│       ├── liquid-core/             # Models, atomic ConfigStore, multi-DPI layout, Eco FSM, Open-Meteo & optical wallpaper blur
│       ├── liquid-media-telem/      # 60 Hz WASAPI loopback FFT, WinRT SMTC monitor & direct NT/Win32/PDH telemetry
│       └── liquid-desktop-win32/    # Progman pinner, Dock tracker, window previews, system controls, Taskbar & --taskbar-watchdog
├── src-tauri/
│   ├── tauri.conf.json              # Tauri v2 app metadata, capabilities & embedded frontendDist
│   └── src/
│       ├── main.rs                  # App bootstrap, single-instance lock, liquid-asset:// protocol & background loops
│       ├── state.rs                 # Thread-safe shared AppState orchestrating all Rust subsystems
│       ├── commands.rs              # 28 typed Tauri IPC commands & 15 canonical frontend events
│       ├── displays.rs              # Multi-DPI Win32 monitor enumeration & work-area tracking
│       ├── hit_test.rs              # Native cursor hit-testing (WS_EX_TRANSPARENT) & edge dwell peek sensors
│       ├── tray.rs                  # Procedural Liquid Orb tray icon & quick menu
│       ├── runtime_lock.rs          # Kernel named-pipe single-instance lock (\\.\pipe\liquid-desktop-studio-<sha1>)
│       └── bench.rs                 # Standalone --bench-once subsystem & optical latency harness
├── scripts/
│   ├── start-studio.ps1             # Unified idempotent foreground/background/dev launcher & clean shutdown tool
│   ├── bench.ps1                    # Pure Rust benchmark runner (cold start, RAM, FFT & optical blur report)
│   ├── build-renderer.cjs           # Content-hashed incremental Vite build wrapper
│   └── launch-hidden.vbs            # Console-free background process wrapper
├── src/
│   ├── components/
│   │   ├── atmosphere/              # LivingAtmosphereCanvas & HorizonAudioVisualizer
│   │   ├── controls/                # Expandable ControlCenter settings studio
│   │   ├── dock/                    # LiquidGlassDock, SquircleAppIcon, WindowSwitcher, TrayOverflowPopover & SystemTrayPopover
│   │   ├── glass/                   # Procedural SVG LiquidGlassFilters & LiquidGlassSurface
│   │   ├── island/                  # Top-edge DynamicIsland media, timer & telemetry pill
│   │   └── widgets/                 # HeroClock, ClockWeather, Spotify, Telemetry & StudyFocus widgets
│   ├── lib/                         # tauri-api.ts bridge, shared types.ts, contrast math, Eco rules, Pomodoro FSM & layout utils
│   └── views/                       # DesktopView, IslandView, DockView & synthetic Preview mode
└── tests/                           # Vitest + React Testing Library unit, bridge & component test suites
```

---

<a id="security"></a>

## Security & Privacy

- **Zero Unsigned Binaries in Source Control** — All compiled `.exe`, `.dll`, and `.pdb` outputs are gitignored and built locally from auditable Rust and TypeScript source.
- **Capability-Scoped Tauri v2 WebView2** — Runs with `withGlobalTauri: false`, explicit Tauri v2 capability permissions (`src-tauri/capabilities/default.json`), and a typed `window.liquidAPI` bridge (`src/lib/tauri-api.ts`) exposing only the 28 declared commands and 15 events.
- **Memory-Scoped Custom Protocol** — `http://liquid-asset.localhost/` serves exclusively the in-memory desktop wallpaper and pre-blurred JPEG cache with `X-Content-Type-Options: nosniff` and never exposes arbitrary filesystem paths.
- **Strict External URI Allowlist** — External launch commands parse and validate URLs with Rust's `url` crate, permitting only `https://`, `http://`, and argument-safe `spotify:` URIs while blocking `file://`, UNC paths, and shell injection.
- **Session-Isolated Named-Pipe Lock** — `runtime_lock.rs` creates its single-instance pipe with `FILE_FLAG_FIRST_PIPE_INSTANCE | PIPE_REJECT_REMOTE_CLIENTS` so remote network clients cannot touch the lock.
- **Local-First & Zero Telemetry** — All preferences, pinned apps, and Pomodoro tasks stay locally in `%APPDATA%\liquid-desktop-studio\` (atomic `.tmp` + rename writes). No analytics, tracking SDKs, or API keys are used; the sole external request is an anonymous `rustls` HTTPS weather query to [Open-Meteo](https://open-meteo.com/).

---

## Contributing

Contributions, bug reports, and multi-DPI/hardware edge-case fixes are welcome!

1. Fork the repository and create a feature branch (`git checkout -b feat/your-improvement`).
2. Keep `src/lib/types.ts` and `rust/crates/liquid-core/src/models.rs` aligned when updating shared IPC contracts (see [rust/GLOSSARY.md](./rust/GLOSSARY.md)).
3. Verify all checks pass before opening a Pull Request:
   ```powershell
   npm run typecheck
   npm test
   cargo fmt --all --check
   cargo test --workspace --locked
   npm run build
   ```

---

## License

Released under the [MIT License](./LICENSE).

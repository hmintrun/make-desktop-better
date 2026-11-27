# Liquid Desktop Studio

**Apple Liquid Glass Desktop Widgets, Living Atmosphere Canvas, Dynamic Island, Multi-Window Hybrid Dock & Smart Eco Engine for Windows 11.**

*Bộ giao diện Desktop thế hệ mới lấy cảm hứng từ Apple Liquid Glass dành cho Windows 11 — tích hợp hiệu ứng khúc xạ kính quang học thời gian thực, hình nền khí quyển sống động, sóng nhạc WASAPI, Dynamic Island, thanh Dock đa cửa sổ thông minh và cơ chế tiết kiệm tài nguyên tự động.*

[![Platform: Windows 11](https://img.shields.io/badge/Platform-Windows%2011%20x64-0078D4?style=flat-square)](https://www.microsoft.com/windows)
[![Runtime: Electron + React 19](https://img.shields.io/badge/Stack-Electron%2038%20%2B%20React%2019%20%2B%20TypeScript-38BDF8?style=flat-square)](https://www.electronjs.org/)
[![Native Bridge: C# Win32 / WASAPI / WinRT](https://img.shields.io/badge/Native%20Bridge-C%23%20Win32%20%7C%20WASAPI%20%7C%20WinRT-818CF8?style=flat-square)](./native)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](./LICENSE)

![Liquid Desktop Studio Showcase](docs/screenshots/showcase.png)

---

## Overview / Tổng quan

### English
**Liquid Desktop Studio** transforms the Windows 11 desktop into a cohesive, tactile workspace built on **Apple Liquid Glass optics** without modifying system files or requiring third-party drivers. A lightweight Electron + React 19 UI layer pairs with a zero-dependency native C# helper (`LiquidBridge.exe`, compiled locally on first launch via built-in `.NET Framework csc.exe`) to deliver native Win32 Z-order desktop pinning, WASAPI loopback 16-band FFT audio spectrum, Windows SMTC media controls, live hardware telemetry, multi-window Dock management, quick system controls, and crash-safe Windows 11 Taskbar customization.

### Tiếng Việt
**Liquid Desktop Studio** mang trải nghiệm **Apple Liquid Glass** lên màn hình nền Windows 11 một cách mượt mà, an toàn và nhẹ nhàng. Ứng dụng kết hợp giao diện **Electron + React 19 + TypeScript** cùng cầu nối gốc **C# (`LiquidBridge.exe`)** (tự động biên dịch cục bộ ngay lần chạy đầu tiên bằng trình biên dịch `.NET Framework csc.exe` có sẵn trên Windows — hoàn toàn không đính kèm file thực thi `.exe` không chữ ký trong mã nguồn). Mọi thành phần đều tự động thích ứng độ tương phản theo hình nền thực tế và tự động đóng băng về **0 FPS** khi bạn mở ứng dụng toàn màn hình hoặc che khuất Desktop.

---

## Gallery / Hình ảnh trực quan

### Multi-Window Switcher & Frosted Window Badges
Hover or click any multi-window app on the Dock to inspect open windows, focus or close individual tabs/windows, or middle-click to spawn a new instance.

![Multi-Window Switcher Dock](docs/screenshots/multiwindow-dock.png)

### System Status Quick Popover
Instant access to live Wi-Fi SSID & signal quality, connected Bluetooth audio devices, CoreAudio volume & scroll-wheel control, WMI display brightness, `Win+A` / `Win+N` shortcuts, and an 8-second native Windows Taskbar peek.

![System Status Quick Popover](docs/screenshots/system-tray-popover.png)

### Crystal Monochrome Icon Mode
Switch seamlessly between vibrant **Squircle Color** brand emblems and sculpted **Crystal Mono** frosted glass glyphs.

![Crystal Monochrome Icons](docs/screenshots/crystal-icons.png)

---

## Key Features / Tính năng nổi bật

- **Apple Liquid Glass Optics**:
  - Real SVG optical refraction (`feTurbulence` + `feDisplacementMap`), multi-stop specular inner rim highlights, and adjustable blur (`8–36px`), refraction (`0–24`), and glass opacity (`15–75%`).
  - Per-widget real-time wallpaper luminance sampling (`liquid-asset://wallpaper`) automatically adapts Light/Dark glass tint and text contrast for every individual widget position.
- **Living Atmosphere Canvas**:
  - Soft ambient aurora ribbons tinted by your active wallpaper's dominant palette, live weather particles synchronized with Open-Meteo weather codes, and subtle interactive cursor ripples.
- **Horizon Audio Visualizer**:
  - Real-time 16-band logarithmic Radix-2 FFT powered by native WASAPI loopback capture (`AudioVisualizer.cs`), rendered across the desktop horizon in **Ribbon**, **Bars**, or **Halo** styles. Automatically sleeps at `0%` CPU when audio pauses or goes silent.
- **Centerpiece Hero Clock & Countdowns**:
  - Floating borderless editorial clock (`Liquid`, `Editorial`, and `Mono` typefaces) with optional seconds, time-of-day greetings, day-progress bar, and customizable color-coded countdown pills.
- **Dynamic Island & Control Center**:
  - Top-edge smart obstruction sensing (`WindowPinner.cs`) automatically tucks the Island away when a window enters the top zone and peeks smoothly on top-edge cursor dwell (`180ms`).
  - Displays live Windows SMTC / Spotify media artwork & waveform, Pomodoro focus ring, and expands into the full **Control Center** for scenes, layouts, glass optics, Dock, Taskbar, and Eco settings.
- **Hybrid Liquid Glass Dock**:
  - Smooth Gaussian spring magnification, **Two-Pass window matching** (exact normalized executable path first so sibling installs stay distinct, followed by stem/brand matching), **Grouped** & **Ungrouped** window modes, and automatic density scaling for `20+` running apps.
  - **Multi-Window Switcher Popover** with live window count badges, active/minimized indicators, per-window `×` close, `+ New Window`, and middle-click launch.
  - Dual icon rendering modes: **Squircle Color** (curated vector emblems + 48×48 Win32 `SHIL_EXTRALARGE` HD icon extraction) and **Crystal Mono** (monochrome frosted glass).
- **System Status Quick Popover**:
  - Native `wlanapi.dll` Wi-Fi SSID & signal percentage, `BluetoothApis.dll` active device detection, CoreAudio endpoint volume slider + wheel-over-pill volume (`±5%`), WMI monitor brightness slider, `Win+A` / `Win+N` triggers, and 8-second native Taskbar peek.
- **Windows 11 Taskbar Makeover with Crash-Safe Watchdog**:
  - Optional hybrid Taskbar auto-hide suppression across primary & secondary monitors (`Shell_TrayWnd` + `Shell_SecondaryTrayWnd`), `Clear` / `Acrylic` / `Blur` composition styles, center alignment, and 1-click **Restore Original Taskbar**.
  - Protected by a kernel `SYNCHRONIZE` parent-PID watchdog (with process creation-time verification), `SetConsoleCtrlHandler`, `ProcessExit`, and `UnhandledException` hooks — guaranteeing your Windows 11 Taskbar is restored immediately even if Electron is force-killed.
- **Smart Eco Resource Guard**:
  - Three performance profiles (**Epic**, **Balanced**, **UltraLight**) plus automatic **0 FPS freeze** when the desktop is occluded (`>=72%` coverage or maximized window) or when a fullscreen app/game is active.
  - Battery-aware automatic Eco step-down below your configured battery threshold and adaptive native telemetry polling (`1s` -> `2s` -> `4s` -> `10s` / paused).
- **Workspace Scenes & Multi-DPI Precision**:
  - Instant **Showcase**, **Focus**, **Dev**, and **Zen** scene presets; symmetric, non-overlapping layouts calibrated across `1280×800` laptops (`150%` DPI) and `1920×1080+` external monitors (`100%` DPI) with `WM_DPICHANGED` bounds reinforcement.

---

## Architecture / Kiến trúc hệ thống

```mermaid
flowchart LR
  subgraph UI["Renderer Views (React 19 + Tailwind v4 + Framer Motion)"]
    Desktop["#/desktop\nAtmosphere • Horizon Audio\nHero Clock & 4 Glass Widgets"]
    Island["#/island\nDynamic Island & Control Center"]
    Dock["#/dock\nHybrid Liquid Glass Dock\nWindow Switcher & System Popover"]
    Preview["#/preview\nSynthetic Browser Showcase"]
  end

  subgraph Main["Electron Main Process (TypeScript)"]
    WM["Window & Edge Watchers\nContext-Isolated Preload IPC"]
    Eco["EcoManager\nOcclusion • Fullscreen • Battery"]
    WP["WallpaperManager\nliquid-asset:// Memory Cache"]
    Weather["WeatherService\nOpen-Meteo HTTPS (15m TTL)"]
    Store["ConfigStore\nAtomic JSON Persistence"]
  end

  subgraph Native["Native Helper: LiquidBridge.exe (C# / .NET Framework 4.x)"]
    Pinner["WindowPinner\nProgman Pin & WinEvent Hooks"]
    Audio["AudioVisualizer\nWASAPI Loopback 16-Band FFT"]
    SMTC["SmtcMonitor\nWinRT Media Sessions"]
    Tracker["DockAppTracker\nEnumWindows & 48px Shell Icons"]
    SysCtrl["SystemControls\nWlanApi • Bluetooth • CoreAudio • WMI"]
    Taskbar["TaskbarManager\nAccent Policy & Parent-PID Watchdog"]
    Telem["TelemetryCollector\nPDH CPU/GPU/Net & Memory/Power"]
  end

  UI <-->|"Typed contextBridge IPC"| Main
  Main <-->|"JSON-over-stdio\n(--parent-pid watchdog)"| Native
```

| Directory | Responsibility |
| :--- | :--- |
| `electron/` | Electron main process, `contextBridge` preload, `BridgeClient` stdio supervisor, `EcoManager`, atomic `ConfigStore`, memory-cached `WallpaperManager`, `WeatherService`, and programmatic PNG `TrayManager`. |
| `native/` | Zero-NuGet C# native bridge (`Program.cs`, `WindowPinner.cs`, `AudioVisualizer.cs`, `SmtcMonitor.cs`, `DockAppTracker.cs`, `SystemControls.cs`, `TaskbarManager.cs`, `TelemetryCollector.cs`) + `build-bridge.ps1`. |
| `src/` | React 19 views (`DesktopView`, `IslandView`, `DockView`), Liquid Glass SVG filter surfaces, Living Atmosphere & Horizon Audio canvases, widgets, Dock popovers, and layout/contrast/eco utilities. |
| `scripts/` | `start-studio.ps1` (idempotent single-instance launcher with automatic first-run build) and `launch-hidden.vbs` (console-free background launcher). |
| `tests/` | Vitest + React Testing Library suite covering layout symmetry, contrast math, Pomodoro state machine, Eco rules, Dock Two-Pass matching, Multi-Window Switcher, and System Status popover interactions. |

---

## Quick Start / Hướng dẫn cài đặt nhanh

### Prerequisites / Yêu cầu hệ thống
- **Windows 11 (x64)** (Windows 10 22H2 x64 also supported for core widgets/Dock)
- **Node.js 20+** and **npm**
- Built-in Windows `.NET Framework 4.x` (`csc.exe` is pre-installed on Windows 10/11 — no Visual Studio or .NET SDK install required)

### Clone & Run / Chạy ngay sau khi tải về

```powershell
git clone <repository-url> make-desktop-better
cd make-desktop-better
npm install
npm start
```

> **Zero-Setup First Launch**: If `native/bin/LiquidBridge.exe`, `dist-electron/main.js`, or `dist/index.html` has not been built yet (such as right after `git clone`), `scripts/start-studio.ps1` automatically runs `npm run build` before launching Liquid Desktop Studio.

### Useful Commands / Các lệnh thường dùng

| Command | Description |
| :--- | :--- |
| `npm start` | Auto-builds if needed, cleanly stops any prior studio instance, and starts Liquid Desktop Studio in the foreground. |
| `npm run launch` | Starts (or restarts) Liquid Desktop Studio silently in the background (`-Background`). |
| `npm stop` | Cleanly stops running studio processes and restores the original Windows 11 Taskbar state. |
| `npm run build` | Compiles `native/bin/LiquidBridge.exe`, `dist-electron/`, and `dist/` production bundles. |
| `npm run dev` | Starts Vite HMR (`http://localhost:5173` — also browse `http://localhost:5173/#/preview` for synthetic demo mode) alongside Electron. |
| `npm run typecheck` | Runs strict TypeScript checks across both renderer (`tsconfig.json`) and Electron main (`tsconfig.electron.json`). |
| `npm test` | Runs the full Vitest + React Testing Library unit and component suite. |

---

## Global Shortcuts & Interactions / Phím tắt & Thao tác nhanh

| Shortcut / Gesture | Action |
| :--- | :--- |
| `Ctrl + Alt + D` | **Toggle Desktop Studio** — Instantly hide or show the entire Desktop Studio, Dynamic Island, and Dock (automatically restoring Taskbar while hidden). |
| `Ctrl + Alt + E` | **Toggle UltraLight Eco Mode** — Switch immediately between `0 FPS` maximum battery saver and your active `Balanced` / `Epic` glass profile. |
| **Top-Edge Dwell (`180ms`)** | Peeks Dynamic Island when Smart Auto-Hide has tucked it away behind a maximized window. |
| **Bottom-Edge Dwell (`120ms`)** | Peeks Liquid Glass Dock when Smart Auto-Hide is active. |
| **Middle-Click Dock App** | Launches a brand-new window instance (`--new-window` / `-n` where supported). |
| **Scroll Wheel on Status Pill** | Adjusts master system volume in `±5%` steps directly from the Dock. |
| **System Tray Liquid Orb** | Click to open Control Center, or right-click for quick Scene, Performance, Monitor, Layout Reset, and **Restore Windows Taskbar** actions. |

---

## Privacy & Security / Bảo mật & Quyền riêng tư

- **No Unsigned Binaries in Git**: Precompiled `.exe` / `.dll` artifacts (`native/bin/LiquidBridge.exe`) are excluded from version control and compiled transparently on your own machine from readable C# source files in [`native/`](./native).
- **Hardened Electron Windows**: Every `BrowserWindow` (`desktopWindow`, `islandWindow`, `dockWindow`) enforces `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`, `setWindowOpenHandler(() => ({ action: 'deny' }))`, and strict `will-navigate` origin locking.
- **Scoped Custom Protocol**: The `liquid-asset://` protocol in [`electron/wallpaper.ts`](./electron/wallpaper.ts) serves **only** the in-memory cached desktop wallpaper buffer (`liquid-asset://wallpaper`) with `X-Content-Type-Options: nosniff` — never arbitrary filesystem paths.
- **Strict External URI Allowlist**: `app:open-external` parses URLs via `new URL()` and permits only valid `https://`, `http://`, and argument-safe `spotify:` URIs (blocking `file://`, `cmd:`, UNC paths, and shell protocol injection).
- **Zero Telemetry & Zero API Keys**: All configuration and Pomodoro/todo data stay strictly local in `%APPDATA%\liquid-desktop-studio\`. The only external network request is an anonymous HTTPS forecast/geocoding query to [Open-Meteo](https://open-meteo.com/) (`https://api.open-meteo.com`) for your chosen city.

---

## License / Giấy phép

Released under the [MIT License](./LICENSE).

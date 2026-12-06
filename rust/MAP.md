# Whole-App Architecture & Migration Map — Liquid Desktop Studio

Tracks crate ownership, completed migration units, ADR references, and verification gates for **Liquid Desktop Studio**'s unified **Tauri v2 + Pure Rust** backend (with legacy Electron/C# retired per `ADR-007`).

- **Decisions**: [DECISIONS.md](DECISIONS.md) (`ADR-001` .. `ADR-007`)
- **Glossary & Wire Contract**: [GLOSSARY.md](GLOSSARY.md)

---

## Settled ADRs Index

- **ADR-001**: Tauri v2 + Pure Rust Backend Architecture (`window.liquidAPI` shim + `InteractiveRect` hit-testing + `liquid-asset` protocol)
- **ADR-002**: Side-by-Side Verification & Cutover Strategy *(superseded by ADR-007 on 2026-12-06)*
- **ADR-003**: Crash-Safe Taskbar Restoration via Self-Spawned `--taskbar-watchdog`
- **ADR-004**: Event-Driven & Multi-Threaded Real-Time Subsystems (60 Hz WASAPI, `< 5ms` `SetWinEventHook`, NT telemetry, optical worker)
- **ADR-005**: `stable-x86_64-pc-windows-gnu` Toolchain with MSYS2 UCRT64
- **ADR-006**: 100% Schema & Storage Compatibility in `%APPDATA%\liquid-desktop-studio`
- **ADR-007**: Retirement of Legacy Electron/C# Stack & Full Cutover to Pure Rust/Tauri

---

## Workspace Units & Status

| Unit ID | Wave | Retired Legacy Source | Active Rust Crate / Files | State | Acceptance Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `models` | 1A | `electron/store.ts` | `rust/crates/liquid-core/src/models.rs` | `done` | 1:1 `camelCase` serde roundtrip with `src/lib/types.ts`, exact enum strings, zero `unsafe`. |
| `store` | 1A | `electron/store.ts` | `rust/crates/liquid-core/src/store.rs` | `done` | All presets, multi-DPI layout math, sanitizers, atomic `.tmp` persistence, StudyManager read-only migration tested. |
| `eco` | 1A | `electron/eco-manager.ts` | `rust/crates/liquid-core/src/eco.rs` | `done` | `resolve_eco_state`, battery saver/low thresholds, occlusion/fullscreen freeze, telemetry cadence & audio gating parity. |
| `weather` | 1A | `electron/weather.ts` | `rust/crates/liquid-core/src/weather.rs` | `done` | Async `reqwest` (`rustls-tls`, 8s timeout), 15-min TTL cache, stale fallback on error, hourly slice & city search parity. |
| `wallpaper_optics` | 1A | `electron/wallpaper.ts` | `rust/crates/liquid-core/src/wallpaper.rs` | `done` | Win32 Registry (`winreg`), MIME sniffing, SHA-1 revision + `notify` watcher, 4-entry LRU `0.5x` saturated Gaussian JPEG, 12-bucket HSL color. |
| `ui_bridge` | 1B | `electron/preload.ts` | `src/lib/tauri-api.ts`, `src/lib/types.ts`, `tests/tauri-api.test.ts` | `done` | 28 commands + 15 events, `npm run typecheck`, `npm test`, `npm run build:renderer`. |
| `telemetry` | 2A | `native/TelemetryCollector.cs` | `rust/crates/liquid-media-telem/src/telemetry.rs` | `done` | `< 5ms` cold start, `GetSystemTimes`, single-buffer `NtQuerySystemInformation`, `GetIfTable2`, PDH GPU handles. |
| `audio_fft` | 2A | `native/AudioVisualizer.cs` | `rust/crates/liquid-media-telem/src/audio.rs` | `done` | Event-driven WASAPI loopback at 60 Hz, 256-pt Radix-2 FFT, 16 log bands, 0% CPU on silence, `IAudioEndpointVolume`. |
| `smtc` | 2A | `native/SmtcMonitor.cs` | `rust/crates/liquid-media-telem/src/smtc.rs` | `done` | WinRT `GlobalSystemMediaTransportControlsSessionManager`, Spotify priority, cover art + `dominantColorHex`, media actions. |
| `window_pinner` | 2B | `native/WindowPinner.cs` | `rust/crates/liquid-desktop-win32/src/window_pinner.rs` | `done` | `Progman` desktop parenting, DWM border/corner strip, `SetWinEventHook` Z-order scan (`Win+D` safe), `>=72%` occlusion & fullscreen. |
| `dock_tracker` | 2B | `native/DockAppTracker.cs` | `rust/crates/liquid-desktop-win32/src/{dock_tracker,window_previews,tray_monitor}.rs` | `done` | `SetWinEventHook` debounce, `.lnk` COM parser, UWP frame mapping, `SHIL_EXTRALARGE` PNG LRU (512), window previews, tray overflow monitor. |
| `system_controls` | 2B | `native/SystemControls.cs` | `rust/crates/liquid-desktop-win32/src/system_controls.rs` | `done` | `wlanapi`, Bluetooth, CoreAudio friendly name, `IOCTL_VIDEO_QUERY/SET_DISPLAY_BRIGHTNESS` (WMI fallback), quick shortcuts. |
| `taskbar` | 2B | `native/TaskbarManager.cs`, `native/Program.cs` | `rust/crates/liquid-desktop-win32/src/{taskbar,watchdog}.rs` | `done` | Hybrid Auto-Hide on primary + secondary trays, composition accent, `PeekTaskbar(8000ms)`, `--taskbar-watchdog` crash guard. |
| `tauri_shell` | 3 | `electron/main.ts`, `electron/tray.ts`, `electron/runtime-lock.ts` | `src-tauri/src/{main,state,commands,displays,hit_test,tray,runtime_lock,bench}.rs` | `done` | Single-instance named-pipe lock, `liquid-asset` protocol, Win32 `InteractiveRect` hit-test + edge dwell peek, Liquid Orb tray, 28 commands, 15 events, `--bench-once`. |
| `cutover_cleanup` | 6 | `electron/**`, `native/**`, `tsconfig.electron.json`, `src/lib/types.electron.d.ts`, `tests/electron-runtime.test.ts`, `scripts/{start-rust-studio,bench-compare}.ps1` | `package.json`, `scripts/{start-studio,bench}.ps1`, `.github/workflows/ci.yml`, `README.md`, `rust/*.md` | `done (2026-12-06)` | Legacy Electron/C# stack deleted, slim `package-lock.json`, unified session-wide lock launcher, standalone Rust benchmark, Pure Rust CI & docs (`ADR-007`). |

---

## Kept Outside Rust (`keep-in-js`)

- **React 19 Optical Components (`src/components/**`, `src/views/**`)**: SVG `<feDisplacementMap>` liquid glass filters, CSS `backdrop-filter`, and Canvas 2D weather/aurora particle shaders remain in React/CSS/Canvas because they are bound by WebView2's GPU compositor (`Skia`/`DirectComposition`) rather than JS CPU execution (`ADR-001`).
- **Lightweight Pure UI Utilities (`src/lib/pomodoro.ts`, `src/lib/contrast.ts`, `src/lib/formatters.ts`)**: Sub-0.01ms UI event helpers stay in TypeScript to avoid unnecessary IPC round-trips, while authoritative state/layout/scene logic lives in `liquid_core`.

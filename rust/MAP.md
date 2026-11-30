# Whole-App Migration Map — Liquid Desktop Studio

Tracks unit ownership, migration progress, ADR references, and verification gates for porting **Liquid Desktop Studio** to a single native **Tauri v2 + Pure Rust** binary while preserving the React 19 Liquid Glass UI and side-by-side Electron/C# reference stack.

- **Decisions**: [DECISIONS.md](DECISIONS.md) (`ADR-001` .. `ADR-006`)
- **Glossary & Wire Contract**: [GLOSSARY.md](GLOSSARY.md)

---

## Settled ADRs Index

- **ADR-001**: Tauri v2 + Pure Rust Backend Architecture (`window.liquidAPI` shim + `InteractiveRect` hit-testing + `liquid-asset` protocol)
- **ADR-002**: Side-by-Side Verification & Cutover Strategy (`electron/` & `native/` untouched alongside `*:rust` scripts)
- **ADR-003**: Crash-Safe Taskbar Restoration via Self-Spawned `--taskbar-watchdog`
- **ADR-004**: Event-Driven & Multi-Threaded Real-Time Subsystems (60 Hz WASAPI, `< 5ms` `SetWinEventHook`, NT telemetry, optical worker)
- **ADR-005**: `stable-x86_64-pc-windows-gnu` Toolchain with MSYS2 UCRT64
- **ADR-006**: 100% Schema & Storage Compatibility in `%APPDATA%\liquid-desktop-studio`

---

## Migration Units & Wave Status

| Unit ID | Wave | Source Files | Target Rust Crate / Files | State | Acceptance Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `models` | 1A | `src/lib/types.ts`, `electron/store.ts` | `rust/crates/liquid-core/src/models.rs` | `done (core-foundation 2026-11-28)` | 1:1 `camelCase` serde roundtrip, exact enum strings, zero `unsafe`. |
| `store` | 1A | `electron/store.ts`, `src/lib/layout-utils.ts`, `src/lib/scenes.ts` | `rust/crates/liquid-core/src/store.rs` | `done (core-foundation 2026-11-28)` | All presets, multi-DPI layout math, sanitizers, atomic `.tmp` persistence, StudyManager read-only migration tested. |
| `eco` | 1A | `electron/eco-manager.ts` | `rust/crates/liquid-core/src/eco.rs` | `done (core-foundation 2026-11-28)` | `resolve_eco_state`, battery saver/low thresholds, occlusion/fullscreen freeze, telemetry cadence & audio gating parity. |
| `weather` | 1A | `electron/weather.ts` | `rust/crates/liquid-core/src/weather.rs` | `done (core-foundation 2026-11-28)` | Async `reqwest` (`rustls-tls`, 8s timeout), 15-min TTL cache, stale fallback on error, hourly slice & city search parity. |
| `wallpaper_optics` | 1A | `electron/wallpaper.ts`, `src/lib/wallpaper-cache.ts`, `src/lib/color-extract.ts` | `rust/crates/liquid-core/src/wallpaper.rs` | `done (core-foundation 2026-11-28)` | Win32 Registry (`winreg`), MIME sniffing, SHA-1 revision + `notify` watcher, 4-entry LRU `0.5x` saturated Gaussian JPEG, 12-bucket HSL color. |
| `ui_bridge` | 1B | `electron/preload.ts`, `src/views/*.tsx`, `src/lib/wallpaper-cache.ts` | `src/lib/tauri-api.ts`, `src/lib/types.ts`, `tests/tauri-api.test.ts` | `done (frontend-bridge 2026-11-28)` | Byte-identical `types.ts` & `types.electron.d.ts`, `npm run typecheck`, `npm test`, `npm run build:renderer`. |
| `telemetry` | 2A | `native/TelemetryCollector.cs` | `rust/crates/liquid-media-telem/src/telemetry.rs` | `done (win32-media 2026-11-28)` | `< 5ms` cold start, `GetSystemTimes`, single-buffer `NtQuerySystemInformation`, `GetIfTable2`, PDH GPU handles. |
| `audio_fft` | 2A | `native/AudioVisualizer.cs` | `rust/crates/liquid-media-telem/src/audio.rs` | `done (win32-media 2026-11-28)` | Event-driven WASAPI loopback at 60 Hz, 256-pt Radix-2 FFT, 16 log bands, 0% CPU on silence, `IAudioEndpointVolume`. |
| `smtc` | 2A | `native/SmtcMonitor.cs` | `rust/crates/liquid-media-telem/src/smtc.rs` | `done (win32-media 2026-11-28)` | WinRT `GlobalSystemMediaTransportControlsSessionManager`, Spotify priority, cover art + `dominantColorHex`, media actions. |
| `window_pinner` | 2B | `native/WindowPinner.cs` | `rust/crates/liquid-desktop-win32/src/window_pinner.rs` | `done (win32-shell 2026-11-28)` | `Progman` desktop parenting, DWM border/corner strip, `SetWinEventHook` Z-order scan (`Win+D` safe), `>=72%` occlusion & fullscreen. |
| `dock_tracker` | 2B | `native/DockAppTracker.cs` | `rust/crates/liquid-desktop-win32/src/dock_tracker.rs` | `done (win32-shell 2026-11-28)` | `SetWinEventHook` (`30ms` debounce), `.lnk` COM parser, UWP frame mapping, `SHIL_EXTRALARGE` PNG LRU (512), Dock actions. |
| `system_controls` | 2B | `native/SystemControls.cs` | `rust/crates/liquid-desktop-win32/src/system_controls.rs` | `done (win32-shell 2026-11-28)` | `wlanapi`, Bluetooth, CoreAudio friendly name, `IOCTL_VIDEO_QUERY/SET_DISPLAY_BRIGHTNESS` (WMI fallback), quick shortcuts. |
| `taskbar` | 2B | `native/TaskbarManager.cs`, `native/Program.cs` | `rust/crates/liquid-desktop-win32/src/{taskbar,watchdog}.rs` | `done (win32-shell 2026-11-28)` | Hybrid Auto-Hide on primary + secondary trays, composition accent, `PeekTaskbar(8000ms)`, `--taskbar-watchdog` crash guard. |
| `tauri_shell` | 3 | `electron/main.ts`, `electron/tray.ts` | `src-tauri/src/{main,state,commands,displays,hit_test,tray,bench}.rs` | `done (tauri-integrator 2026-11-28)` | Single-instance Tauri v2, `liquid-asset` protocol, Win32 `InteractiveRect` hit-test + edge dwell peek, Liquid Orb tray, 28 commands, 15 events, `--bench-once`. |
| `scripts_bench` | 3/5 | `scripts/*.ps1` | `scripts/start-rust-studio.ps1`, `scripts/bench-compare.ps1` | `done (tauri-integrator 2026-11-28)` | Clean start/stop/dev/background launch + 5-run head-to-head cold-start, footprint, FFT & blur benchmark report vs Electron/C#. |

---

## Kept Outside Rust (`keep-in-js` / Out of Scope)

- **React 19 Optical Components (`src/components/**`, `src/views/**`)**: SVG `<feDisplacementMap>` liquid glass filters, CSS `backdrop-filter`, and Canvas 2D weather/aurora particle shaders remain in React/CSS/Canvas because they are bound by Chromium/WebView2's GPU compositor (`Skia`/`DirectComposition`) rather than JS CPU execution (`ADR-001`).
- **Lightweight Pure UI Utilities (`src/lib/pomodoro.ts`, `src/lib/contrast.ts`, `src/lib/formatters.ts`)**: Sub-0.01ms UI event helpers stay in TypeScript to avoid unnecessary IPC round-trips, while authoritative state/layout/scene logic is mirrored in `liquid_core`.
- **Legacy Reference Stack (`electron/**`, `native/**`)**: Retained untouched for side-by-side parity testing and benchmarking (`ADR-002`).

# Architecture Decision Records — Liquid Desktop Studio Rust Port

This document records settled architectural decisions for migrating **Liquid Desktop Studio** (`make-desktop-better`) from the legacy 3-tier Electron + Node.js + C# (`LiquidBridge.exe`) architecture to the unified **Tauri v2 + Pure Rust** native backend, following `rust-anything` whole-app governance.

---

## ADR-001: Tauri v2 + Pure Rust Backend Architecture
Status: accepted (2026-11-28)
Context: The original application ran three separate runtimes simultaneously — Chromium/Renderer (React 19), Electron / Node.js Main Process (`electron/*.ts`), and `.NET Framework 4.x` (`native/LiquidBridge.exe`) communicating over `stdin`/`stdout` NDJSON serialized with legacy `JavaScriptSerializer`. Meanwhile, GPU-bound optical effects (`<feDisplacementMap>` SVG glass refraction, CSS `backdrop-filter`, and Canvas 2D atmosphere particles) execute inside the browser GPU compositor where rewriting React into WASM provides no GPU throughput gain.
Decision: Consolidate `electron/` and `native/` into a single native Rust binary powered by Tauri v2 (`src-tauri/`) backed by modular workspace crates (`rust/crates/liquid-core`, `rust/crates/liquid-media-telem`, and `rust/crates/liquid-desktop-win32`). Keep the React 19 optical UI in `src/` unchanged (`keep-in-js`), bridging Tauri IPC via a drop-in `window.liquidAPI` adapter (`src/lib/tauri-api.ts`). On Windows WebView2, pair `WS_EX_TRANSPARENT` click-through toggling with viewport `InteractiveRect[]` hit-testing in Rust (`GetCursorPos`), and serve in-memory wallpaper textures via `http://liquid-asset.localhost/` with CORS headers.
Consequences: Eliminates Node.js, bundled Chromium, `.NET CLR`, and `stdio` JSON pipe overhead (`~80–140 MB` lower idle RAM, `2–3x` faster startup, `~5–10 MB` release binary), while preserving 100% visual parity and all existing React/Vitest component suites.

---

## ADR-002: Side-by-Side Verification & Cutover Strategy
Status: superseded by ADR-007 (2026-12-06; originally accepted 2026-11-28)
Context: Rewriting window pinning, taskbar auto-hide, audio loopback, and multi-DPI layout orchestration required objective behavioral and performance comparison against the working reference implementation without breaking the user's workflow.
Decision: During Waves 1–5, keep `electron/`, `native/`, and the original npm scripts intact as the ground-truth baseline alongside parallel `*:rust` lifecycle and comparison scripts (`scripts/start-rust-studio.ps1`, `scripts/bench-compare.ps1`).
Consequences: Enabled apples-to-apples functional parity validation and head-to-head benchmarking (`LiquidBridge.exe --once` vs `liquid-desktop-studio.exe --bench-once`) on identical hardware prior to retiring the legacy stack in ADR-007.

---

## ADR-003: Crash-Safe Taskbar Restoration via Self-Spawned `--taskbar-watchdog`
Status: accepted (2026-11-28)
Context: When Hybrid Taskbar Auto-Hide is enabled, `Shell_TrayWnd` and `Shell_SecondaryTrayWnd` are hidden (`ABM_SETSTATE` + `SW_HIDE`) and Explorer registry keys (`TaskbarAl`, `SearchboxTaskbarMode`) may be customized. If the main process is forcibly killed via Task Manager (`TerminateProcess`), in-process `Drop` handlers cannot run, leaving the user without a Windows 11 Taskbar.
Decision: Whenever Taskbar modification is active, the Rust binary spawns itself in lightweight watchdog mode (`--taskbar-watchdog <parent_pid> ...`) without initializing Tauri or WebView2. The watchdog opens the parent with `OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)`, verifies `GetProcessTimes` creation timestamp against PID reuse, sleeps at `0% CPU` (`~1.5 MB RAM`) on `WaitForSingleObject(INFINITE)`, and immediately restores `Shell_TrayWnd`, all `Shell_SecondaryTrayWnd` instances, and modified Registry values if the parent exits unexpectedly.
Consequences: Guarantees instant Windows Taskbar recovery even on hard crash or `End Task`, with near-zero memory and zero background CPU polling.

---

## ADR-004: Event-Driven & Multi-Threaded Real-Time Subsystems
Status: accepted (2026-11-28)
Context: Several bottlenecks in the Electron + C# implementation stemmed from polling and main-thread work: `DockAppTracker.cs` polled `EnumWindows` every `800ms`, `AudioVisualizer.cs` slept `66ms` (`~15 Hz`), `TelemetryCollector.cs` allocated `.NET PerformanceCounter` categories (`~1,000ms` cold prime + GC churn), `wallpaper.ts` spawned `reg.exe` child processes (`~30–80ms`), and `wallpaper-cache.ts` / `color-extract.ts` decoded 4K wallpapers and album art on the UI `<canvas>` thread.
Decision: Upgrade each subsystem natively in Rust:
1. **WASAPI Loopback (`60 Hz`)**: Event-driven `IAudioClient` (`AUDCLNT_STREAMFLAGS_EVENTCALLBACK`) + zero-allocation 256-point Radix-2 FFT with automatic 0% CPU silence gating.
2. **Dock & Obstruction Tracking (`< 5ms`)**: Real-time `SetWinEventHook` (`25–30ms` debounce) + `SHIL_EXTRALARGE` DIB -> `png` LRU icon cache (512 entries), plus native window previews (`window_previews.rs`) and system tray overflow enumeration (`tray_monitor.rs`).
3. **Direct NT/Win32 Telemetry (`< 5ms` cold start)**: `GetSystemTimes`, single-buffer `NtQuerySystemInformation(SystemProcessInformation)`, `GetIfTable2`, `GlobalMemoryStatusEx`, `GetSystemPowerStatus`, and persistent PDH GPU handles.
4. **Optical Worker (`liquid-asset`)**: Direct Win32 Registry reads (`HKCU\Control Panel\Desktop`, zero `reg.exe`), worker-thread `0.5x` (`<= 960x540`) `1.42x` saturation + `1.03x` contrast + Gaussian pre-blur JPEG cache (4-entry LRU), and 24x24 12-bucket HSL dominant color extraction (`dominantColorHex`).
Consequences: Eliminates UI jank during track/wallpaper transitions, cuts Dock latency from `800ms` to `< 5ms`, quadruples audio spectrum frame rate to `60 Hz`, and slashes background CPU/GC overhead.

---

## ADR-005: `stable-x86_64-pc-windows-gnu` Toolchain with MSYS2 UCRT64
Status: accepted (2026-11-28)
Context: The host Windows 11 machine already provides a complete MSYS2 UCRT64 toolchain in `C:\msys64\ucrt64\bin` (`gcc.exe`, `g++.exe`, `windres.exe`, `dlltool.exe`, `ar.exe`, `ld.exe`), whereas Visual Studio C++ Build Tools are not installed (`~3–4 GB` download).
Decision: Use `rustup` with default toolchain `stable-x86_64-pc-windows-gnu` (`rustfmt` + `clippy`) linked against MSYS2 UCRT64 (`C:\msys64\ucrt64\bin`), and use `rustls-tls` (`reqwest`) so HTTPS requires no system OpenSSL build.
Consequences: Fast, self-contained compilation (`~300 MB` toolchain footprint) producing standalone native Windows x86_64 executables compatible with `windows` / `winreg` / `tauri` v2 crates (while CI on `windows-latest` compiles cleanly with standard `dtolnay/rust-toolchain@stable`).

---

## ADR-006: 100% Schema & Storage Compatibility in `%APPDATA%\liquid-desktop-studio`
Status: accepted (2026-11-28)
Context: Users upgrading from the Electron baseline to the Pure Rust Tauri build must retain all widget layouts across monitors, todos, Pomodoro progress, weather city, pinned Dock apps, and glass optical settings without data loss or corruption.
Decision: Read and write the exact JSON schema in `%APPDATA%\liquid-desktop-studio\config.json` and `%APPDATA%\liquid-desktop-studio\pomodoro.json` (`#[serde(rename_all = "camelCase")]`), persisting via atomic temporary files (`.<pid>.<timestamp>.tmp` + `fs::rename` with safe fallback) and preserving strictly read-only one-time migration from `%APPDATA%\liquid-study-manager`. All additive wire fields (`dominantColorHex`, `blurredUrlBase`) are optional (`skip_serializing_if = "Option::is_none"`).
Consequences: Seamless zero-data-loss upgrade path for existing `%APPDATA%\liquid-desktop-studio` user profiles.

---

## ADR-007: Retirement of Legacy Electron/C# Stack & Full Cutover to Pure Rust/Tauri
Status: accepted (2026-12-06)
Context: The Tauri v2 + Pure Rust backend (`liquid-core`, `liquid-media-telem`, `liquid-desktop-win32`, `src-tauri`) has reached 100% feature parity plus supersets (60 Hz WASAPI, native window previews, rebuilt tray overflow monitor, optical worker blur, O(1) album color extraction) over the legacy Electron + C# `LiquidBridge.exe` stack. Maintaining dual TypeScript/C# implementations, mirrored `types.electron.d.ts`, `electron` npm dependencies (~200+ MB), and dual launcher scripts now creates maintenance drag and lock-pipe hazards.
Decision: Delete `electron/`, `native/`, `tsconfig.electron.json`, `src/lib/types.electron.d.ts`, `tests/electron-runtime.test.ts`, `scripts/start-rust-studio.ps1`, and `scripts/bench-compare.ps1`. Remove `electron`, `concurrently`, and `wait-on` from `package.json` / `package-lock.json`. Promote Tauri v2 + Rust to be the sole primary runtime across `package.json` (retaining `*:rust` aliases), unified `scripts/start-studio.ps1` (with session-wide runtime lock SHA-1 awareness and 3s named-pipe release polling), standalone `scripts/bench.ps1`, `.github/workflows/ci.yml`, `tests/`, and `README.md`.
Consequences: Dramatically slimmer dependency tree and CI pipeline, single source of truth for IPC models (`src/lib/types.ts` ↔ `liquid-core/src/models.rs`), and hardened session-wide single-instance lifecycle management across worktrees and builds.

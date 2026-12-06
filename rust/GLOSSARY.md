# Domain & Wire Glossary (`TypeScript` ↔ `Rust`)

Canonical mapping of types, enums, services, and wire conventions between the React 19 TypeScript UI layer (`src/`) and the Pure Rust + Tauri v2 backend (`rust/crates/*` & `src-tauri/`).

---

## 1. JSON & Serialization Rules

| Rule | Convention | Notes |
| :--- | :--- | :--- |
| Struct field casing | `#[serde(rename_all = "camelCase")]` | Exact 1:1 match with `src/lib/types.ts` and `%APPDATA%\liquid-desktop-studio\*.json`. |
| Nullable TS fields (`T \| null`) | `Option<T>` (serialized as `null` when `None`) | Used for `activeDisplayId`, `thumbnailBase64`, `activeTaskId`, `wifiSsid`, `bluetoothDeviceName`, `audioDeviceName`, etc. |
| Optional TS fields (`T?`) | `#[serde(default, skip_serializing_if = "Option::is_none")] Option<T>` | Used for `dominantColorHex`, `blurredUrlBase`, `subtitle`, `admin1`, `args`, `iconKey`, `iconDataUrl`, `groupWindows`, `attentionToken`. |
| Hyphenated / PascalCase enums | Explicit `#[serde(rename = "...")]` | `DockIconStyle`: `"squircle-color"` / `"crystal-mono"`; `MediaStatus`: `"Playing"` / `"Paused"` / `"Stopped"` / `"Closed"`; `PerformanceMode::UltraLight`: `"ultraLight"`. |
| Monitor Identifier | `DisplayInfo.id: i64` | Signed 64-bit integer matching Win32 `HMONITOR` hash IDs without overflow. |

---

## 2. Shared Data Models (`src/lib/types.ts` ↔ `liquid_core::models`)

| Domain Concept | TypeScript (`src/lib/types.ts`) | Rust (`rust/crates/liquid-core/src/models.rs`) |
| :--- | :--- | :--- |
| Root configuration | `AppConfig` | `AppConfig` |
| Initial bootstrap state | `InitialStatePayload` | `InitialStatePayload` |
| Theme / resolved theme | `ThemeMode`, `ResolvedTheme` | `ThemeMode`, `ResolvedTheme` |
| Dynamic Island mode & visibility | `IslandMode`, `IslandVisibilityState`, `IslandAutoHideState` | `IslandMode`, `IslandVisibilityState`, `IslandAutoHideState` |
| Desktop widget ID & coords | `WidgetId`, `WidgetPosition`, `Partial<WidgetPosition>` | `WidgetId`, `WidgetPosition`, `WidgetPositionPatch` |
| Layout & Scene presets | `LayoutPreset`, `SceneId`, `BuiltinSceneId`, `ScenePresetDefinition` | `LayoutPreset`, `SceneId`, `BuiltinSceneId`, `ScenePresetDefinition` |
| Hero Clock & countdowns | `HeroClockConfig`, `HeroClockFont`, `CountdownItem` | `HeroClockConfig`, `HeroClockFont`, `CountdownItem`, `CountdownAccent` |
| Living Atmosphere | `AtmosphereConfig` | `AtmosphereConfig` |
| Horizon Audio config | `HorizonAudioConfig` | `HorizonAudioConfig`, `HorizonAudioStyle` |
| Liquid Glass Dock config & state | `DockConfig`, `DockMode`, `DockIconStyle`, `DockAppsSnapshot`, `DockPinnedItem`, `DockRunningWindow` | `DockConfig`, `DockMode`, `DockIconStyle`, `DockAppsSnapshot`, `DockPinnedItem`, `DockRunningWindow` |
| Dock command & preview payloads | `dockAction(action, payload)`, `DockWindowPreview` | `DockAction`, `DockActionPayload`, `DockWindowPreview` |
| Native tray overflow icons | `TrayIconItem`, `TrayIconAction` | `TrayIconItem`, `TrayIconAction` |
| Taskbar customization | `TaskbarConfig`, `TaskbarStyle` | `TaskbarConfig`, `TaskbarStyle` |
| Eco power & occlusion policy | `EcoConfig`, `PerformanceMode`, `WorkspaceRuntimeState` | `EcoConfig`, `PerformanceMode`, `WorkspaceRuntimeState` |
| SMTC Media playback | `MediaState` (+ `dominantColorHex?`) | `MediaState`, `MediaStatus`, `MediaAction` |
| Hardware & OS telemetry | `TelemetryState`, `ProcessInfo` | `TelemetryState`, `ProcessInfo` |
| Real-time audio FFT | `AudioSpectrumState` | `AudioSpectrumState`, `AudioCaptureMode` |
| Open-Meteo weather & geocoding | `WeatherState`, `HourlyForecast`, `CityResult`, `CityTarget` | `WeatherState`, `HourlyForecast`, `CityResult`, `CityTarget` |
| Display geometry | `DisplayInfo` | `DisplayInfo`, `DisplayRect`, `DisplaysChangedPayload` |
| Desktop wallpaper metadata | `WallpaperInfo` (+ `blurredUrlBase?`) | `WallpaperInfo`, `WallpaperStyle` |
| Study Focus & Pomodoro | `TodoItem`, `PomodoroDurations`, `PomodoroState`, `PomodoroPhase` | `TodoItem`, `PomodoroDurations`, `PomodoroState`, `PomodoroPhase` |
| Control Center system status | `SystemStatusState`, `SystemControlAction` | `SystemStatusState`, `SystemControlAction` |
| Toast notifications | `ToastNotification` | `ToastNotification`, `ToastKind` |
| WebView2 hit-test regions | `InteractiveRect`, `WindowKind` | `InteractiveRect`, `WindowKind` |

---

## 3. Core Services & Subsystems

| Subsystem | Frontend Consumer / Utility | Rust Crate & Module |
| :--- | :--- | :--- |
| Config persistence, sanitizers, multi-DPI layout, StudyManager migration | `src/lib/layout-utils.ts`, `src/lib/scenes.ts` | `rust/crates/liquid-core/src/store.rs` (`ConfigStore`, `SCENE_PRESETS`, `get_default_layout`, `rescale_layout`) |
| Eco finite-state machine & telemetry cadence | `src/lib/eco.ts` | `rust/crates/liquid-core/src/eco.rs` (`EcoManager`, `EcoTelemetryPolicy`, `EcoRuntimeSnapshot`, `resolve_eco_state`) |
| Open-Meteo Forecast & Geocoding client | `src/components/widgets/ClockWeatherWidget.tsx` | `rust/crates/liquid-core/src/weather.rs` (`WeatherService`) |
| Wallpaper watcher, Win32 Registry style, optical pre-blur LRU & HSL color extraction | `src/lib/wallpaper-cache.ts`, `src/lib/color-extract.ts` | `rust/crates/liquid-core/src/wallpaper.rs` (`WallpaperManager`, `generate_preblurred_jpeg`, `extract_dominant_color_hex`) |
| Direct NT/Win32/PDH hardware telemetry | `src/components/widgets/TelemetryWidget.tsx` | `rust/crates/liquid-media-telem/src/telemetry.rs` (`TelemetryCollector`) |
| Event-driven 60 Hz WASAPI loopback FFT | `src/components/atmosphere/HorizonAudioVisualizer.tsx` | `rust/crates/liquid-media-telem/src/audio.rs` (`AudioVisualizer`, `compute_fft_bands_from_samples`) |
| WinRT SMTC media monitor & controller | `src/components/widgets/SpotifyWidget.tsx`, `src/components/island/DynamicIsland.tsx` | `rust/crates/liquid-media-telem/src/smtc.rs` (`SmtcMonitor`) |
| Desktop `Progman` pinner & `SetWinEventHook` obstruction | `src/views/DesktopView.tsx`, `src/views/IslandView.tsx` | `rust/crates/liquid-desktop-win32/src/window_pinner.rs` (`WindowPinner`) |
| Real-time Dock tracker & `SHIL_EXTRALARGE` PNG LRU cache | `src/components/dock/LiquidGlassDock.tsx` | `rust/crates/liquid-desktop-win32/src/dock_tracker.rs` (`DockAppTracker`) |
| Live Dock window thumbnails (DWM / PrintWindow) | `src/components/dock/WindowSwitcher.tsx` | `rust/crates/liquid-desktop-win32/src/window_previews.rs` |
| Rebuilt native Windows System Tray overflow monitor | `src/components/dock/TrayOverflowPopover.tsx` | `rust/crates/liquid-desktop-win32/src/tray_monitor.rs` (`TrayMonitor`) |
| Wi-Fi, Bluetooth, CoreAudio & IOCTL brightness controls | `src/components/dock/SystemTrayPopover.tsx` | `rust/crates/liquid-desktop-win32/src/system_controls.rs` (`SystemControls`) |
| Hybrid Taskbar auto-hide, accent & crash-safe `--taskbar-watchdog` | `src/components/controls/ControlCenter.tsx` | `rust/crates/liquid-desktop-win32/src/taskbar.rs`, `rust/crates/liquid-desktop-win32/src/watchdog.rs` |
| Cursor hit-test (`WS_EX_TRANSPARENT`) & edge dwell peek | `src/views/{Desktop,Island,Dock}View.tsx` | `src-tauri/src/hit_test.rs` |
| Multi-DPI display enumeration & work-area tracking | `src/views/*.tsx` | `src-tauri/src/displays.rs` |
| Kernel named-pipe single-instance runtime lock | `scripts/start-studio.ps1` | `src-tauri/src/runtime_lock.rs` (`StudioLock`) |
| Liquid Orb procedural tray icon & quick menu | — | `src-tauri/src/tray.rs` |
| Tauri v2 shell, `liquid-asset://` protocol, IPC commands & `--bench-once` | `src/lib/tauri-api.ts` | `src-tauri/src/{main,state,commands,bench}.rs` |

# Domain & Wire Glossary (`TypeScript` ↔ `C#` ↔ `Rust`)

Canonical mapping of types, enums, services, and wire conventions across the React/Electron TypeScript layer, legacy `.NET` `LiquidBridge`, and the new Rust workspace.

---

## 1. JSON & Serialization Rules

| Rule | Convention | Notes |
| :--- | :--- | :--- |
| Struct field casing | `#[serde(rename_all = "camelCase")]` | Exact 1:1 match with `src/lib/types.ts` and `%APPDATA%\liquid-desktop-studio\*.json`. |
| Nullable TS fields (`T \| null`) | `Option<T>` (serialized as `null` when `None`) | Used for `activeDisplayId`, `thumbnailBase64`, `activeTaskId`, `wifiSsid`, `bluetoothDeviceName`, `audioDeviceName`, etc. |
| Optional TS fields (`T?`) | `#[serde(default, skip_serializing_if = "Option::is_none")] Option<T>` | Used for `dominantColorHex`, `blurredUrlBase`, `subtitle`, `admin1`, `args`, `iconKey`, `iconDataUrl`, `groupWindows`. |
| Hyphenated / PascalCase enums | Explicit `#[serde(rename = "...")]` | `DockIconStyle`: `"squircle-color"` / `"crystal-mono"`; `MediaStatus`: `"Playing"` / `"Paused"` / `"Stopped"` / `"Closed"`; `PerformanceMode::UltraLight`: `"ultraLight"`. |
| Monitor Identifier | `DisplayInfo.id: i64` | Signed 64-bit integer matching Electron/Win32 HMONITOR hash IDs without overflow. |

---

## 2. Shared Data Models (`src/lib/types.ts` ↔ `native/*.cs` ↔ `liquid_core::models`)

| Domain Concept | TypeScript (`src/lib/types.ts`) | Legacy C# (`native/*.cs`) | Rust (`liquid_core::models`) |
| :--- | :--- | :--- | :--- |
| Root configuration | `AppConfig` | *(Managed in Electron)* | `AppConfig` |
| Initial bootstrap state | `InitialStatePayload` | *(Assembled in `main.ts`)* | `InitialStatePayload` |
| Theme / resolved theme | `ThemeMode`, `ResolvedTheme` | — | `ThemeMode`, `ResolvedTheme` |
| Dynamic Island mode & visibility | `IslandMode`, `IslandVisibilityState`, `IslandAutoHideState` | `islandObstruction` (`WindowPinner`) | `IslandMode`, `IslandVisibilityState`, `IslandAutoHideState` |
| Desktop widget ID & coords | `WidgetId`, `WidgetPosition`, `Partial<WidgetPosition>` | — | `WidgetId`, `WidgetPosition`, `WidgetPositionPatch` |
| Layout & Scene presets | `LayoutPreset`, `SceneId`, `BuiltinSceneId`, `ScenePresetDefinition` | — | `LayoutPreset`, `SceneId`, `BuiltinSceneId`, `ScenePresetDefinition` |
| Hero Clock & countdowns | `HeroClockConfig`, `HeroClockFont`, `CountdownItem` | — | `HeroClockConfig`, `HeroClockFont`, `CountdownItem`, `CountdownAccent` |
| Living Atmosphere | `AtmosphereConfig` | — | `AtmosphereConfig` |
| Horizon Audio config | `HorizonAudioConfig` | — | `HorizonAudioConfig`, `HorizonAudioStyle` |
| Liquid Glass Dock config & state | `DockConfig`, `DockMode`, `DockIconStyle`, `DockAppsSnapshot`, `DockPinnedItem`, `DockRunningWindow` | `DockAppTracker` (`dockApps` dict) | `DockConfig`, `DockMode`, `DockIconStyle`, `DockAppsSnapshot`, `DockPinnedItem`, `DockRunningWindow` |
| Dock command payload | `dockAction(action, payload)` | `dockActivate` / `dockFocus` / `dockLaunch` / `dockClose` / `dockOpenStart` | `DockAction`, `DockActionPayload` |
| Taskbar customization | `TaskbarConfig`, `TaskbarStyle` | `TaskbarManager` (`taskbarState` dict) | `TaskbarConfig`, `TaskbarStyle` |
| Eco power & occlusion policy | `EcoConfig`, `PerformanceMode`, `WorkspaceRuntimeState` | `WorkspaceVisibilitySnapshot` (`WindowPinner`) | `EcoConfig`, `PerformanceMode`, `WorkspaceRuntimeState` |
| SMTC Media playback | `MediaState` (+ `dominantColorHex?`) | `SmtcMonitor` (`media` dict) | `MediaState`, `MediaStatus`, `MediaAction` |
| Hardware & OS telemetry | `TelemetryState`, `ProcessInfo` | `TelemetryCollector` (`telemetry`, `processes`) | `TelemetryState`, `ProcessInfo` |
| Real-time audio FFT | `AudioSpectrumState` | `AudioVisualizer` (`audio` dict) | `AudioSpectrumState`, `AudioCaptureMode` |
| Open-Meteo weather & geocoding | `WeatherState`, `HourlyForecast`, `CityResult`, `CityTarget` | *(Managed in Electron)* | `WeatherState`, `HourlyForecast`, `CityResult`, `CityTarget` |
| Display geometry | `DisplayInfo` | `RECT` (`WindowPinner`) | `DisplayInfo`, `DisplayRect`, `DisplaysChangedPayload` |
| Desktop wallpaper metadata | `WallpaperInfo` (+ `blurredUrlBase?`) | *(Managed in Electron)* | `WallpaperInfo`, `WallpaperStyle` |
| Study Focus & Pomodoro | `TodoItem`, `PomodoroDurations`, `PomodoroState`, `PomodoroPhase` | *(Managed in Electron)* | `TodoItem`, `PomodoroDurations`, `PomodoroState`, `PomodoroPhase` |
| Control Center system status | `SystemStatusState`, `SystemControlAction` | `SystemControls` (`systemStatus` dict) | `SystemStatusState`, `SystemControlAction` |
| Toast notifications | `ToastNotification` | — | `ToastNotification`, `ToastKind` |
| WebView2 hit-test regions | `InteractiveRect`, `WindowKind` | — | `InteractiveRect`, `WindowKind` |

---

## 3. Core Services & Subsystems

| Subsystem | Electron / C# Source | Rust Module |
| :--- | :--- | :--- |
| Config persistence, sanitizers, multi-DPI layout, StudyManager migration | `electron/store.ts`, `src/lib/layout-utils.ts`, `src/lib/scenes.ts` | `liquid_core::store` (`ConfigStore`, `SCENE_PRESETS`, `get_default_layout`, `rescale_layout`) |
| Eco finite-state machine & telemetry cadence | `electron/eco-manager.ts` | `liquid_core::eco` (`EcoManager`, `EcoTelemetryPolicy`, `EcoRuntimeSnapshot`, `resolve_eco_state`) |
| Open-Meteo Forecast & Geocoding client | `electron/weather.ts` | `liquid_core::weather` (`WeatherService`) |
| Wallpaper watcher, Win32 Registry style, optical pre-blur LRU & HSL color extraction | `electron/wallpaper.ts`, `src/lib/wallpaper-cache.ts`, `src/lib/color-extract.ts` | `liquid_core::wallpaper` (`WallpaperManager`, `generate_preblurred_jpeg`, `extract_dominant_color_hex`) |
| Direct NT/Win32/PDH hardware telemetry | `native/TelemetryCollector.cs` | `src-tauri/src/native/telemetry.rs` (Wave 2) |
| Event-driven 60 Hz WASAPI loopback FFT | `native/AudioVisualizer.cs` | `src-tauri/src/native/audio.rs` (Wave 2) |
| WinRT SMTC media monitor & controller | `native/SmtcMonitor.cs` | `src-tauri/src/native/smtc.rs` (Wave 2) |
| Desktop `Progman` pinner & `SetWinEventHook` obstruction | `native/WindowPinner.cs` | `src-tauri/src/native/window_pinner.rs` (Wave 2) |
| Real-time Dock tracker & `SHIL_EXTRALARGE` PNG cache | `native/DockAppTracker.cs` | `src-tauri/src/native/dock_tracker.rs` (Wave 2) |
| Wi-Fi, Bluetooth, CoreAudio & IOCTL brightness | `native/SystemControls.cs` | `src-tauri/src/native/system_controls.rs` (Wave 2) |
| Hybrid Taskbar auto-hide, accent & crash guard | `native/TaskbarManager.cs`, `native/Program.cs` | `src-tauri/src/native/taskbar.rs`, `src-tauri/src/watchdog.rs` (Wave 2) |
| Cursor hit-test (`WS_EX_TRANSPARENT`) & edge dwell peek | `electron/main.ts` | `src-tauri/src/hit_test.rs` (Wave 3) |
| Liquid Orb procedural tray icon & Vietnamese menu | `electron/tray.ts` | `src-tauri/src/tray.rs` (Wave 3) |
| Tauri v2 shell, `liquid-asset` protocol & IPC commands | `electron/main.ts`, `electron/preload.ts` | `src-tauri/src/main.rs`, `src-tauri/src/commands.rs`, `src/lib/tauri-api.ts` (Wave 1B & Wave 3) |

use crate::displays::{
    enumerate_displays, is_effective_taskbar_auto_hide, select_active_display, PhysicalDisplayInfo,
};
use crate::hit_test::HitTestCoordinator;
use crate::tray;
use liquid_core::{
    create_empty_dock_apps_snapshot, get_scene_preset, AppConfig, AudioSpectrumState,
    BuiltinSceneId, CityResult, CityTarget, ConfigStore, DisplayInfo, DisplayRect,
    DisplaysChangedPayload, DockAction, DockActionPayload, DockAppsSnapshot, DockMode, EcoManager,
    InitialStatePayload, InteractiveRect, IslandAutoHideState, IslandMode, LayoutPreset,
    MediaAction, MediaState, MediaStatus, PerformanceMode, PomodoroState, ProcessInfo, Size,
    SystemControlAction, SystemStatusState, TaskbarConfig, TaskbarStyle, TelemetryState, ThemeMode,
    ToastKind, ToastNotification, TrayIconActionPayload, TrayIconItem, WallpaperManager,
    WeatherService, WeatherState, WidgetId, WidgetPositionPatch, WindowKind,
    WorkspaceVisibilitySignals,
};
use liquid_desktop_win32::window_previews::{PreviewWindow, WindowPreviewCache};
use liquid_desktop_win32::{
    DockAppTracker, SystemControls, SystemTrayMonitor, TaskbarManager, WinRect, WindowPinner,
    WorkspaceVisibilityEvent, WorkspaceZonesConfig,
};
use liquid_media_telem::{AudioService, SmtcService, TelemetryService};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

pub const ISLAND_WIDTH: i32 = 520;
pub const ISLAND_HEIGHT: i32 = 380;
pub const ISLAND_TOP_OFFSET: i32 = 0;
pub const ISLAND_OBSTRUCTION_ZONE_WIDTH: i32 = 320;
pub const ISLAND_OBSTRUCTION_ZONE_HEIGHT: i32 = 52;

pub const DOCK_MAX_WIDTH: i32 = 1760;
pub const DOCK_HEIGHT: i32 = 340;
pub const DOCK_OBSTRUCTION_ZONE_WIDTH: i32 = 1120;
pub const DOCK_OBSTRUCTION_ZONE_HEIGHT: i32 = 76;

pub const WEATHER_REFRESH_INTERVAL: Duration = Duration::from_secs(15 * 60);

// Exact wire event names matching `src/lib/tauri-api.ts`
pub const EV_MEDIA_CHANGED: &str = "liquid-media-changed";
pub const EV_TELEMETRY_CHANGED: &str = "liquid-telemetry-changed";
pub const EV_AUDIO_SPECTRUM: &str = "liquid-audio-spectrum";
pub const EV_PROCESSES_CHANGED: &str = "liquid-processes-changed";
pub const EV_CONFIG_CHANGED: &str = "liquid-config-changed";
pub const EV_DISPLAYS_CHANGED: &str = "liquid-displays-changed";
pub const EV_WALLPAPER_CHANGED: &str = "liquid-wallpaper-changed";
pub const EV_WEATHER_CHANGED: &str = "liquid-weather-changed";
pub const EV_POMODORO_CHANGED: &str = "liquid-pomodoro-changed";
pub const EV_ISLAND_AUTO_HIDE: &str = "liquid-island-auto-hide";
pub const EV_RUNTIME_CHANGED: &str = "liquid-runtime-changed";
pub const EV_DOCK_APPS_CHANGED: &str = "liquid-dock-apps-changed";
pub const EV_TRAY_ICONS_CHANGED: &str = "liquid-tray-icons-changed";
pub const EV_SYSTEM_STATUS: &str = "liquid-system-status";
pub const EV_TOAST_SHOW: &str = "liquid-toast-show";
pub const EV_OPEN_SETTINGS: &str = "liquid-open-settings";

#[cfg(windows)]
const AUTOSTART_REG_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const AUTOSTART_REG_VALUE: &str = "LiquidDesktopStudio";

#[derive(Default)]
struct CachedSnapshots {
    media: Option<MediaState>,
    telemetry: Option<TelemetryState>,
    audio: Option<AudioSpectrumState>,
    weather: Option<WeatherState>,
    weather_city: Option<CityTarget>,
    dock_apps: DockAppsSnapshot,
    tray_icons: Vec<TrayIconItem>,
    system_status: Option<SystemStatusState>,
}

struct ShellRuntime {
    desktop_hwnd: isize,
    island_hwnd: isize,
    dock_hwnd: isize,
    dock_ready: bool,

    island_obstructed: bool,
    island_peeked: bool,
    island_expanded: bool,

    dock_obstructed: bool,
    fullscreen_active: bool,
    dock_peeked: bool,
    dock_popover_open: bool,

    audio_stream_enabled: bool,
    audio_disable_seq: u64,

    last_dock_tracking: Option<bool>,
    last_telemetry_interval: Option<u64>,
    last_telemetry_paused: Option<bool>,

    taskbar_modified_in_session: bool,
    last_taskbar_sig: String,
    last_active_perf_mode: PerformanceMode,
    next_toast_id: u64,
}

impl ShellRuntime {
    fn new(initial_perf: PerformanceMode) -> Self {
        let last_active_perf_mode = match initial_perf {
            PerformanceMode::UltraLight => PerformanceMode::Balanced,
            other => other,
        };
        Self {
            desktop_hwnd: 0,
            island_hwnd: 0,
            dock_hwnd: 0,
            dock_ready: false,
            island_obstructed: false,
            island_peeked: false,
            island_expanded: false,
            dock_obstructed: false,
            fullscreen_active: false,
            dock_peeked: false,
            dock_popover_open: false,
            audio_stream_enabled: false,
            audio_disable_seq: 0,
            last_dock_tracking: None,
            last_telemetry_interval: None,
            last_telemetry_paused: None,
            taskbar_modified_in_session: false,
            last_taskbar_sig: String::new(),
            last_active_perf_mode,
            next_toast_id: 1,
        }
    }
}

pub struct AppState {
    pub store: Mutex<ConfigStore>,
    pub eco: Mutex<EcoManager>,
    pub wallpaper: WallpaperManager,
    pub weather: Arc<WeatherService>,
    pub pinner: Arc<WindowPinner>,
    pub telemetry: TelemetryService,
    pub audio: AudioService,
    pub smtc: SmtcService,
    pub dock_tracker: DockAppTracker,
    pub tray_monitor: SystemTrayMonitor,
    pub dock_previews: Arc<WindowPreviewCache>,
    pub taskbar: Arc<TaskbarManager>,
    pub system_controls: SystemControls,
    pub hit_test: Arc<HitTestCoordinator>,
    snapshots: Mutex<CachedSnapshots>,
    shell: Mutex<ShellRuntime>,
    quitting: AtomicBool,
    display_position_version: AtomicU64,
    weather_request_version: AtomicU64,
}

impl AppState {
    pub fn new(app: AppHandle<Wry>, wallpaper: WallpaperManager) -> Arc<Self> {
        let store = ConfigStore::new();
        let initial_cfg = store.get_config().clone();
        let eco = EcoManager::new(initial_cfg.eco.clone());
        let weather = Arc::new(WeatherService::new());

        let app_vis = app.clone();
        let pinner = Arc::new(WindowPinner::new(move |ev: WorkspaceVisibilityEvent| {
            if let Some(state) = app_vis.try_state::<Arc<AppState>>() {
                state.handle_workspace_visibility(&app_vis, ev);
            }
        }));

        let app_telem = app.clone();
        let app_procs = app.clone();
        let telemetry = TelemetryService::start(
            move |t: TelemetryState| {
                if let Some(state) = app_telem.try_state::<Arc<AppState>>() {
                    state.handle_telemetry(&app_telem, t);
                }
            },
            move |procs: Vec<ProcessInfo>| {
                let _ = app_procs.emit(EV_PROCESSES_CHANGED, &procs);
            },
        );

        let app_audio = app.clone();
        let audio = AudioService::start(move |spec: AudioSpectrumState| {
            if let Some(state) = app_audio.try_state::<Arc<AppState>>() {
                state.handle_audio(&app_audio, spec);
            }
        });

        let app_media = app.clone();
        let smtc = SmtcService::start(move |media: MediaState| {
            if let Some(state) = app_media.try_state::<Arc<AppState>>() {
                state.handle_media(&app_media, media);
            }
        });

        let app_dock = app.clone();
        let dock_tracker =
            DockAppTracker::new(Some(Arc::clone(&pinner)), move |snap: DockAppsSnapshot| {
                if let Some(state) = app_dock.try_state::<Arc<AppState>>() {
                    state.handle_dock_apps(&app_dock, snap);
                }
            });

        let app_tray = app.clone();
        let tray_monitor = SystemTrayMonitor::new(move |items: Vec<TrayIconItem>| {
            if let Some(state) = app_tray.try_state::<Arc<AppState>>() {
                state.handle_tray_icons(&app_tray, items);
            }
        });

        let taskbar = Arc::new(TaskbarManager::new(|_| {}));

        let app_sys = app.clone();
        let system_controls = SystemControls::new(move |status: SystemStatusState| {
            if let Some(state) = app_sys.try_state::<Arc<AppState>>() {
                state.handle_system_status(&app_sys, status);
            }
        });

        let app_ip = app.clone();
        let app_dp = app.clone();
        let hit_test = HitTestCoordinator::start(
            Arc::clone(&pinner),
            move |peeked: bool| {
                if let Some(state) = app_ip.try_state::<Arc<AppState>>() {
                    state.handle_island_peek_changed(&app_ip, peeked);
                }
            },
            move |peeked: bool| {
                if let Some(state) = app_dp.try_state::<Arc<AppState>>() {
                    state.handle_dock_peek_changed(&app_dp, peeked);
                }
            },
        );

        Arc::new(Self {
            store: Mutex::new(store),
            eco: Mutex::new(eco),
            wallpaper,
            weather,
            pinner,
            telemetry,
            audio,
            smtc,
            dock_tracker,
            tray_monitor,
            dock_previews: Arc::new(WindowPreviewCache::default()),
            taskbar,
            system_controls,
            hit_test,
            snapshots: Mutex::new(CachedSnapshots {
                dock_apps: create_empty_dock_apps_snapshot(),
                ..CachedSnapshots::default()
            }),
            shell: Mutex::new(ShellRuntime::new(initial_cfg.eco.performance_mode)),
            quitting: AtomicBool::new(false),
            display_position_version: AtomicU64::new(0),
            weather_request_version: AtomicU64::new(0),
        })
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::Acquire)
    }

    pub fn get_config(&self) -> AppConfig {
        self.store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_config()
            .clone()
    }

    pub fn get_displays_and_active(&self) -> (Vec<PhysicalDisplayInfo>, PhysicalDisplayInfo) {
        let displays = enumerate_displays();
        let preferred_id = self.get_config().active_display_id;
        let active = select_active_display(&displays, preferred_id);
        (displays, active)
    }

    pub fn get_effective_displays_payload(&self, cfg: &AppConfig) -> DisplaysChangedPayload {
        let (raw_displays, raw_active) = self.get_displays_and_active();
        DisplaysChangedPayload {
            displays: raw_displays
                .iter()
                .map(|d| d.with_effective_work_area(cfg))
                .collect(),
            active_display: raw_active.with_effective_work_area(cfg),
        }
    }

    pub fn emit_toast(
        &self,
        app: &AppHandle<Wry>,
        kind: ToastKind,
        title: &str,
        subtitle: Option<&str>,
    ) {
        let id = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let cur = sh.next_toast_id;
            sh.next_toast_id = cur.saturating_add(1);
            cur
        };
        let toast = ToastNotification {
            id,
            kind,
            title: title.to_string(),
            subtitle: subtitle.map(str::to_string),
        };
        let _ = app.emit(EV_TOAST_SHOW, &toast);
    }

    pub fn get_island_auto_hide_state(&self) -> IslandAutoHideState {
        let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
        IslandAutoHideState {
            obstructed: sh.island_obstructed,
            peeked: sh.island_peeked,
        }
    }

    fn should_dock_window_exist(cfg: &AppConfig) -> bool {
        cfg.eco.studio_enabled && cfg.dock.enabled && cfg.dock.mode != DockMode::Hidden
    }

    fn should_auto_hide_island(&self, cfg: &AppConfig, sh: &ShellRuntime) -> bool {
        if !cfg.eco.studio_enabled {
            return false;
        }
        cfg.island_mode == IslandMode::Edge
            || (cfg.island_mode == IslandMode::Smart && sh.island_obstructed)
    }

    fn is_island_non_interactive(&self, cfg: &AppConfig, sh: &ShellRuntime) -> bool {
        if !cfg.eco.studio_enabled {
            return true;
        }
        if cfg.island_mode == IslandMode::Hidden && !sh.island_expanded {
            return true;
        }
        self.should_auto_hide_island(cfg, sh) && !sh.island_expanded && !sh.island_peeked
    }

    fn is_island_visible_for_music(&self, cfg: &AppConfig, sh: &ShellRuntime) -> bool {
        if !cfg.eco.studio_enabled {
            return false;
        }
        if sh.island_expanded {
            return true;
        }
        if cfg.island_mode == IslandMode::Hidden {
            return false;
        }
        !self.is_island_non_interactive(cfg, sh)
    }

    fn should_auto_hide_dock(cfg: &AppConfig, sh: &ShellRuntime) -> bool {
        if !Self::should_dock_window_exist(cfg) {
            return false;
        }
        cfg.dock.mode == DockMode::Smart && (sh.dock_obstructed || sh.fullscreen_active)
    }

    fn is_dock_non_interactive(cfg: &AppConfig, sh: &ShellRuntime) -> bool {
        if !Self::should_dock_window_exist(cfg) || sh.fullscreen_active {
            return true;
        }
        if sh.dock_popover_open {
            return false;
        }
        if cfg.dock.mode == DockMode::Desktop && sh.dock_obstructed {
            return true;
        }
        if cfg.dock.mode == DockMode::Smart && sh.dock_obstructed && !sh.dock_peeked {
            return true;
        }
        false
    }

    pub fn sync_hit_test_state(&self) {
        let cfg = self.get_config();
        let (_, active_disp) = self.get_displays_and_active();
        let eff_auto = is_effective_taskbar_auto_hide(&cfg);
        self.hit_test.set_display_context(active_disp, eff_auto);

        let (
            studio_enabled,
            fullscreen_active,
            island_auto_hide,
            island_expanded,
            island_peeked,
            island_non_interactive,
            dock_auto_hide,
            dock_popover_open,
            dock_peeked,
            dock_non_interactive,
        ) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (
                cfg.eco.studio_enabled,
                sh.fullscreen_active,
                self.should_auto_hide_island(&cfg, &sh),
                sh.island_expanded,
                sh.island_peeked,
                self.is_island_non_interactive(&cfg, &sh),
                Self::should_auto_hide_dock(&cfg, &sh),
                sh.dock_popover_open,
                sh.dock_peeked,
                Self::is_dock_non_interactive(&cfg, &sh),
            )
        };

        self.hit_test
            .set_window_policy(WindowKind::Desktop, !studio_enabled, false);
        self.hit_test.set_window_policy(
            WindowKind::Island,
            island_non_interactive,
            island_expanded || island_peeked,
        );
        self.hit_test
            .set_window_policy(WindowKind::Dock, dock_non_interactive, dock_popover_open);
        self.hit_test.sync_runtime_flags(
            studio_enabled,
            fullscreen_active,
            island_auto_hide,
            island_expanded,
            island_peeked,
            dock_auto_hide,
            dock_popover_open,
            dock_peeked,
        );
    }

    pub fn initialize_and_launch(&self, app: &AppHandle<Wry>) {
        // Initialize wallpaper cache + watcher
        self.wallpaper.init();

        // Sync initial display layout & autostart
        let cfg = self.get_config();
        sync_autostart_registry(cfg.autostart);

        let (_, raw_active) = self.get_displays_and_active();
        if cfg.active_display_id.is_none() {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            let _ = store.update_config_patch(json!({ "activeDisplayId": raw_active.info.id }));
        }
        {
            let latest = self.get_config();
            let wa = raw_active.effective_work_area_dip(is_effective_taskbar_auto_hide(&latest));
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.ensure_display_layout(
                &raw_active.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
            );
        }

        let latest_cfg = self.get_config();
        let displays_payload = self.get_effective_displays_payload(&latest_cfg);
        let _ = tray::init_tray(
            app,
            &latest_cfg,
            &displays_payload.displays,
            &displays_payload.active_display,
        );

        // Create Desktop, Island, and (conditionally) Dock windows
        self.create_core_windows(app, &raw_active, &latest_cfg);

        // Apply initial taskbar, telemetry, dock tracking, system status, audio & hit-test policies
        self.sync_taskbar_config(true);
        self.sync_telemetry_cadence(true);
        self.sync_dock_tracking(true);
        self.system_controls.request_snapshot();
        self.sync_audio_stream_state(app, true);
        self.sync_hit_test_state();

        // Spawn background async loops: wallpaper updates, eco runtime watch, 15-min weather timer
        self.spawn_background_tasks(app.clone());
    }

    fn spawn_background_tasks(&self, app: AppHandle<Wry>) {
        // 1. Wallpaper change broadcast
        let mut wp_rx = self.wallpaper.subscribe();
        let app_wp = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Ok(info) = wp_rx.recv().await {
                let _ = app_wp.emit(EV_WALLPAPER_CHANGED, &info);
            }
        });

        // 2. Eco runtime state change watch
        let mut eco_rx = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .subscribe();
        let app_eco = app.clone();
        tauri::async_runtime::spawn(async move {
            while eco_rx.changed().await.is_ok() {
                let snap = eco_rx.borrow().clone();
                let _ = app_eco.emit(EV_RUNTIME_CHANGED, &snap.runtime);
                if let Some(state) = app_eco.try_state::<Arc<AppState>>() {
                    state.sync_telemetry_cadence(false);
                    state.sync_audio_stream_state(&app_eco, false);
                    state.sync_hit_test_state();
                }
            }
        });

        // Refresh only the active window so minimized previews stay close to what was last visible.
        let app_preview = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let Some(state) = app_preview.try_state::<Arc<AppState>>() else {
                    break;
                };
                if state.is_quitting() {
                    break;
                }
                state.refresh_foreground_preview();
            }
        });

        // Initial weather fetch + 15-minute refresh loop
        let app_weather = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(state) = app_weather.try_state::<Arc<AppState>>() {
                state.refresh_weather(&app_weather, false).await;
            }
            let mut interval = tokio::time::interval(WEATHER_REFRESH_INTERVAL);
            interval.tick().await; // consume immediate first tick
            loop {
                interval.tick().await;
                if let Some(state) = app_weather.try_state::<Arc<AppState>>() {
                    if state.is_quitting() {
                        break;
                    }
                    state.refresh_weather(&app_weather, false).await;
                } else {
                    break;
                }
            }
        });

        let mut previous_displays = enumerate_displays();
        tauri::async_runtime::spawn(async move {
            let mut ticks = tokio::time::interval(Duration::from_secs(2));
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticks.tick().await;
                let Some(state) = app.try_state::<Arc<AppState>>() else {
                    break;
                };
                if state.is_quitting() {
                    break;
                }
                let displays = enumerate_displays();
                if displays != previous_displays {
                    previous_displays = displays;
                    let app_for_display = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(state) = app_for_display.try_state::<Arc<AppState>>() {
                            state.refresh_display_topology(&app_for_display);
                        }
                    });
                }
            }
        });
    }

    fn resolve_webview_url(route_name: &str) -> WebviewUrl {
        if cfg!(debug_assertions) && std::env::var_os("LIQUID_STUDIO_DEV").is_some() {
            let with_hash = format!("http://127.0.0.1:5173/#/{route_name}");
            if let Ok(parsed) = url::Url::parse(&with_hash) {
                return WebviewUrl::External(parsed);
            }
        }
        WebviewUrl::App(PathBuf::from("index.html"))
    }

    fn hash_init_script(route_name: &str) -> String {
        format!(
            "(function(){{ \
                window.__LIQUID_ROUTE__ = '{route_name}'; \
                try {{ \
                    if (window.location && window.location.protocol !== 'about:' && !window.location.hash) {{ \
                        window.history.replaceState(null, '', '#/{route_name}'); \
                    }} \
                }} catch (_) {{}} \
            }})();"
        )
    }

    fn extract_hwnd(win: &WebviewWindow<Wry>) -> isize {
        win.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }

    fn create_core_windows(
        &self,
        app: &AppHandle<Wry>,
        active_disp: &PhysicalDisplayInfo,
        cfg: &AppConfig,
    ) {
        let eff_auto = is_effective_taskbar_auto_hide(cfg);
        let wa_dip = active_disp.effective_work_area_dip(eff_auto);

        // Desktop window
        if app.get_webview_window("desktop").is_none() {
            let builder =
                WebviewWindowBuilder::new(app, "desktop", Self::resolve_webview_url("desktop"))
                    .title("")
                    .inner_size(
                        f64::from(wa_dip.width.max(320)),
                        f64::from(wa_dip.height.max(240)),
                    )
                    .position(f64::from(wa_dip.x), f64::from(wa_dip.y))
                    .transparent(true)
                    .decorations(false)
                    .shadow(false)
                    .skip_taskbar(true)
                    .visible(false)
                    .resizable(false)
                    .focused(false)
                    .initialization_script(Self::hash_init_script("desktop"));

            if let Ok(win) = builder.build() {
                let _ = win.set_focusable(false);
                if cfg.eco.studio_enabled {
                    let _ = win.show();
                }
                let hwnd = Self::extract_hwnd(&win);
                {
                    let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                    sh.desktop_hwnd = hwnd;
                }
                self.pinner.set_focusable(hwnd, false, false);
                if cfg.eco.studio_enabled {
                    self.pinner.pin_desktop(hwnd);
                } else {
                    self.pinner.strip_chrome(hwnd, false);
                }
                self.hit_test
                    .init_window_click_through(WindowKind::Desktop, hwnd, true);
            }
        }

        // Island window
        if app.get_webview_window("island").is_none() {
            let island_x = wa_dip.x + (wa_dip.width - ISLAND_WIDTH) / 2;
            let island_y = wa_dip.y + ISLAND_TOP_OFFSET;
            let builder =
                WebviewWindowBuilder::new(app, "island", Self::resolve_webview_url("island"))
                    .title("")
                    .inner_size(f64::from(ISLAND_WIDTH), f64::from(ISLAND_HEIGHT))
                    .position(f64::from(island_x), f64::from(island_y))
                    .transparent(true)
                    .decorations(false)
                    .shadow(false)
                    .skip_taskbar(true)
                    .visible(false)
                    .resizable(false)
                    .focused(false)
                    .always_on_top(true)
                    .initialization_script(Self::hash_init_script("island"));

            if let Ok(win) = builder.build() {
                let _ = win.set_focusable(false);
                let hwnd = Self::extract_hwnd(&win);
                {
                    let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                    sh.island_hwnd = hwnd;
                }
                self.sync_island_window_visibility(app);
                self.pinner.set_focusable(hwnd, false, true);
                self.pinner.strip_chrome(hwnd, true);
                self.hit_test
                    .init_window_click_through(WindowKind::Island, hwnd, true);
            }
        }

        // Dock window (created only when enabled & not hidden)
        if Self::should_dock_window_exist(cfg) {
            self.create_dock_window(app, active_disp, cfg);
        }

        self.position_windows_for_display(app, active_disp);
    }

    fn compute_dock_dip_bounds(display: &PhysicalDisplayInfo, cfg: &AppConfig) -> DisplayRect {
        let wa = display.effective_work_area_dip(is_effective_taskbar_auto_hide(cfg));
        let width = (wa.width - 24).clamp(360, DOCK_MAX_WIDTH);
        let height = DOCK_HEIGHT;
        let x = wa.x + (wa.width - width) / 2;
        let y = wa.y + wa.height - height;
        DisplayRect {
            x,
            y,
            width,
            height,
        }
    }

    fn create_dock_window(
        &self,
        app: &AppHandle<Wry>,
        active_disp: &PhysicalDisplayInfo,
        cfg: &AppConfig,
    ) {
        if app.get_webview_window("dock").is_some() {
            return;
        }
        let dip = Self::compute_dock_dip_bounds(active_disp, cfg);
        let top_most = cfg.dock.mode != DockMode::Desktop;
        let builder = WebviewWindowBuilder::new(app, "dock", Self::resolve_webview_url("dock"))
            .title("")
            .inner_size(f64::from(dip.width), f64::from(dip.height))
            .position(f64::from(dip.x), f64::from(dip.y))
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .skip_taskbar(true)
            .visible(false)
            .resizable(false)
            .focused(false)
            .always_on_top(top_most)
            .on_page_load(|window, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Started {
                    if let Some(state) = window.try_state::<Arc<AppState>>() {
                        state.set_dock_ready(Self::extract_hwnd(&window), false);
                    }
                }
            })
            .initialization_script(Self::hash_init_script("dock"));

        if let Ok(win) = builder.build() {
            let _ = win.set_focusable(false);
            if let Err(error) = win.show() {
                eprintln!("Could not show Dock: {error}");
                let _ = win.destroy();
                return;
            }
            let hwnd = Self::extract_hwnd(&win);
            {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.dock_hwnd = hwnd;
            }
            let app_events = app.clone();
            win.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Some(state) = app_events.try_state::<Arc<AppState>>() {
                        state.set_dock_ready(hwnd, false);
                    }
                }
            });
            self.pinner.set_focusable(hwnd, false, top_most);
            self.hit_test
                .init_window_click_through(WindowKind::Dock, hwnd, true);
            self.apply_dock_window_bounds(app, active_disp);
            self.sync_workspace_zones(active_disp);
            self.sync_hit_test_state();
        } else {
            eprintln!("Could not create Dock window");
        }
    }

    fn apply_dock_window_bounds(&self, app: &AppHandle<Wry>, display: &PhysicalDisplayInfo) {
        let Some(win) = app.get_webview_window("dock") else {
            return;
        };
        let cfg = self.get_config();
        let dip = Self::compute_dock_dip_bounds(display, &cfg);
        let phys = display.dip_rect_to_physical(dip);
        let top_most = cfg.dock.mode != DockMode::Desktop;
        let _ = win.set_always_on_top(top_most);
        let hwnd = Self::extract_hwnd(&win);
        if hwnd != 0 {
            self.pinner
                .set_window_rect(hwnd, phys.x, phys.y, phys.width, phys.height, top_most);
            self.pinner.strip_chrome(hwnd, top_most);
            if !top_most {
                self.pinner.keep_bottom(hwnd);
            }
            self.hit_test.set_window_geometry(
                WindowKind::Dock,
                hwnd,
                phys,
                display.info.scale_factor,
            );
            self.hit_test.reapply_click_through(WindowKind::Dock);
        }
    }

    pub fn apply_window_bounds_for_display(
        &self,
        app: &AppHandle<Wry>,
        display: &PhysicalDisplayInfo,
    ) {
        let cfg = self.get_config();
        let eff_auto = is_effective_taskbar_auto_hide(&cfg);
        let wa_dip = display.effective_work_area_dip(eff_auto);
        let wa_phys = display.effective_work_area_phys(eff_auto);

        if let Some(win) = app.get_webview_window("desktop") {
            let hwnd = Self::extract_hwnd(&win);
            if hwnd != 0 {
                self.pinner.set_window_rect(
                    hwnd,
                    wa_phys.x,
                    wa_phys.y,
                    wa_phys.width,
                    wa_phys.height,
                    false,
                );
                self.pinner.strip_chrome(hwnd, false);
                self.hit_test.set_window_geometry(
                    WindowKind::Desktop,
                    hwnd,
                    wa_phys,
                    display.info.scale_factor,
                );
                self.hit_test.reapply_click_through(WindowKind::Desktop);
            }
        }

        if let Some(win) = app.get_webview_window("island") {
            let island_dip = DisplayRect {
                x: wa_dip.x + (wa_dip.width - ISLAND_WIDTH) / 2,
                y: wa_dip.y + ISLAND_TOP_OFFSET,
                width: ISLAND_WIDTH,
                height: ISLAND_HEIGHT,
            };
            let island_phys = display.dip_rect_to_physical(island_dip);
            let _ = win.set_always_on_top(true);
            let hwnd = Self::extract_hwnd(&win);
            if hwnd != 0 {
                self.pinner.set_window_rect(
                    hwnd,
                    island_phys.x,
                    island_phys.y,
                    island_phys.width,
                    island_phys.height,
                    true,
                );
                self.pinner.strip_chrome(hwnd, true);
                self.hit_test.set_window_geometry(
                    WindowKind::Island,
                    hwnd,
                    island_phys,
                    display.info.scale_factor,
                );
                self.hit_test.reapply_click_through(WindowKind::Island);
            }
        }

        if app.get_webview_window("dock").is_some() {
            self.apply_dock_window_bounds(app, display);
        }

        self.sync_workspace_zones(display);
        self.sync_hit_test_state();
    }

    pub fn position_windows_for_display(
        &self,
        app: &AppHandle<Wry>,
        display: &PhysicalDisplayInfo,
    ) {
        let version = self.display_position_version.fetch_add(1, Ordering::AcqRel) + 1;
        self.apply_window_bounds_for_display(app, display);

        // Reinforce bounds at 120ms and 280ms so multi-DPI WM_DPICHANGED transitions settle cleanly
        let app_clone = app.clone();
        let disp_clone = display.clone();
        tauri::async_runtime::spawn(async move {
            for delay_ms in [120u64, 160u64] {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                let app_for_position = app_clone.clone();
                let display = disp_clone.clone();
                let _ = app_clone.run_on_main_thread(move || {
                    if let Some(state) = app_for_position.try_state::<Arc<AppState>>() {
                        if state.is_quitting()
                            || state.display_position_version.load(Ordering::Acquire) != version
                        {
                            return;
                        }
                        state.apply_window_bounds_for_display(&app_for_position, &display);
                        state.keep_desktop_bottom();
                    }
                });
            }
        });
    }

    pub fn sync_workspace_zones(&self, display: &PhysicalDisplayInfo) {
        let cfg = self.get_config();
        let eff_auto = is_effective_taskbar_auto_hide(&cfg);
        let wa = display.effective_work_area_dip(eff_auto);

        let island_zone_w = wa.width.min(ISLAND_OBSTRUCTION_ZONE_WIDTH);
        let island_dip = DisplayRect {
            x: wa.x + (wa.width - island_zone_w) / 2,
            y: wa.y,
            width: island_zone_w,
            height: ISLAND_OBSTRUCTION_ZONE_HEIGHT,
        };

        let dock_zone_w = wa.width.min(DOCK_OBSTRUCTION_ZONE_WIDTH);
        let dock_dip = DisplayRect {
            x: wa.x + (wa.width - dock_zone_w) / 2,
            y: wa.y + wa.height - DOCK_OBSTRUCTION_ZONE_HEIGHT,
            width: dock_zone_w,
            height: DOCK_OBSTRUCTION_ZONE_HEIGHT,
        };

        let phys_display = display.phys_bounds;
        let phys_island = display.dip_rect_to_physical(island_dip);
        let phys_dock = display.dip_rect_to_physical(dock_dip);

        let (desktop_hwnd, island_hwnd, dock_hwnd) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (sh.desktop_hwnd, sh.island_hwnd, sh.dock_hwnd)
        };

        self.pinner.set_workspace_zones(WorkspaceZonesConfig {
            desktop_hwnd,
            island_hwnd,
            dock_hwnd,
            display_bounds: WinRect::from_xywh(
                phys_display.x,
                phys_display.y,
                phys_display.width,
                phys_display.height,
            ),
            island_zone: WinRect::from_xywh(
                phys_island.x,
                phys_island.y,
                phys_island.width,
                phys_island.height,
            ),
            dock_zone: WinRect::from_xywh(
                phys_dock.x,
                phys_dock.y,
                phys_dock.width,
                phys_dock.height,
            ),
        });
    }

    pub fn sync_island_window_visibility(&self, app: &AppHandle<Wry>) {
        if self.is_quitting() {
            return;
        }
        let Some(win) = app.get_webview_window("island") else {
            return;
        };
        let cfg = self.get_config();
        let (expanded, hwnd) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (sh.island_expanded, sh.island_hwnd)
        };
        let should_show =
            cfg.eco.studio_enabled && (cfg.island_mode != IslandMode::Hidden || expanded);

        if should_show {
            if !win.is_visible().unwrap_or(false) {
                let _ = win.show();
                let _ = win.set_always_on_top(true);
                if hwnd != 0 {
                    self.pinner.set_focusable(hwnd, false, true);
                    self.pinner.strip_chrome(hwnd, true);
                    self.hit_test.reapply_click_through(WindowKind::Island);
                }
            }
        } else {
            self.hit_test.force_click_through(WindowKind::Island, true);
            if win.is_visible().unwrap_or(false) {
                let _ = win.hide();
            }
        }
    }

    pub fn sync_dock_window_lifecycle(&self, app: &AppHandle<Wry>) {
        if self.is_quitting() {
            return;
        }
        let cfg = self.get_config();
        let (_, active_disp) = self.get_displays_and_active();

        if Self::should_dock_window_exist(&cfg) {
            if let Some(win) = app.get_webview_window("dock") {
                if !win.is_visible().unwrap_or(false) {
                    let _ = win.show();
                }
                self.apply_dock_window_bounds(app, &active_disp);
            } else {
                self.create_dock_window(app, &active_disp, &cfg);
            }
        } else if let Some(win) = app.get_webview_window("dock") {
            let was_peeked = {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.dock_hwnd = 0;
                sh.dock_ready = false;
                sh.dock_popover_open = false;
                let prev = sh.dock_peeked;
                sh.dock_peeked = false;
                prev
            };
            self.hit_test.clear_window(WindowKind::Dock);
            let _ = win.destroy();
            if was_peeked {
                let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
                let _ = eco.set_dock_peeked(false);
            }
        }

        self.sync_workspace_zones(&active_disp);
        self.sync_dock_tracking(false);
        self.sync_hit_test_state();
    }

    pub fn sync_studio_windows_visibility(&self, app: &AppHandle<Wry>, studio_enabled: bool) {
        if studio_enabled {
            if let Some(win) = app.get_webview_window("desktop") {
                let _ = win.show();
                let hwnd = Self::extract_hwnd(&win);
                if hwnd != 0 {
                    self.pinner.set_focusable(hwnd, false, false);
                    self.pinner.pin_desktop(hwnd);
                    self.hit_test.reapply_click_through(WindowKind::Desktop);
                }
            }
            self.sync_island_window_visibility(app);
            let (_, active_disp) = self.get_displays_and_active();
            self.position_windows_for_display(app, &active_disp);
        } else {
            {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.island_expanded = false;
                sh.island_peeked = false;
                sh.dock_peeked = false;
                sh.dock_popover_open = false;
            }
            {
                let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
                let _ = eco.set_dock_peeked(false);
            }
            if let Some(win) = app.get_webview_window("desktop") {
                let _ = win.hide();
            }
            if let Some(win) = app.get_webview_window("island") {
                let _ = win.hide();
            }
        }

        self.sync_dock_window_lifecycle(app);
        self.sync_taskbar_config(false);
        self.sync_telemetry_cadence(false);
        self.sync_audio_stream_state(app, false);
        self.sync_hit_test_state();
    }

    pub fn sync_telemetry_cadence(&self, force: bool) {
        let policy = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_telemetry_policy();

        let changed = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if !force
                && sh.last_telemetry_interval == Some(policy.interval_ms)
                && sh.last_telemetry_paused == Some(policy.paused)
            {
                false
            } else {
                sh.last_telemetry_interval = Some(policy.interval_ms);
                sh.last_telemetry_paused = Some(policy.paused);
                true
            }
        };

        if changed {
            self.telemetry
                .set_interval(policy.interval_ms, policy.paused);
        }
    }

    pub fn sync_audio_stream_state(&self, app: &AppHandle<Wry>, force: bool) {
        let cfg = self.get_config();
        let media_playing = self
            .snapshots
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .media
            .as_ref()
            .is_some_and(|m| m.status == MediaStatus::Playing);

        let island_visible = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            self.is_island_visible_for_music(&cfg, &sh)
        };
        let allowed = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_audio_allowed(island_visible);
        let should_stream = media_playing && allowed;

        if should_stream {
            let need_enable = {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.audio_disable_seq = sh.audio_disable_seq.wrapping_add(1);
                if force || !sh.audio_stream_enabled {
                    sh.audio_stream_enabled = true;
                    true
                } else {
                    false
                }
            };
            if need_enable {
                self.audio.set_streaming_enabled(true);
            }
            return;
        }

        if !allowed {
            let need_disable = {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.audio_disable_seq = sh.audio_disable_seq.wrapping_add(1);
                if force || sh.audio_stream_enabled {
                    sh.audio_stream_enabled = false;
                    true
                } else {
                    false
                }
            };
            if need_disable {
                self.audio.set_streaming_enabled(false);
            }
            return;
        }

        // Media paused while audio is still allowed: debounce 3s before stopping WASAPI stream
        let schedule_seq = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.audio_stream_enabled {
                sh.audio_disable_seq = sh.audio_disable_seq.wrapping_add(1);
                Some(sh.audio_disable_seq)
            } else {
                None
            }
        };

        if let Some(seq) = schedule_seq {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                if let Some(state) = app_clone.try_state::<Arc<AppState>>() {
                    let should_stop = {
                        let mut sh = state.shell.lock().unwrap_or_else(|e| e.into_inner());
                        if sh.audio_disable_seq == seq && sh.audio_stream_enabled {
                            sh.audio_stream_enabled = false;
                            true
                        } else {
                            false
                        }
                    };
                    if should_stop {
                        state.audio.set_streaming_enabled(false);
                    }
                }
            });
        }
    }

    pub fn sync_dock_tracking(&self, force: bool) {
        let cfg = self.get_config();
        let should_track = Self::should_dock_window_exist(&cfg);
        let changed = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if !force && sh.last_dock_tracking == Some(should_track) {
                false
            } else {
                sh.last_dock_tracking = Some(should_track);
                true
            }
        };
        if changed {
            if !should_track {
                self.dock_previews.track(Default::default());
            }
            self.dock_tracker.set_tracking_enabled(should_track);
            self.tray_monitor.set_tracking_enabled(should_track);
            self.system_controls.set_polling_enabled(should_track);
            if should_track {
                self.dock_tracker.request_snapshot();
                self.tray_monitor.request_snapshot(false);
                self.system_controls.request_snapshot();
            }
        }
    }

    pub fn sync_taskbar_config(&self, force: bool) {
        let cfg = self.get_config();
        let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
        let mut auto_hide = false;
        let mut style = TaskbarStyle::Default;
        let mut center_align = false;
        let mut compact_search = false;
        if cfg.eco.studio_enabled && !self.is_quitting() {
            auto_hide = is_effective_taskbar_auto_hide(&cfg) && sh.dock_ready && sh.dock_hwnd != 0;
            style = cfg.taskbar.style;
            center_align = cfg.taskbar.center_align;
            compact_search = cfg.taskbar.compact_search;
        }

        if !auto_hide && style == TaskbarStyle::Default && !center_align && !compact_search {
            if sh.taskbar_modified_in_session {
                self.taskbar.restore_original();
            }
            sh.taskbar_modified_in_session = false;
            sh.last_taskbar_sig.clear();
            return;
        }

        let sig = format!("{auto_hide}|{style:?}|{center_align}|{compact_search}");
        if !force && sig == sh.last_taskbar_sig {
            return;
        }
        sh.taskbar_modified_in_session =
            self.taskbar
                .configure(auto_hide, style, center_align, compact_search);
        if sh.taskbar_modified_in_session {
            sh.last_taskbar_sig = sig;
        } else {
            sh.last_taskbar_sig.clear();
            eprintln!(
                "Taskbar settings were skipped because the recovery watchdog could not start"
            );
        }
    }

    // ---- Native service event callbacks ----

    pub fn handle_workspace_visibility(&self, app: &AppHandle<Wry>, ev: WorkspaceVisibilityEvent) {
        let island_changed = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let mut changed = false;
            if sh.island_obstructed != ev.island_obstructed {
                sh.island_obstructed = ev.island_obstructed;
                if !ev.island_obstructed {
                    sh.island_peeked = false;
                }
                changed = true;
            }
            sh.dock_obstructed = ev.dock_obstructed;
            sh.fullscreen_active = ev.fullscreen_active;
            if ev.fullscreen_active {
                sh.dock_popover_open = false;
            }
            if !ev.dock_obstructed && sh.dock_peeked && !sh.dock_popover_open {
                sh.dock_peeked = false;
            }
            changed
        };

        if island_changed {
            let _ = app.emit_to(
                "island",
                EV_ISLAND_AUTO_HIDE,
                self.get_island_auto_hide_state(),
            );
            self.sync_audio_stream_state(app, false);
        }

        let dock_peeked_now = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dock_peeked;
        {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.set_dock_peeked(dock_peeked_now);
            let _ = eco.update_workspace_visibility(WorkspaceVisibilitySignals {
                desktop_occluded: ev.desktop_occluded,
                fullscreen_active: ev.fullscreen_active,
                dock_obstructed: ev.dock_obstructed,
            });
        }
        self.sync_hit_test_state();
    }

    pub fn handle_island_peek_changed(&self, app: &AppHandle<Wry>, peeked: bool) {
        {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.island_peeked == peeked {
                return;
            }
            sh.island_peeked = peeked;
        }
        let _ = app.emit_to(
            "island",
            EV_ISLAND_AUTO_HIDE,
            self.get_island_auto_hide_state(),
        );
        self.sync_audio_stream_state(app, false);
        self.sync_hit_test_state();
    }

    pub fn handle_dock_peek_changed(&self, _app: &AppHandle<Wry>, peeked: bool) {
        {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.dock_peeked == peeked {
                return;
            }
            sh.dock_peeked = peeked;
        }
        {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.set_dock_peeked(peeked);
        }
        self.sync_hit_test_state();
    }

    pub fn handle_media(&self, app: &AppHandle<Wry>, media: MediaState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.media = Some(media.clone());
        }
        let _ = app.emit(EV_MEDIA_CHANGED, &media);
        self.sync_audio_stream_state(app, false);
    }

    pub fn handle_telemetry(&self, app: &AppHandle<Wry>, telemetry: TelemetryState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.telemetry = Some(telemetry.clone());
        }
        {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.update_from_telemetry(&telemetry);
        }
        let _ = app.emit(EV_TELEMETRY_CHANGED, &telemetry);
    }

    pub fn handle_audio(&self, app: &AppHandle<Wry>, audio: AudioSpectrumState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.audio = Some(audio.clone());
        }
        let _ = app.emit(EV_AUDIO_SPECTRUM, &audio);
    }

    pub fn handle_dock_apps(&self, app: &AppHandle<Wry>, snap: DockAppsSnapshot) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.dock_apps = snap.clone();
        }
        self.dock_previews.track(
            snap.running
                .iter()
                .map(|window| (window.hwnd.clone(), window.pid))
                .collect(),
        );
        self.refresh_foreground_preview();
        let _ = app.emit(EV_DOCK_APPS_CHANGED, &snap);
    }

    pub fn handle_tray_icons(&self, app: &AppHandle<Wry>, items: Vec<TrayIconItem>) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.tray_icons = items.clone();
        }
        let _ = app.emit(EV_TRAY_ICONS_CHANGED, &items);
    }

    pub fn handle_system_status(&self, app: &AppHandle<Wry>, status: SystemStatusState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.system_status = Some(status.clone());
        }
        let _ = app.emit(EV_SYSTEM_STATUS, &status);
    }

    // ---- High-level actions shared by Commands, Tray, and Hotkeys ----

    pub fn get_initial_state(&self) -> InitialStatePayload {
        let (_, raw_active) = self.get_displays_and_active();
        let cfg = self.get_config();
        let wa = raw_active.effective_work_area_dip(is_effective_taskbar_auto_hide(&cfg));

        let (latest_cfg, pomodoro) = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            let latest = store.ensure_display_layout(
                &raw_active.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
            );
            let pomo = store.get_pomodoro();
            (latest, pomo)
        };

        let displays_payload = self.get_effective_displays_payload(&latest_cfg);
        let snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
        let weather = snaps
            .weather
            .clone()
            .filter(|_| snaps.weather_city.as_ref() == Some(&latest_cfg.city));
        let runtime = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_state();

        InitialStatePayload {
            config: latest_cfg,
            displays: displays_payload.displays,
            active_display: displays_payload.active_display,
            wallpaper: self.wallpaper.get_wallpaper_info(),
            media: snaps.media.clone(),
            telemetry: snaps.telemetry.clone(),
            audio: snaps.audio.clone(),
            weather,
            pomodoro,
            island_auto_hide: self.get_island_auto_hide_state(),
            runtime,
            dock_apps: snaps.dock_apps.clone(),
            tray_icons: snaps.tray_icons.clone(),
            system_status: snaps.system_status.clone(),
        }
    }

    pub fn apply_config_side_effects(
        &self,
        app: &AppHandle<Wry>,
        prev_cfg: &AppConfig,
        updated: &AppConfig,
    ) {
        if updated.eco.performance_mode != PerformanceMode::UltraLight {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            sh.last_active_perf_mode = updated.eco.performance_mode;
        }

        if updated.autostart != prev_cfg.autostart {
            sync_autostart_registry(updated.autostart);
        }

        let (_, raw_active) = self.get_displays_and_active();
        let eff_auto_changed =
            is_effective_taskbar_auto_hide(prev_cfg) != is_effective_taskbar_auto_hide(updated);
        if eff_auto_changed {
            let wa = raw_active.effective_work_area_dip(is_effective_taskbar_auto_hide(updated));
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.ensure_display_layout(
                &raw_active.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
            );
        }

        let current_cfg = self.get_config();
        let displays_payload = self.get_effective_displays_payload(&current_cfg);
        tray::update_menu(
            app,
            &current_cfg,
            &displays_payload.displays,
            &displays_payload.active_display,
        );
        if eff_auto_changed {
            let _ = app.emit(EV_DISPLAYS_CHANGED, &displays_payload);
        }
        let _ = app.emit(EV_CONFIG_CHANGED, &current_cfg);

        {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.set_eco_config(current_cfg.eco.clone());
        }

        if current_cfg.eco.studio_enabled != prev_cfg.eco.studio_enabled {
            self.sync_studio_windows_visibility(app, current_cfg.eco.studio_enabled);
        } else {
            let dock_changed = current_cfg.dock.enabled != prev_cfg.dock.enabled
                || current_cfg.dock.mode != prev_cfg.dock.mode;
            let taskbar_changed = current_cfg.taskbar != prev_cfg.taskbar;
            if dock_changed || taskbar_changed {
                self.sync_taskbar_config(false);
                self.sync_dock_window_lifecycle(app);
                if eff_auto_changed {
                    self.position_windows_for_display(app, &raw_active);
                }
            }
        }

        if current_cfg.island_mode != prev_cfg.island_mode {
            {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                if current_cfg.island_mode == IslandMode::Hidden {
                    sh.island_expanded = false;
                    sh.island_peeked = false;
                } else if current_cfg.island_mode == IslandMode::Always {
                    sh.island_peeked = false;
                }
            }
            self.sync_island_window_visibility(app);
            let _ = app.emit_to(
                "island",
                EV_ISLAND_AUTO_HIDE,
                self.get_island_auto_hide_state(),
            );
            self.sync_audio_stream_state(app, false);
        }

        self.sync_hit_test_state();

        if current_cfg.city != prev_cfg.city {
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app_clone.try_state::<Arc<AppState>>() {
                    state.refresh_weather(&app_clone, true).await;
                }
            });
        }
    }

    pub fn update_config_patch(&self, app: &AppHandle<Wry>, patch: serde_json::Value) -> AppConfig {
        let prev = self.get_config();
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_config_patch(patch)
        };
        self.apply_config_side_effects(app, &prev, &updated);
        self.get_config()
    }

    pub fn update_widget_position(
        &self,
        app: &AppHandle<Wry>,
        display_key: &str,
        widget_id: WidgetId,
        pos: WidgetPositionPatch,
    ) -> AppConfig {
        let (displays, active) = self.get_displays_and_active();
        let target = displays
            .iter()
            .find(|d| d.info.id.to_string() == display_key)
            .unwrap_or(&active);
        let cfg = self.get_config();
        let wa = target.effective_work_area_dip(is_effective_taskbar_auto_hide(&cfg));

        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_widget_position(
                display_key,
                widget_id,
                pos,
                Size {
                    width: wa.width,
                    height: wa.height,
                },
            )
        };
        let _ = app.emit(EV_CONFIG_CHANGED, &updated);
        updated
    }

    pub fn reset_layout(&self, app: &AppHandle<Wry>, preset: Option<LayoutPreset>) -> AppConfig {
        let (_, active) = self.get_displays_and_active();
        let cfg = self.get_config();
        let wa = active.effective_work_area_dip(is_effective_taskbar_auto_hide(&cfg));
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.reset_layout(
                &active.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
                preset,
            )
        };
        let _ = app.emit(EV_CONFIG_CHANGED, &updated);
        updated
    }

    pub fn apply_scene(&self, app: &AppHandle<Wry>, scene: BuiltinSceneId) -> AppConfig {
        let prev = self.get_config();
        let (_, active) = self.get_displays_and_active();
        let wa = active.effective_work_area_dip(is_effective_taskbar_auto_hide(&prev));
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.apply_scene(
                &active.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
                scene,
            )
        };
        self.apply_config_side_effects(app, &prev, &updated);
        let preset = get_scene_preset(scene);
        self.emit_toast(
            app,
            ToastKind::Scene,
            &format!("Chế độ {}", preset.name),
            Some(&preset.label_vi),
        );
        self.get_config()
    }

    pub fn restore_taskbar(&self, app: &AppHandle<Wry>) {
        let prev = self.get_config();
        self.taskbar.restore_original();
        {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            sh.taskbar_modified_in_session = false;
            sh.last_taskbar_sig.clear();
        }
        let default_tb = TaskbarConfig::default();
        let patch = json!({
            "taskbar": {
                "hybridAutoHide": default_tb.hybrid_auto_hide,
                "style": default_tb.style,
                "centerAlign": default_tb.center_align,
                "compactSearch": default_tb.compact_search,
            }
        });
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_config_patch(patch)
        };
        self.apply_config_side_effects(app, &prev, &updated);
        self.emit_toast(
            app,
            ToastKind::Taskbar,
            "Đã khôi phục Taskbar gốc",
            Some("Windows 11 mặc định"),
        );
    }

    pub fn toggle_studio(&self, app: &AppHandle<Wry>) -> bool {
        let prev = self.get_config();
        let next_enabled = !prev.eco.studio_enabled;
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_config_patch(json!({ "eco": { "studioEnabled": next_enabled } }))
        };
        self.apply_config_side_effects(app, &prev, &updated);
        if next_enabled {
            self.emit_toast(
                app,
                ToastKind::Studio,
                "Desktop Studio đã bật",
                Some("Ctrl+Alt+D để ẩn nhanh"),
            );
        } else {
            self.emit_toast(
                app,
                ToastKind::Studio,
                "Desktop Studio đã ẩn",
                Some("Ctrl+Alt+D để bật lại"),
            );
        }
        next_enabled
    }

    pub fn toggle_eco(&self, app: &AppHandle<Wry>) -> PerformanceMode {
        let prev = self.get_config();
        let current = prev.eco.performance_mode;
        let next_mode = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if current == PerformanceMode::UltraLight {
                sh.last_active_perf_mode
            } else {
                sh.last_active_perf_mode = current;
                PerformanceMode::UltraLight
            }
        };
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_config_patch(json!({ "eco": { "performanceMode": next_mode } }))
        };
        self.apply_config_side_effects(app, &prev, &updated);

        let (title, subtitle) = match next_mode {
            PerformanceMode::UltraLight => (
                "Siêu nhẹ (Eco) đã bật",
                "Canvas 0 FPS • Tiết kiệm pin tối đa",
            ),
            PerformanceMode::Epic => ("Chế độ Hoành tráng", "Khôi phục hiệu ứng Liquid Glass"),
            PerformanceMode::Balanced => ("Chế độ Cân bằng", "Khôi phục hiệu ứng Liquid Glass"),
        };
        self.emit_toast(app, ToastKind::Eco, title, Some(subtitle));
        next_mode
    }

    pub fn set_performance_mode_with_toast(&self, app: &AppHandle<Wry>, mode: PerformanceMode) {
        let _ = self.update_config_patch(app, json!({ "eco": { "performanceMode": mode } }));
        let label = match mode {
            PerformanceMode::Epic => "Chế độ Hoành tráng",
            PerformanceMode::Balanced => "Chế độ Cân bằng",
            PerformanceMode::UltraLight => "Siêu nhẹ (Eco)",
        };
        self.emit_toast(app, ToastKind::Eco, label, None);
    }

    pub fn toggle_dock(&self, app: &AppHandle<Wry>) {
        let next = !self.get_config().dock.enabled;
        let _ = self.update_config_patch(app, json!({ "dock": { "enabled": next } }));
    }

    pub fn peek_taskbar_with_toast(&self, app: &AppHandle<Wry>, duration_ms: i32) {
        self.system_controls.execute_control(
            SystemControlAction::PeekTaskbar,
            Some(duration_ms),
            Some(&self.taskbar),
        );
        self.emit_toast(
            app,
            ToastKind::Taskbar,
            "Đã hiện tạm Taskbar Windows (8 giây)",
            Some("Tự động ẩn lại sau 8 giây"),
        );
    }

    pub fn toggle_layout_lock(&self, app: &AppHandle<Wry>) {
        let next = !self.get_config().layout_locked;
        let _ = self.update_config_patch(app, json!({ "layoutLocked": next }));
    }

    pub fn set_theme_mode(&self, app: &AppHandle<Wry>, mode: ThemeMode) {
        let _ = self.update_config_patch(app, json!({ "themeMode": mode }));
    }

    pub fn set_island_mode(&self, app: &AppHandle<Wry>, mode: IslandMode) {
        let _ = self.update_config_patch(app, json!({ "islandMode": mode }));
    }

    pub fn toggle_autostart(&self, app: &AppHandle<Wry>) {
        let next = !self.get_config().autostart;
        let _ = self.update_config_patch(app, json!({ "autostart": next }));
    }

    pub fn switch_monitor(&self, app: &AppHandle<Wry>, display_id: i64) {
        let raw_displays = enumerate_displays();
        let Some(target) = raw_displays
            .iter()
            .find(|d| d.info.id == display_id)
            .cloned()
        else {
            return;
        };

        self.apply_display_change(app, &raw_displays, &target, true);
    }

    fn refresh_display_topology(&self, app: &AppHandle<Wry>) {
        if self.is_quitting() {
            return;
        }
        let (displays, active) = self.get_displays_and_active();
        self.apply_display_change(app, &displays, &active, false);
    }

    fn apply_display_change(
        &self,
        app: &AppHandle<Wry>,
        raw_displays: &[PhysicalDisplayInfo],
        target: &PhysicalDisplayInfo,
        explicit_selection: bool,
    ) {
        let latest_cfg = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            if explicit_selection && store.get_config().active_display_id != Some(target.info.id) {
                store.update_config_patch(json!({ "activeDisplayId": target.info.id }));
            }
            let wa =
                target.effective_work_area_dip(is_effective_taskbar_auto_hide(store.get_config()));
            store.ensure_display_layout(
                &target.info.id.to_string(),
                Size {
                    width: wa.width,
                    height: wa.height,
                },
            )
        };

        self.position_windows_for_display(app, target);

        let displays: Vec<DisplayInfo> = raw_displays
            .iter()
            .map(|d| d.with_effective_work_area(&latest_cfg))
            .collect();
        let active_display = target.with_effective_work_area(&latest_cfg);
        tray::update_menu(app, &latest_cfg, &displays, &active_display);
        let _ = app.emit(
            EV_DISPLAYS_CHANGED,
            &DisplaysChangedPayload {
                displays,
                active_display,
            },
        );
        let _ = app.emit(EV_CONFIG_CHANGED, &latest_cfg);

        self.keep_desktop_bottom();
    }

    fn keep_desktop_bottom(&self) {
        let desktop_hwnd = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .desktop_hwnd;
        if desktop_hwnd != 0 && self.get_config().eco.studio_enabled {
            self.pinner.keep_bottom(desktop_hwnd);
        }
    }

    pub fn open_control_center(&self, app: &AppHandle<Wry>) {
        if !self.get_config().eco.studio_enabled {
            let _ = self.toggle_studio(app);
        }
        {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            sh.island_expanded = true;
            sh.island_peeked = false;
        }
        self.sync_island_window_visibility(app);
        self.sync_audio_stream_state(app, false);
        if let Some(win) = app.get_webview_window("island") {
            let _ = win.set_always_on_top(true);
            let hwnd = Self::extract_hwnd(&win);
            if hwnd != 0 {
                self.pinner.strip_chrome(hwnd, true);
            }
        }
        self.sync_hit_test_state();
        let _ = app.emit_to("island", EV_OPEN_SETTINGS, ());
    }

    pub fn set_island_expanded(&self, app: &AppHandle<Wry>, expanded: bool, from_island: bool) {
        if expanded && !from_island {
            self.open_control_center(app);
            return;
        }
        let changed = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.island_expanded == expanded {
                false
            } else {
                sh.island_expanded = expanded;
                if !expanded {
                    sh.island_peeked = false;
                }
                true
            }
        };
        if !changed {
            return;
        }
        if !expanded {
            let _ = app.emit_to(
                "island",
                EV_ISLAND_AUTO_HIDE,
                self.get_island_auto_hide_state(),
            );
        }
        self.sync_island_window_visibility(app);
        self.sync_audio_stream_state(app, false);
        self.sync_hit_test_state();
    }

    pub fn set_dock_popover_open(&self, open: bool) {
        let should_peek = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.dock_popover_open == open {
                return;
            }
            sh.dock_popover_open = open;
            if open && !sh.fullscreen_active {
                let cfg = self.get_config();
                if Self::should_auto_hide_dock(&cfg, &sh) && !sh.dock_peeked {
                    sh.dock_peeked = true;
                    Some(true)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(peeked) = should_peek {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.set_dock_peeked(peeked);
        }
        self.sync_hit_test_state();
    }

    pub fn set_ignore_mouse(&self, window_kind: WindowKind, ignore: bool) {
        self.hit_test.set_ignore_mouse(window_kind, ignore);
    }

    pub fn set_focusable(&self, app: &AppHandle<Wry>, window_kind: WindowKind, focusable: bool) {
        let cfg = self.get_config();
        let top_most = match window_kind {
            WindowKind::Island => true,
            WindowKind::Dock => cfg.dock.mode != DockMode::Desktop,
            WindowKind::Desktop => false,
        };
        let label = match window_kind {
            WindowKind::Desktop => "desktop",
            WindowKind::Island => "island",
            WindowKind::Dock => "dock",
        };
        let Some(win) = app.get_webview_window(label) else {
            return;
        };
        let hwnd = Self::extract_hwnd(&win);
        let _ = win.set_focusable(focusable);
        if focusable {
            let _ = win.set_focus();
        } else if top_most {
            let _ = win.set_always_on_top(true);
        }
        if hwnd != 0 {
            self.pinner.set_focusable(hwnd, focusable, top_most);
            self.pinner.strip_chrome(hwnd, top_most);
            if !focusable && !top_most {
                self.pinner.keep_bottom(hwnd);
            }
            self.hit_test.reapply_click_through(window_kind);
        }
    }

    pub fn report_interactive_rects(
        &self,
        window: &WebviewWindow<Wry>,
        window_kind: WindowKind,
        rects: Vec<InteractiveRect>,
    ) {
        let dock_ready = window_kind == WindowKind::Dock && !rects.is_empty();
        self.hit_test.update_interactive_rects(window_kind, rects);
        if dock_ready {
            self.set_dock_ready(Self::extract_hwnd(window), true);
        }
    }

    fn set_dock_ready(&self, hwnd: isize, ready: bool) {
        if self.is_quitting() || hwnd == 0 {
            return;
        }
        let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
        if hwnd != sh.dock_hwnd || ready == sh.dock_ready {
            return;
        }
        sh.dock_ready = ready;
        drop(sh);
        self.sync_taskbar_config(false);
    }

    pub fn media_action(&self, action: MediaAction, position_sec: Option<f64>) {
        self.smtc
            .execute_command(action, position_sec.unwrap_or(0.0));
    }

    pub fn set_volume(&self, level: Option<f32>, mute: Option<bool>) {
        self.audio.set_volume(level, mute);
    }

    pub fn request_processes(&self) {
        self.telemetry.request_processes_top(5);
    }

    pub fn dock_action(&self, action: DockAction, payload: Option<DockActionPayload>) {
        let p = payload.unwrap_or_default();
        self.dock_tracker.execute_action(action, &p);
    }

    fn dock_previews_enabled(&self) -> bool {
        let fullscreen = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .fullscreen_active;
        if fullscreen || self.is_quitting() {
            return false;
        }
        let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        Self::should_dock_window_exist(store.get_config())
    }

    fn refresh_foreground_preview(&self) {
        if !self.dock_previews_enabled() {
            return;
        }
        let effective_mode = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_state()
            .effective_performance_mode;
        let refresh_interval =
            Duration::from_secs(if effective_mode == PerformanceMode::UltraLight {
                8
            } else {
                2
            });
        let foreground = self
            .snapshots
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dock_apps
            .running
            .iter()
            .find(|window| window.is_active && !window.is_minimized)
            .map(|window| (window.hwnd.clone(), window.pid));
        if let Some(key) =
            foreground.filter(|key| self.dock_previews.needs_refresh(key, refresh_interval))
        {
            if let Some(capture) = self.dock_previews.begin_capture(vec![key]) {
                tauri::async_runtime::spawn_blocking(move || capture.run());
            }
        }
    }

    pub fn dock_preview_targets(&self, hwnds: &[String]) -> Vec<(PreviewWindow, bool)> {
        if !self.dock_previews_enabled() {
            return vec![];
        }
        let snapshots = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
        snapshots
            .dock_apps
            .running
            .iter()
            .filter(|window| hwnds.contains(&window.hwnd))
            .map(|window| ((window.hwnd.clone(), window.pid), window.is_minimized))
            .collect()
    }

    pub fn request_dock_apps(&self) {
        self.dock_tracker.request_snapshot();
    }

    pub fn request_tray_icons(&self, refresh: bool) {
        self.tray_monitor.request_snapshot(refresh);
    }

    pub fn tray_icon_action(&self, app: &AppHandle<Wry>, payload: TrayIconActionPayload) {
        if self.is_quitting() {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<Arc<AppState>>();
            if !state.is_quitting() {
                state.tray_monitor.execute_action(&payload);
            }
        });
    }

    pub fn system_control(
        &self,
        app: &AppHandle<Wry>,
        action: SystemControlAction,
        value: Option<i32>,
    ) {
        if action == SystemControlAction::OpenTrayOverflow {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<Arc<AppState>>();
                if !state
                    .system_controls
                    .execute_control(action, value, Some(&state.taskbar))
                {
                    state.emit_toast(
                        &app,
                        ToastKind::Taskbar,
                        "Không mở được khay biểu tượng ẩn",
                        Some("Biểu tượng ẩn xuất hiện khi Windows có ứng dụng trong khay này."),
                    );
                }
            });
            return;
        }
        self.system_controls
            .execute_control(action, value, Some(&self.taskbar));
        if action == SystemControlAction::PeekTaskbar {
            self.emit_toast(
                app,
                ToastKind::Taskbar,
                "Đã hiện tạm Taskbar Windows (8 giây)",
                Some("Tự động ẩn lại sau 8 giây"),
            );
        }
    }

    pub fn request_system_status(&self) {
        self.system_controls.request_snapshot();
    }

    pub fn update_pomodoro(&self, app: &AppHandle<Wry>, state: PomodoroState) {
        let saved = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.save_pomodoro(state)
        };
        let _ = app.emit(EV_POMODORO_CHANGED, &saved);
    }

    pub async fn search_city(&self, query: &str) -> Vec<CityResult> {
        self.weather.search_city(query).await
    }

    pub async fn select_city(&self, app: &AppHandle<Wry>, city: CityTarget) {
        let updated = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.update_config_patch(json!({ "city": city }))
        };
        let displays_payload = self.get_effective_displays_payload(&updated);
        tray::update_menu(
            app,
            &updated,
            &displays_payload.displays,
            &displays_payload.active_display,
        );
        let _ = app.emit(EV_CONFIG_CHANGED, &updated);
        self.refresh_weather(app, true).await;
    }

    pub async fn refresh_weather(&self, app: &AppHandle<Wry>, force: bool) {
        let (city, version) = {
            let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            let city = store.get_config().city.clone();
            let version = self.weather_request_version.fetch_add(1, Ordering::AcqRel) + 1;
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            if snaps.weather_city.as_ref() != Some(&city) {
                snaps.weather_city = Some(city.clone());
                if snaps.weather.take().is_some() {
                    let _ = app.emit(EV_WEATHER_CHANGED, None::<WeatherState>);
                }
            }
            (city, version)
        };
        if let Some(weather) = self.weather.get_weather(&city, force).await {
            let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            if store.get_config().city != city
                || self.weather_request_version.load(Ordering::Acquire) != version
            {
                return;
            }
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.weather = Some(weather.clone());
            let _ = app.emit(EV_WEATHER_CHANGED, &weather);
        }
    }

    pub fn request_quit(&self, app: &AppHandle<Wry>) {
        self.shutdown();
        app.exit(0);
    }

    pub fn shutdown(&self) {
        if self.quitting.swap(true, Ordering::AcqRel) {
            return;
        }
        self.hit_test.shutdown();
        self.telemetry.shutdown();
        self.audio.shutdown();
        self.smtc.shutdown();
        self.dock_tracker.shutdown();
        self.tray_monitor.shutdown();
        self.system_controls.shutdown();
        self.pinner.shutdown();
        let was_modified = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let prev = sh.taskbar_modified_in_session;
            sh.taskbar_modified_in_session = false;
            prev
        };
        if was_modified {
            self.taskbar.restore_original();
        }
        self.taskbar.shutdown();
    }
}

#[cfg(windows)]
fn sync_autostart_registry(enabled: bool) {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((run_key, _)) = hkcu.create_subkey_with_flags(AUTOSTART_REG_PATH, KEY_WRITE) else {
        return;
    };
    if enabled {
        if let Ok(exe_path) = std::env::current_exe() {
            let cmd = format!("\"{}\"", exe_path.display());
            let _ = run_key.set_value(AUTOSTART_REG_VALUE, &cmd);
        }
    } else {
        let _ = run_key.delete_value(AUTOSTART_REG_VALUE);
    }
}

#[cfg(not(windows))]
fn sync_autostart_registry(_enabled: bool) {}

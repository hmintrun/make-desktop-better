use crate::displays::{
    enumerate_displays, is_effective_taskbar_auto_hide, select_active_display, PhysicalDisplayInfo,
};
use crate::hit_test::HitTestCoordinator;
use crate::tray;
use liquid_core::DockRunningWindow;
use liquid_core::{
    create_empty_dock_apps_snapshot, get_scene_preset, AppConfig, AudioSpectrumState,
    BuiltinSceneId, CityResult, CityTarget, ConfigStore, DisplayInfo, DisplayRect,
    DisplaysChangedPayload, DockAction, DockActionPayload, DockAppsSnapshot, DockMode, EcoManager,
    InitialStatePayload, InteractiveRect, IslandAutoHideState, IslandMode, LayoutPreset,
    LyricsService, MediaAction, MediaState, MediaStatus, PerformanceMode, PomodoroState,
    ProcessInfo, Size, SystemControlAction, SystemStatusState, TaskbarConfig, TaskbarStyle,
    TelemetryState, ThemeMode, ToastKind, ToastNotification, TrayIconActionPayload, TrayIconItem,
    WallpaperManager, WeatherService, WeatherState, WidgetId, WidgetPositionPatch, WindowKind,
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
pub const DOCK_HEIGHT: i32 = 368;
pub const DOCK_OBSTRUCTION_ZONE_WIDTH: i32 = 1120;
pub const DOCK_OBSTRUCTION_ZONE_HEIGHT: i32 = 76;

pub const WEATHER_REFRESH_INTERVAL: Duration = Duration::from_secs(15 * 60);
pub const FOREGROUND_PREVIEW_REFRESH_INTERVAL: Duration = Duration::from_secs(30);

#[cfg(windows)]
pub const WEBVIEW2_SHARED_BROWSER_ARGS: &str = "--process-per-site --renderer-process-limit=1 --enable-features=CalculateNativeWinOcclusion --disable-features=msSmartScreenProtection,Translate,BackForwardCache,MediaRouter,OptimizationHints,SpareRendererForSitePerProcess --js-flags=--max-old-space-size=128";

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
    last_desktop_telemetry: Option<TelemetryState>,
    last_island_telemetry: Option<TelemetryState>,
    last_dock_battery: Option<(f64, bool, bool)>,
    audio: Option<AudioSpectrumState>,
    weather: Option<WeatherState>,
    weather_city: Option<CityTarget>,
    dock_apps: DockAppsSnapshot,
    tray_icons: Vec<TrayIconItem>,
    system_status: Option<SystemStatusState>,
}

struct DisplayTopologyCache {
    displays: Vec<PhysicalDisplayInfo>,
    active: PhysicalDisplayInfo,
}

#[derive(Debug, Clone, Copy)]
struct ShellConfigFlags {
    studio_enabled: bool,
    island_mode: IslandMode,
    dock_enabled: bool,
    dock_mode: DockMode,
    hybrid_auto_hide: bool,
    horizon_audio_enabled: bool,
    desktop_spotify_visible: bool,
}

impl ShellConfigFlags {
    fn from_config(cfg: &AppConfig, active_display_id: i64) -> Self {
        Self {
            studio_enabled: cfg.eco.studio_enabled,
            island_mode: cfg.island_mode,
            dock_enabled: cfg.dock.enabled,
            dock_mode: cfg.dock.mode,
            hybrid_auto_hide: cfg.taskbar.hybrid_auto_hide,
            horizon_audio_enabled: cfg.horizon_audio.enabled,
            desktop_spotify_visible: is_desktop_widget_visible(
                cfg,
                active_display_id,
                WidgetId::Spotify,
            ),
        }
    }

    fn effective_taskbar_auto_hide(self) -> bool {
        self.studio_enabled
            && self.dock_enabled
            && self.dock_mode != DockMode::Hidden
            && self.hybrid_auto_hide
    }

    fn should_dock_window_exist(self) -> bool {
        self.studio_enabled && self.dock_enabled && self.dock_mode != DockMode::Hidden
    }

    fn should_auto_hide_island(self, sh: &ShellRuntime) -> bool {
        if !self.studio_enabled {
            return false;
        }
        self.island_mode == IslandMode::Edge
            || (self.island_mode == IslandMode::Smart && sh.island_obstructed)
    }

    fn is_island_hidden(self, sh: &ShellRuntime) -> bool {
        !self.studio_enabled
            || sh.fullscreen_active
            || (self.island_mode == IslandMode::Hidden && !sh.island_expanded)
    }

    fn is_island_non_interactive(self, sh: &ShellRuntime) -> bool {
        if self.is_island_hidden(sh) {
            return true;
        }
        self.should_auto_hide_island(sh) && !sh.island_expanded && !sh.island_peeked
    }

    fn is_island_visible_for_music(self, sh: &ShellRuntime) -> bool {
        if !self.studio_enabled || sh.fullscreen_active {
            return false;
        }
        if sh.island_expanded {
            return true;
        }
        if self.island_mode == IslandMode::Hidden {
            return false;
        }
        !self.is_island_non_interactive(sh)
    }

    fn should_auto_hide_dock(self, sh: &ShellRuntime) -> bool {
        if !self.should_dock_window_exist() {
            return false;
        }
        self.dock_mode == DockMode::Smart && (sh.dock_obstructed || sh.fullscreen_active)
    }

    fn is_dock_non_interactive(self, sh: &ShellRuntime) -> bool {
        if !self.should_dock_window_exist() || sh.fullscreen_active {
            return true;
        }
        if sh.dock_popover_open {
            return false;
        }
        if self.dock_mode == DockMode::Desktop && sh.dock_obstructed {
            return true;
        }
        if self.dock_mode == DockMode::Smart && sh.dock_obstructed && !sh.dock_peeked {
            return true;
        }
        false
    }
}

pub fn is_desktop_widget_visible(
    cfg: &AppConfig,
    active_display_id: i64,
    widget_id: WidgetId,
) -> bool {
    let key = active_display_id.to_string();
    cfg.layouts_by_display
        .get(&key)
        .and_then(|layout| layout.get(&widget_id))
        .is_none_or(|pos| pos.visible)
}

fn f64_differs(a: f64, b: f64, eps: f64) -> bool {
    match (a.is_finite(), b.is_finite()) {
        (true, true) => (a - b).abs() >= eps,
        (false, false) => false,
        _ => true,
    }
}

pub fn battery_fields_changed(prev: (f64, bool, bool), next: &TelemetryState) -> bool {
    f64_differs(prev.0, next.battery_percent, 0.05)
        || prev.1 != next.battery_charging
        || prev.2 != next.battery_ac_online
}

pub fn audio_dock_fields_changed(prev: Option<(f64, bool)>, next: &AudioSpectrumState) -> bool {
    prev.is_none_or(|(vol, muted)| f64_differs(vol, next.volume, 1e-4) || muted != next.muted)
}

pub fn telemetry_meaningfully_changed(prev: &TelemetryState, next: &TelemetryState) -> bool {
    f64_differs(prev.cpu_percent, next.cpu_percent, 0.1)
        || f64_differs(prev.cpu_clock_ghz, next.cpu_clock_ghz, 0.02)
        || f64_differs(prev.ram_used_gb, next.ram_used_gb, 0.02)
        || f64_differs(prev.ram_total_gb, next.ram_total_gb, 0.02)
        || f64_differs(prev.ram_percent, next.ram_percent, 0.1)
        || f64_differs(prev.gpu_percent, next.gpu_percent, 0.1)
        || f64_differs(prev.gpu_decode_percent, next.gpu_decode_percent, 0.1)
        || f64_differs(prev.gpu_mem_used_gb, next.gpu_mem_used_gb, 0.02)
        || f64_differs(prev.net_rx_bps, next.net_rx_bps, 256.0)
        || f64_differs(prev.net_tx_bps, next.net_tx_bps, 256.0)
        || battery_fields_changed(
            (
                prev.battery_percent,
                prev.battery_charging,
                prev.battery_ac_online,
            ),
            next,
        )
        || (prev.battery_life_sec < 0) != (next.battery_life_sec < 0)
        || (prev.battery_life_sec - next.battery_life_sec).abs() >= 30
        || prev.cpu_cores != next.cpu_cores
        || prev.cpu_threads != next.cpu_threads
        || prev.cpu_name != next.cpu_name
        || prev.gpu_name != next.gpu_name
        || prev.net_name != next.net_name
}

pub fn is_allowed_webview_navigation_for_mode(url: &url::Url, debug_mode: bool) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if matches!(url.scheme(), "http" | "https")
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none()
    {
        return true;
    }
    if url.scheme() == "tauri" && matches!(url.host_str(), Some("localhost") | None) {
        return true;
    }
    if debug_mode
        && matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
        && url.port() == Some(5173)
    {
        return true;
    }
    false
}

pub fn is_allowed_webview_navigation(url: &url::Url) -> bool {
    is_allowed_webview_navigation_for_mode(url, cfg!(debug_assertions))
}

pub fn select_background_preview_targets<F>(
    prev_fg: Option<&PreviewWindow>,
    current_fg: Option<&PreviewWindow>,
    running: &[DockRunningWindow],
    runtime_frozen: bool,
    effective_mode: PerformanceMode,
    needs_30s_refresh: F,
) -> Vec<PreviewWindow>
where
    F: Fn(&PreviewWindow) -> bool,
{
    let mut targets = Vec::new();

    if let Some(prev) = prev_fg {
        if Some(prev) != current_fg
            && running
                .iter()
                .any(|w| w.hwnd == prev.0 && w.pid == prev.1 && !w.is_minimized)
        {
            targets.push(prev.clone());
        }
    }

    if let Some(curr) = current_fg {
        if !runtime_frozen
            && effective_mode != PerformanceMode::UltraLight
            && needs_30s_refresh(curr)
            && !targets.contains(curr)
        {
            targets.push(curr.clone());
        }
    }

    targets
}

struct ShellRuntime {
    initialized: bool,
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

    was_desktop_active: bool,
    was_island_active: bool,

    audio_stream_enabled: bool,
    audio_disable_seq: u64,
    last_dock_audio: Option<(f64, bool)>,

    last_dock_tracking: Option<bool>,
    last_foreground_window: Option<PreviewWindow>,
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
            initialized: false,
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
            was_desktop_active: false,
            was_island_active: false,
            audio_stream_enabled: false,
            audio_disable_seq: 0,
            last_dock_audio: None,
            last_dock_tracking: None,
            last_foreground_window: None,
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
    app: AppHandle<Wry>,
    pub store: Mutex<ConfigStore>,
    pub eco: Mutex<EcoManager>,
    pub wallpaper: WallpaperManager,
    pub weather: Arc<WeatherService>,
    pub lyrics: Arc<LyricsService>,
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
    display_cache: Mutex<DisplayTopologyCache>,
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
        let lyrics = Arc::new(LyricsService::new());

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
                let _ = app_procs.emit_to("desktop", EV_PROCESSES_CHANGED, &procs);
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

        let initial_displays = enumerate_displays();
        let initial_active =
            select_active_display(&initial_displays, initial_cfg.active_display_id);

        Arc::new(Self {
            app,
            store: Mutex::new(store),
            eco: Mutex::new(eco),
            wallpaper,
            weather,
            lyrics,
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
            display_cache: Mutex::new(DisplayTopologyCache {
                displays: initial_displays,
                active: initial_active,
            }),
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

    fn get_config_flags(&self) -> ShellConfigFlags {
        let active_id = self
            .display_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .info
            .id;
        let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
        ShellConfigFlags::from_config(store.get_config(), active_id)
    }

    pub fn get_displays_and_active(&self) -> (Vec<PhysicalDisplayInfo>, PhysicalDisplayInfo) {
        let cache = self.display_cache.lock().unwrap_or_else(|e| e.into_inner());
        (cache.displays.clone(), cache.active.clone())
    }

    pub fn get_active_display(&self) -> PhysicalDisplayInfo {
        self.display_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .clone()
    }

    fn reselect_cached_active_display(&self, preferred_id: Option<i64>) -> PhysicalDisplayInfo {
        let mut cache = self.display_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.active = select_active_display(&cache.displays, preferred_id);
        cache.active.clone()
    }

    fn replace_cached_displays(
        &self,
        displays: Vec<PhysicalDisplayInfo>,
        preferred_id: Option<i64>,
    ) -> (Vec<PhysicalDisplayInfo>, PhysicalDisplayInfo) {
        let active = select_active_display(&displays, preferred_id);
        let mut cache = self.display_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.displays = displays.clone();
        cache.active = active.clone();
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
        let _ = app.emit_to("desktop", EV_TOAST_SHOW, &toast);
        let _ = app.emit_to("island", EV_TOAST_SHOW, &toast);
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

    fn push_wake_catch_up(&self, desktop_woke: bool, island_woke: bool) {
        if !desktop_woke && !island_woke {
            return;
        }
        let city = if desktop_woke {
            Some(
                self.store
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get_config()
                    .city
                    .clone(),
            )
        } else {
            None
        };

        let (media, telemetry, weather) = {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            let media = snaps.media.clone();
            let telemetry = snaps.telemetry.clone();
            if desktop_woke {
                snaps.last_desktop_telemetry = telemetry.clone();
            }
            if island_woke {
                snaps.last_island_telemetry = telemetry.clone();
            }
            let weather = city.and_then(|c| {
                snaps
                    .weather
                    .clone()
                    .filter(|_| snaps.weather_city.as_ref() == Some(&c))
            });
            (media, telemetry, weather)
        };

        if desktop_woke {
            if let Some(ref m) = media {
                let _ = self.app.emit_to("desktop", EV_MEDIA_CHANGED, m);
            }
            if let Some(ref t) = telemetry {
                let _ = self.app.emit_to("desktop", EV_TELEMETRY_CHANGED, t);
            }
            if let Some(ref w) = weather {
                let _ = self.app.emit_to("desktop", EV_WEATHER_CHANGED, w);
            }
        }
        if island_woke {
            if let Some(ref m) = media {
                let _ = self.app.emit_to("island", EV_MEDIA_CHANGED, m);
            }
            if let Some(ref t) = telemetry {
                let _ = self.app.emit_to("island", EV_TELEMETRY_CHANGED, t);
            }
        }
    }

    pub fn sync_hit_test_state(&self) {
        let flags = self.get_config_flags();
        let active_disp = self.get_active_display();
        let eff_auto = flags.effective_taskbar_auto_hide();
        self.hit_test.set_display_context(active_disp, eff_auto);

        let runtime_frozen = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_state()
            .frozen;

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
            desktop_woke,
            island_woke,
        ) = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let island_non_int = flags.is_island_non_interactive(&sh);
            let desktop_active = flags.studio_enabled && !runtime_frozen && !sh.fullscreen_active;
            let island_active = !island_non_int;

            let (d_woke, i_woke) = if sh.initialized {
                let dw = !sh.was_desktop_active && desktop_active;
                let iw = !sh.was_island_active && island_active;
                sh.was_desktop_active = desktop_active;
                sh.was_island_active = island_active;
                (dw, iw)
            } else {
                (false, false)
            };

            (
                flags.studio_enabled,
                sh.fullscreen_active,
                flags.should_auto_hide_island(&sh),
                sh.island_expanded,
                sh.island_peeked,
                island_non_int,
                flags.should_auto_hide_dock(&sh),
                sh.dock_popover_open,
                sh.dock_peeked,
                flags.is_dock_non_interactive(&sh),
                d_woke,
                i_woke,
            )
        };

        self.hit_test.set_window_policy(
            WindowKind::Desktop,
            !studio_enabled || fullscreen_active,
            false,
        );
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

        self.pinner.set_enabled(studio_enabled);
        self.smtc.set_paused(!studio_enabled || fullscreen_active);

        if desktop_woke || island_woke {
            self.push_wake_catch_up(desktop_woke, island_woke);
        }
    }

    pub fn initialize_and_launch(&self, app: &AppHandle<Wry>) {
        // Initialize wallpaper cache + watcher
        self.wallpaper.init();

        // Sync initial display layout & autostart
        let cfg = self.get_config();
        sync_autostart_registry(cfg.autostart);

        let raw_active = self.get_active_display();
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

        {
            let flags = self.get_config_flags();
            let runtime_frozen = self
                .eco
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_state()
                .frozen;
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            sh.was_desktop_active =
                flags.studio_enabled && !runtime_frozen && !sh.fullscreen_active;
            sh.was_island_active = !flags.is_island_non_interactive(&sh);
            sh.initialized = true;
        }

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

        // 3. Initial weather fetch + 15-minute refresh loop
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

        // 4. Display topology change check (updates cache only when monitor count/geometry changes)
        let mut previous_displays = self.get_displays_and_active().0;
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
                    previous_displays = displays.clone();
                    let app_for_display = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(state) = app_for_display.try_state::<Arc<AppState>>() {
                            state.refresh_display_topology(&app_for_display, displays);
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

    fn configure_shell_webview_builder<'a>(
        builder: WebviewWindowBuilder<'a, Wry, AppHandle<Wry>>,
        route_name: &str,
    ) -> WebviewWindowBuilder<'a, Wry, AppHandle<Wry>> {
        let builder = builder
            .title("")
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .skip_taskbar(true)
            .visible(false)
            .resizable(false)
            .focused(false)
            .on_navigation(is_allowed_webview_navigation)
            .initialization_script(Self::hash_init_script(route_name));
        #[cfg(windows)]
        let builder = builder.additional_browser_args(WEBVIEW2_SHARED_BROWSER_ARGS);
        builder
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
            let builder = Self::configure_shell_webview_builder(
                WebviewWindowBuilder::new(app, "desktop", Self::resolve_webview_url("desktop")),
                "desktop",
            )
            .inner_size(
                f64::from(wa_dip.width.max(320)),
                f64::from(wa_dip.height.max(240)),
            )
            .position(f64::from(wa_dip.x), f64::from(wa_dip.y));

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
                let app_desktop_events = app.clone();
                win.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Focused(false)) {
                        if let Some(state) = app_desktop_events.try_state::<Arc<AppState>>() {
                            state.keep_desktop_bottom();
                        }
                    }
                });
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
            let builder = Self::configure_shell_webview_builder(
                WebviewWindowBuilder::new(app, "island", Self::resolve_webview_url("island")),
                "island",
            )
            .inner_size(f64::from(ISLAND_WIDTH), f64::from(ISLAND_HEIGHT))
            .position(f64::from(island_x), f64::from(island_y))
            .always_on_top(true);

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
        let builder = Self::configure_shell_webview_builder(
            WebviewWindowBuilder::new(app, "dock", Self::resolve_webview_url("dock")),
            "dock",
        )
        .inner_size(f64::from(dip.width), f64::from(dip.height))
        .position(f64::from(dip.x), f64::from(dip.y))
        .always_on_top(top_most)
        .on_page_load(|window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                if let Some(state) = window.try_state::<Arc<AppState>>() {
                    state.set_dock_ready(Self::extract_hwnd(&window), false);
                }
            }
        });

        if let Ok(win) = builder.build() {
            let _ = win.set_focusable(false);
            let fullscreen_active = self
                .shell
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .fullscreen_active;
            if !fullscreen_active {
                if let Err(error) = win.show() {
                    eprintln!("Could not show Dock: {error}");
                    let _ = win.destroy();
                    return;
                }
            }
            let hwnd = Self::extract_hwnd(&win);
            {
                let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                sh.dock_hwnd = hwnd;
                sh.last_dock_audio = None;
            }
            {
                let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
                snaps.last_dock_battery = None;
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
        let flags = self.get_config_flags();
        let eff_auto = flags.effective_taskbar_auto_hide();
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
            let effective_desktop_hwnd = if flags.studio_enabled && !sh.fullscreen_active {
                sh.desktop_hwnd
            } else {
                0
            };
            (effective_desktop_hwnd, sh.island_hwnd, sh.dock_hwnd)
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
        let flags = self.get_config_flags();
        let (expanded, hwnd, fullscreen_active) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (sh.island_expanded, sh.island_hwnd, sh.fullscreen_active)
        };
        let should_show = flags.studio_enabled
            && !fullscreen_active
            && (flags.island_mode != IslandMode::Hidden || expanded);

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
        let active_disp = self.get_active_display();
        let fullscreen_active = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .fullscreen_active;

        if Self::should_dock_window_exist(&cfg) {
            if let Some(win) = app.get_webview_window("dock") {
                if !fullscreen_active && !win.is_visible().unwrap_or(false) {
                    let _ = win.show();
                } else if fullscreen_active && win.is_visible().unwrap_or(false) {
                    let _ = win.hide();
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
                sh.last_dock_audio = None;
                let prev = sh.dock_peeked;
                sh.dock_peeked = false;
                prev
            };
            {
                let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
                snaps.last_dock_battery = None;
            }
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
        let fullscreen_active = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .fullscreen_active;
        if studio_enabled {
            if !fullscreen_active {
                if let Some(win) = app.get_webview_window("desktop") {
                    let _ = win.show();
                    let hwnd = Self::extract_hwnd(&win);
                    if hwnd != 0 {
                        self.pinner.set_focusable(hwnd, false, false);
                        self.pinner.pin_desktop(hwnd);
                        self.hit_test.reapply_click_through(WindowKind::Desktop);
                    }
                }
            }
            self.sync_island_window_visibility(app);
            let active_disp = self.get_active_display();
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

    fn sync_fullscreen_windows(&self, app: &AppHandle<Wry>) {
        if self.is_quitting() {
            return;
        }
        let flags = self.get_config_flags();
        let (fullscreen_active, dock_hwnd) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (sh.fullscreen_active, sh.dock_hwnd)
        };
        let active_disp = self.get_active_display();

        if fullscreen_active {
            self.hit_test.force_click_through(WindowKind::Desktop, true);
            self.hit_test.force_click_through(WindowKind::Island, true);
            self.hit_test.force_click_through(WindowKind::Dock, true);
            for label in ["desktop", "island", "dock"] {
                if let Some(win) = app.get_webview_window(label) {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    }
                }
            }
            self.sync_workspace_zones(&active_disp);
        } else if flags.studio_enabled {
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
            self.sync_dock_window_lifecycle(app);
            self.position_windows_for_display(app, &active_disp);

            if dock_hwnd != 0 {
                let (telem_to_push, audio_to_push) = {
                    let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
                    let telem = snaps.telemetry.clone().filter(|t| {
                        snaps
                            .last_dock_battery
                            .is_none_or(|prev| battery_fields_changed(prev, t))
                    });
                    if let Some(ref t) = telem {
                        snaps.last_dock_battery =
                            Some((t.battery_percent, t.battery_charging, t.battery_ac_online));
                    }
                    (telem, snaps.audio.clone())
                };
                if let Some(ref t) = telem_to_push {
                    let _ = app.emit_to("dock", EV_TELEMETRY_CHANGED, t);
                }
                if let Some(ref a) = audio_to_push {
                    let should_emit_audio = {
                        let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
                        if audio_dock_fields_changed(sh.last_dock_audio, a) {
                            sh.last_dock_audio = Some((a.volume, a.muted));
                            true
                        } else {
                            false
                        }
                    };
                    if should_emit_audio {
                        let _ = app.emit_to("dock", EV_AUDIO_SPECTRUM, a);
                    }
                }
            }
        } else {
            self.sync_workspace_zones(&active_disp);
        }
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
        let flags = self.get_config_flags();
        let media_playing = self
            .snapshots
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .media
            .as_ref()
            .is_some_and(|m| m.status == MediaStatus::Playing);

        let island_visible = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            flags.is_island_visible_for_music(&sh)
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
        let flags = self.get_config_flags();
        let next_track = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let should_track = flags.should_dock_window_exist() && !sh.fullscreen_active;
            if !force && sh.last_dock_tracking == Some(should_track) {
                None
            } else {
                sh.last_dock_tracking = Some(should_track);
                if !should_track {
                    sh.last_foreground_window = None;
                }
                Some(should_track)
            }
        };
        if let Some(should_track) = next_track {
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
        let (island_changed, fullscreen_changed, dock_peeked_now) = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let mut i_changed = false;
            if sh.island_obstructed != ev.island_obstructed {
                sh.island_obstructed = ev.island_obstructed;
                if !ev.island_obstructed {
                    sh.island_peeked = false;
                }
                i_changed = true;
            }
            let fs_changed = sh.fullscreen_active != ev.fullscreen_active;
            sh.dock_obstructed = ev.dock_obstructed;
            sh.fullscreen_active = ev.fullscreen_active;
            if ev.fullscreen_active {
                sh.dock_popover_open = false;
                sh.dock_peeked = false;
                if sh.island_expanded || sh.island_peeked {
                    sh.island_expanded = false;
                    sh.island_peeked = false;
                    i_changed = true;
                }
            }
            if !ev.dock_obstructed && sh.dock_peeked && !sh.dock_popover_open {
                sh.dock_peeked = false;
            }
            (i_changed, fs_changed, sh.dock_peeked)
        };

        if fullscreen_changed {
            self.sync_dock_tracking(false);
            let app_for_fs = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(state) = app_for_fs.try_state::<Arc<AppState>>() {
                    state.sync_fullscreen_windows(&app_for_fs);
                }
            });
        }

        if island_changed {
            let _ = app.emit_to(
                "island",
                EV_ISLAND_AUTO_HIDE,
                self.get_island_auto_hide_state(),
            );
            self.sync_audio_stream_state(app, false);
        }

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

        let flags = self.get_config_flags();
        let runtime_frozen = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_state()
            .frozen;
        let (emit_desktop, emit_island) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let to_desktop = flags.studio_enabled && !runtime_frozen && !sh.fullscreen_active;
            let to_island = flags.studio_enabled && !flags.is_island_hidden(&sh);
            (to_desktop, to_island)
        };

        if emit_desktop {
            let _ = app.emit_to("desktop", EV_MEDIA_CHANGED, &media);
        }
        if emit_island {
            let _ = app.emit_to("island", EV_MEDIA_CHANGED, &media);
        }
        self.sync_audio_stream_state(app, false);
    }

    pub fn handle_telemetry(&self, app: &AppHandle<Wry>, telemetry: TelemetryState) {
        let runtime_frozen = {
            let mut eco = self.eco.lock().unwrap_or_else(|e| e.into_inner());
            let _ = eco.update_from_telemetry(&telemetry);
            eco.get_state().frozen
        };
        let flags = self.get_config_flags();
        let (desktop_allowed, island_allowed, dock_allowed) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (
                flags.studio_enabled && !runtime_frozen && !sh.fullscreen_active,
                !flags.is_island_non_interactive(&sh),
                sh.dock_hwnd != 0 && !sh.fullscreen_active,
            )
        };

        let (emit_desktop, emit_island, emit_dock) = {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.telemetry = Some(telemetry.clone());

            let do_desktop = desktop_allowed
                && snaps
                    .last_desktop_telemetry
                    .as_ref()
                    .is_none_or(|prev| telemetry_meaningfully_changed(prev, &telemetry));
            if do_desktop {
                snaps.last_desktop_telemetry = Some(telemetry.clone());
            }

            let do_island = island_allowed
                && snaps
                    .last_island_telemetry
                    .as_ref()
                    .is_none_or(|prev| telemetry_meaningfully_changed(prev, &telemetry));
            if do_island {
                snaps.last_island_telemetry = Some(telemetry.clone());
            }

            let do_dock = dock_allowed
                && snaps
                    .last_dock_battery
                    .is_none_or(|prev| battery_fields_changed(prev, &telemetry));
            if do_dock {
                snaps.last_dock_battery = Some((
                    telemetry.battery_percent,
                    telemetry.battery_charging,
                    telemetry.battery_ac_online,
                ));
            }

            (do_desktop, do_island, do_dock)
        };

        if emit_desktop {
            let _ = app.emit_to("desktop", EV_TELEMETRY_CHANGED, &telemetry);
        }
        if emit_island {
            let _ = app.emit_to("island", EV_TELEMETRY_CHANGED, &telemetry);
        }
        if emit_dock {
            let _ = app.emit_to("dock", EV_TELEMETRY_CHANGED, &telemetry);
        }
    }

    pub fn handle_audio(&self, app: &AppHandle<Wry>, audio: AudioSpectrumState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.audio = Some(audio.clone());
        }

        let flags = self.get_config_flags();
        let runtime_frozen = self
            .eco
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_state()
            .frozen;
        let (emit_desktop, emit_island, emit_dock) = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let to_desktop = flags.studio_enabled
                && !runtime_frozen
                && !sh.fullscreen_active
                && (flags.horizon_audio_enabled || flags.desktop_spotify_visible);
            let to_island = flags.is_island_visible_for_music(&sh);
            let to_dock = if sh.dock_hwnd != 0
                && !sh.fullscreen_active
                && audio_dock_fields_changed(sh.last_dock_audio, &audio)
            {
                sh.last_dock_audio = Some((audio.volume, audio.muted));
                true
            } else {
                false
            };
            (to_desktop, to_island, to_dock)
        };

        if emit_desktop {
            let _ = app.emit_to("desktop", EV_AUDIO_SPECTRUM, &audio);
        }
        if emit_island {
            let _ = app.emit_to("island", EV_AUDIO_SPECTRUM, &audio);
        }
        if emit_dock {
            let _ = app.emit_to("dock", EV_AUDIO_SPECTRUM, &audio);
        }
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

        let current_fg: Option<PreviewWindow> = snap
            .running
            .iter()
            .find(|window| window.is_active && !window.is_minimized)
            .map(|window| (window.hwnd.clone(), window.pid));

        let (prev_fg, dock_hwnd) = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            let prev = std::mem::replace(&mut sh.last_foreground_window, current_fg.clone());
            (prev, sh.dock_hwnd)
        };

        if self.dock_previews_enabled() {
            let eco_state = self
                .eco
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_state();
            let targets = select_background_preview_targets(
                prev_fg.as_ref(),
                current_fg.as_ref(),
                &snap.running,
                eco_state.frozen,
                eco_state.effective_performance_mode,
                |key| {
                    self.dock_previews
                        .needs_refresh(key, FOREGROUND_PREVIEW_REFRESH_INTERVAL)
                },
            );
            if !targets.is_empty() {
                if let Some(capture) = self.dock_previews.begin_capture(targets) {
                    tauri::async_runtime::spawn_blocking(move || capture.run());
                }
            }
        }

        if dock_hwnd != 0 {
            let _ = app.emit_to("dock", EV_DOCK_APPS_CHANGED, &snap);
        }
    }

    pub fn handle_tray_icons(&self, app: &AppHandle<Wry>, items: Vec<TrayIconItem>) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.tray_icons = items.clone();
        }
        let dock_hwnd = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dock_hwnd;
        if dock_hwnd != 0 {
            let _ = app.emit_to("dock", EV_TRAY_ICONS_CHANGED, &items);
        }
    }

    pub fn handle_system_status(&self, app: &AppHandle<Wry>, status: SystemStatusState) {
        {
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            snaps.system_status = Some(status.clone());
        }
        let dock_hwnd = self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dock_hwnd;
        if dock_hwnd != 0 {
            let _ = app.emit_to("dock", EV_SYSTEM_STATUS, &status);
        }
    }

    // ---- High-level actions shared by Commands, Tray, and Hotkeys ----

    pub fn get_initial_state(&self, window_label: &str) -> InitialStatePayload {
        let raw_active = self.get_active_display();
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

        let omit_dock_payloads = matches!(window_label, "desktop" | "island");
        let dock_apps = if omit_dock_payloads {
            create_empty_dock_apps_snapshot()
        } else {
            snaps.dock_apps.clone()
        };
        let tray_icons = if omit_dock_payloads {
            Vec::new()
        } else {
            snaps.tray_icons.clone()
        };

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
            dock_apps,
            tray_icons,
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

        let raw_active = if updated.active_display_id != prev_cfg.active_display_id {
            self.reselect_cached_active_display(updated.active_display_id)
        } else {
            self.get_active_display()
        };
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

        let _ = self.replace_cached_displays(raw_displays.clone(), Some(display_id));
        self.apply_display_change(app, &raw_displays, &target, true);
    }

    fn refresh_display_topology(
        &self,
        app: &AppHandle<Wry>,
        enumerated_displays: Vec<PhysicalDisplayInfo>,
    ) {
        if self.is_quitting() {
            return;
        }
        let preferred_id = self
            .store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_config()
            .active_display_id;
        let (displays, active) = self.replace_cached_displays(enumerated_displays, preferred_id);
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
        let studio_enabled = self.get_config_flags().studio_enabled;
        let (desktop_hwnd, fullscreen_active) = {
            let sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            (sh.desktop_hwnd, sh.fullscreen_active)
        };
        if desktop_hwnd != 0 && studio_enabled && !fullscreen_active {
            self.pinner.keep_bottom(desktop_hwnd);
        }
    }

    pub fn open_control_center(&self, app: &AppHandle<Wry>) {
        if !self.get_config_flags().studio_enabled {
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
        let flags = self.get_config_flags();
        let should_peek = {
            let mut sh = self.shell.lock().unwrap_or_else(|e| e.into_inner());
            if sh.dock_popover_open == open {
                return;
            }
            sh.dock_popover_open = open;
            if open && !sh.fullscreen_active && flags.should_auto_hide_dock(&sh) && !sh.dock_peeked
            {
                sh.dock_peeked = true;
                Some(true)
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
        if self.is_quitting() {
            return false;
        }
        let flags = self.get_config_flags();
        if !flags.should_dock_window_exist() {
            return false;
        }
        !self
            .shell
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .fullscreen_active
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

    pub fn update_pomodoro(&self, app: &AppHandle<Wry>, caller_label: &str, state: PomodoroState) {
        let saved = {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.save_pomodoro(state)
        };
        match caller_label {
            "desktop" => {
                let _ = app.emit_to("island", EV_POMODORO_CHANGED, &saved);
            }
            "island" => {
                let _ = app.emit_to("desktop", EV_POMODORO_CHANGED, &saved);
            }
            _ => {
                let _ = app.emit_to("desktop", EV_POMODORO_CHANGED, &saved);
                let _ = app.emit_to("island", EV_POMODORO_CHANGED, &saved);
            }
        }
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
        let is_desktop_ready = || {
            let flags = self.get_config_flags();
            let frozen = self
                .eco
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_state()
                .frozen;
            let fullscreen = self
                .shell
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .fullscreen_active;
            flags.studio_enabled && !frozen && !fullscreen
        };

        let (city, version, cleared_stale) = {
            let city = self
                .store
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_config()
                .city
                .clone();
            let version = self.weather_request_version.fetch_add(1, Ordering::AcqRel) + 1;
            let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
            let mut cleared = false;
            if snaps.weather_city.as_ref() != Some(&city) {
                snaps.weather_city = Some(city.clone());
                if snaps.weather.take().is_some() {
                    cleared = true;
                }
            }
            (city, version, cleared)
        };
        if cleared_stale && (force || is_desktop_ready()) {
            let _ = app.emit_to("desktop", EV_WEATHER_CHANGED, None::<WeatherState>);
        }
        if let Some(weather) = self.weather.get_weather(&city, force).await {
            let current_city = self
                .store
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_config()
                .city
                .clone();
            if current_city != city
                || self.weather_request_version.load(Ordering::Acquire) != version
            {
                return;
            }
            {
                let mut snaps = self.snapshots.lock().unwrap_or_else(|e| e.into_inner());
                snaps.weather = Some(weather.clone());
            }
            if force || is_desktop_ready() {
                let _ = app.emit_to("desktop", EV_WEATHER_CHANGED, &weather);
            }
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
        {
            let mut store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.flush_pomodoro();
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
    if cfg!(debug_assertions) {
        return;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use liquid_core::AudioCaptureMode;

    fn sample_telemetry() -> TelemetryState {
        TelemetryState {
            cpu_name: "Core Ultra 7".to_string(),
            cpu_cores: 16,
            cpu_threads: 22,
            cpu_percent: 18.4,
            cpu_clock_ghz: 3.20,
            ram_used_gb: 9.10,
            ram_total_gb: 32.0,
            ram_percent: 28.4,
            gpu_name: "RTX 4060".to_string(),
            gpu_percent: 12.0,
            gpu_decode_percent: 0.0,
            gpu_mem_used_gb: 1.40,
            net_name: "Wi-Fi".to_string(),
            net_rx_bps: 1024.0,
            net_tx_bps: 512.0,
            battery_percent: 84.0,
            battery_charging: false,
            battery_ac_online: false,
            battery_life_sec: 14_400,
            timestamp: 1_700_000_000_000,
        }
    }

    #[test]
    fn dock_height_accommodates_popover_shadows() {
        assert_eq!(DOCK_HEIGHT, 368);
    }

    #[test]
    fn webview_navigation_guard_restricts_origins_by_build_mode() {
        let tauri_http = url::Url::parse("http://tauri.localhost/index.html#/desktop").unwrap();
        let tauri_https = url::Url::parse("https://tauri.localhost/index.html#/dock").unwrap();
        let blank = url::Url::parse("about:blank").unwrap();
        let vite_local = url::Url::parse("http://127.0.0.1:5173/#/island").unwrap();
        let vite_host = url::Url::parse("http://localhost:5173/#/desktop").unwrap();
        let wrong_port = url::Url::parse("http://127.0.0.1:8080/").unwrap();
        let external = url::Url::parse("https://example.com/phish").unwrap();
        let spoof = url::Url::parse("http://tauri.localhost.evil.com/").unwrap();

        assert!(is_allowed_webview_navigation_for_mode(&tauri_http, false));
        assert!(is_allowed_webview_navigation_for_mode(&tauri_https, false));
        assert!(is_allowed_webview_navigation_for_mode(&blank, false));
        assert!(!is_allowed_webview_navigation_for_mode(&vite_local, false));
        assert!(!is_allowed_webview_navigation_for_mode(&vite_host, false));
        assert!(is_allowed_webview_navigation_for_mode(&vite_local, true));
        assert!(is_allowed_webview_navigation_for_mode(&vite_host, true));
        assert!(!is_allowed_webview_navigation_for_mode(&wrong_port, true));
        assert!(!is_allowed_webview_navigation_for_mode(&external, true));
        assert!(!is_allowed_webview_navigation_for_mode(&spoof, true));
    }

    #[test]
    fn telemetry_and_dock_deduplication_ignore_noise_and_catch_real_changes() {
        let base = sample_telemetry();
        let mut sub_threshold = base.clone();
        sub_threshold.timestamp += 2_000;
        sub_threshold.cpu_percent += 0.04;
        sub_threshold.net_rx_bps += 100.0;
        sub_threshold.battery_life_sec -= 10;
        assert!(!telemetry_meaningfully_changed(&base, &sub_threshold));
        assert!(!battery_fields_changed(
            (
                base.battery_percent,
                base.battery_charging,
                base.battery_ac_online
            ),
            &sub_threshold
        ));

        let mut cpu_spike = base.clone();
        cpu_spike.cpu_percent += 2.5;
        assert!(telemetry_meaningfully_changed(&base, &cpu_spike));
        assert!(!battery_fields_changed(
            (
                base.battery_percent,
                base.battery_charging,
                base.battery_ac_online
            ),
            &cpu_spike
        ));

        let mut plugged_in = base.clone();
        plugged_in.battery_ac_online = true;
        plugged_in.battery_charging = true;
        assert!(battery_fields_changed(
            (
                base.battery_percent,
                base.battery_charging,
                base.battery_ac_online
            ),
            &plugged_in
        ));

        let audio_a = AudioSpectrumState {
            bands: vec![0.2; 16],
            peak_l: 0.4,
            peak_r: 0.4,
            volume: 0.65,
            muted: false,
            mode: AudioCaptureMode::Loopback,
        };
        let mut audio_bands_only = audio_a.clone();
        audio_bands_only.bands = vec![0.9; 16];
        assert!(audio_dock_fields_changed(None, &audio_a));
        assert!(!audio_dock_fields_changed(
            Some((0.65, false)),
            &audio_bands_only
        ));

        let mut audio_muted = audio_bands_only;
        audio_muted.muted = true;
        assert!(audio_dock_fields_changed(Some((0.65, false)), &audio_muted));
    }

    #[test]
    fn foreground_preview_selection_captures_focus_departure_and_30s_active_refresh() {
        let win_a = DockRunningWindow {
            hwnd: "100".to_string(),
            pid: 10,
            process_name: "Code".to_string(),
            exe_path: "Code.exe".to_string(),
            title: "VS Code".to_string(),
            is_active: false,
            is_minimized: false,
            attention_token: None,
            icon_data_url: None,
        };
        let mut win_b = win_a.clone();
        win_b.hwnd = "200".to_string();
        win_b.pid = 20;
        win_b.is_active = true;

        let key_a: PreviewWindow = ("100".to_string(), 10);
        let key_b: PreviewWindow = ("200".to_string(), 20);
        let running = vec![win_a.clone(), win_b.clone()];

        // Focus moves A -> B, B recently captured -> captures A on departure only
        let targets = select_background_preview_targets(
            Some(&key_a),
            Some(&key_b),
            &running,
            false,
            PerformanceMode::Balanced,
            |_| false,
        );
        assert_eq!(targets, vec![key_a.clone()]);

        // Same foreground B (< 30s) -> zero captures
        let none = select_background_preview_targets(
            Some(&key_b),
            Some(&key_b),
            &running,
            false,
            PerformanceMode::Balanced,
            |_| false,
        );
        assert!(none.is_empty());

        // Same foreground B (>= 30s) in UltraLight or frozen -> zero captures
        assert!(select_background_preview_targets(
            Some(&key_b),
            Some(&key_b),
            &running,
            false,
            PerformanceMode::UltraLight,
            |_| true,
        )
        .is_empty());
        assert!(select_background_preview_targets(
            Some(&key_b),
            Some(&key_b),
            &running,
            true,
            PerformanceMode::Balanced,
            |_| true,
        )
        .is_empty());

        // Same foreground B (>= 30s) when active & Balanced -> captures B
        let stale_active = select_background_preview_targets(
            Some(&key_b),
            Some(&key_b),
            &running,
            false,
            PerformanceMode::Balanced,
            |_| true,
        );
        assert_eq!(stale_active, vec![key_b]);
    }

    #[test]
    fn shell_config_flags_respect_fullscreen_and_studio_visibility_rules() {
        let mut sh = ShellRuntime::new(PerformanceMode::Balanced);
        let flags = ShellConfigFlags {
            studio_enabled: true,
            island_mode: IslandMode::Smart,
            dock_enabled: true,
            dock_mode: DockMode::Smart,
            hybrid_auto_hide: true,
            horizon_audio_enabled: false,
            desktop_spotify_visible: true,
        };

        assert!(!flags.is_island_hidden(&sh));
        assert!(!flags.is_island_non_interactive(&sh));
        assert!(flags.is_island_visible_for_music(&sh));

        // Obstructed in Smart mode -> tucked (not hidden, so track-change media pulses still work,
        // while 60Hz audio & telemetry pause until peeked/expanded)
        sh.island_obstructed = true;
        assert!(!flags.is_island_hidden(&sh));
        assert!(flags.is_island_non_interactive(&sh));
        assert!(!flags.is_island_visible_for_music(&sh));

        // Edge peek wakes Island for music & interactivity
        sh.island_peeked = true;
        assert!(!flags.is_island_non_interactive(&sh));
        assert!(flags.is_island_visible_for_music(&sh));

        // Fullscreen hides & parks both Island and Dock
        sh.fullscreen_active = true;
        assert!(flags.is_island_hidden(&sh));
        assert!(flags.is_island_non_interactive(&sh));
        assert!(!flags.is_island_visible_for_music(&sh));
        assert!(flags.is_dock_non_interactive(&sh));
    }
}

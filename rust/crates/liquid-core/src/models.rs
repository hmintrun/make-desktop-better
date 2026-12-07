use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    #[default]
    Auto,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResolvedTheme {
    Light,
    #[default]
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IslandMode {
    #[default]
    Smart,
    Edge,
    Always,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IslandVisibilityState {
    Hidden,
    Tucked,
    #[default]
    Visible,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WidgetId {
    Spotify,
    Telemetry,
    ClockWeather,
    StudyFocus,
    HeroClock,
}

impl WidgetId {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Spotify => "spotify",
            Self::Telemetry => "telemetry",
            Self::ClockWeather => "clockWeather",
            Self::StudyFocus => "studyFocus",
            Self::HeroClock => "heroClock",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LayoutPreset {
    Bento,
    Corners,
    Study,
    #[default]
    Showcase,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub enum BuiltinSceneId {
    #[default]
    Showcase,
    Focus,
    Dev,
    Zen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SceneId {
    #[default]
    Showcase,
    Focus,
    Dev,
    Zen,
    Custom,
}

impl From<BuiltinSceneId> for SceneId {
    fn from(scene: BuiltinSceneId) -> Self {
        match scene {
            BuiltinSceneId::Showcase => Self::Showcase,
            BuiltinSceneId::Focus => Self::Focus,
            BuiltinSceneId::Dev => Self::Dev,
            BuiltinSceneId::Zen => Self::Zen,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PerformanceMode {
    Epic,
    #[default]
    Balanced,
    UltraLight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DockMode {
    #[default]
    Smart,
    Always,
    Desktop,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum DockIconStyle {
    #[default]
    #[serde(rename = "squircle-color")]
    SquircleColor,
    #[serde(rename = "crystal-mono")]
    CrystalMono,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HeroClockFont {
    #[default]
    Liquid,
    Editorial,
    Mono,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskbarStyle {
    #[default]
    Default,
    Clear,
    Acrylic,
    Blur,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PomodoroPhase {
    #[default]
    Focus,
    ShortBreak,
    LongBreak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SystemControlAction {
    SetBrightness,
    OpenSettings,
    OpenQuickSettings,
    OpenWifi,
    OpenBluetooth,
    OpenSound,
    OpenNotifications,
    OpenTrayOverflow,
    PeekTaskbar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CountdownAccent {
    #[default]
    Sky,
    Emerald,
    Amber,
    Rose,
    Violet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HorizonAudioStyle {
    #[default]
    Ribbon,
    Bars,
    Halo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToastKind {
    Scene,
    Eco,
    Studio,
    Taskbar,
    #[default]
    Info,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum MediaStatus {
    #[serde(rename = "Playing")]
    Playing,
    #[serde(rename = "Paused")]
    Paused,
    #[serde(rename = "Stopped")]
    Stopped,
    #[default]
    #[serde(rename = "Closed")]
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaAction {
    PlayPause,
    Next,
    Prev,
    Seek,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioCaptureMode {
    #[default]
    Loopback,
    Peak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WallpaperStyle {
    #[default]
    Fill,
    Fit,
    Stretch,
    Tile,
    Center,
}

impl WallpaperStyle {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Fill => "fill",
            Self::Fit => "fit",
            Self::Stretch => "stretch",
            Self::Tile => "tile",
            Self::Center => "center",
        }
    }

    pub fn parse_query(raw: &str) -> Self {
        match raw.trim() {
            "fit" => Self::Fit,
            "stretch" => Self::Stretch,
            "tile" => Self::Tile,
            "center" => Self::Center,
            _ => Self::Fill,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WindowKind {
    Desktop,
    Island,
    Dock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DockAction {
    Activate,
    Focus,
    Launch,
    Close,
    OpenStart,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatusState {
    pub wifi_enabled: bool,
    pub wifi_connected: bool,
    pub wifi_ssid: Option<String>,
    pub wifi_signal: i32,
    pub ethernet_connected: bool,
    pub bluetooth_supported: bool,
    pub bluetooth_enabled: bool,
    pub bluetooth_connected_count: u32,
    pub bluetooth_device_name: Option<String>,
    pub audio_device_name: Option<String>,
    pub brightness: i32,
    pub brightness_supported: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandAutoHideState {
    pub obstructed: bool,
    pub peeked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountdownItem {
    pub id: String,
    pub title: String,
    pub target_date: String,
    pub accent: CountdownAccent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeroClockConfig {
    pub font: HeroClockFont,
    pub show_seconds: bool,
    pub show_day_progress: bool,
    pub show_greeting: bool,
    pub countdowns: Vec<CountdownItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtmosphereConfig {
    pub enabled: bool,
    pub weather_particles: bool,
    pub ambient_aurora: bool,
    pub cursor_ripple: bool,
    pub intensity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HorizonAudioConfig {
    pub enabled: bool,
    pub style: HorizonAudioStyle,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockPinnedItem {
    pub id: String,
    pub name: String,
    pub target_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockRunningWindow {
    pub hwnd: String,
    pub pid: u32,
    pub process_name: String,
    pub exe_path: String,
    pub title: String,
    pub is_active: bool,
    pub is_minimized: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attention_token: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockAppsSnapshot {
    pub pinned: Vec<DockPinnedItem>,
    pub running: Vec<DockRunningWindow>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notifications: Vec<DockAppNotification>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockAppNotification {
    pub id: u32,
    pub app_id: String,
    pub app_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrayIconActionKind {
    LeftClick,
    DoubleClick,
    RightClick,
    MiddleClick,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayIconItem {
    pub id: String,
    pub hwnd: String,
    pub u_id: u32,
    pub pid: u32,
    pub process_name: String,
    pub exe_path: String,
    pub title: String,
    pub tooltip: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
    pub is_promoted: bool,
    pub is_native: bool,
    pub order: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayIconActionPayload {
    pub id: String,
    pub action: TrayIconActionKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_y: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockActionPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hwnd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exe_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub acknowledge_attention: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockConfig {
    pub enabled: bool,
    pub mode: DockMode,
    pub icon_style: DockIconStyle,
    pub magnification: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attention_bounce: Option<bool>,
    pub show_running_apps: bool,
    pub show_scene_switcher: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_windows: Option<bool>,
    pub pinned_items: Vec<DockPinnedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskbarConfig {
    pub hybrid_auto_hide: bool,
    pub style: TaskbarStyle,
    pub center_align: bool,
    pub compact_search: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcoConfig {
    pub performance_mode: PerformanceMode,
    pub pause_when_occluded: bool,
    pub pause_on_fullscreen: bool,
    pub auto_eco_on_battery: bool,
    pub battery_threshold_pct: i32,
    pub studio_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRuntimeState {
    pub desktop_occluded: bool,
    pub fullscreen_active: bool,
    pub dock_obstructed: bool,
    pub dock_peeked: bool,
    pub on_battery: bool,
    pub effective_performance_mode: PerformanceMode,
    pub frozen: bool,
    pub studio_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToastNotification {
    pub id: u64,
    pub kind: ToastKind,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    pub source_app: String,
    pub is_spotify: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub status: MediaStatus,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub thumbnail_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dominant_color_hex: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
    pub time_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_sec: Option<f64>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<LyricWord>>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsQuery {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub duration_sec: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsPayload {
    pub track_key: String,
    pub synced: bool,
    pub instrumental: bool,
    pub lines: Vec<LyricLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryState {
    pub cpu_name: String,
    pub cpu_cores: u32,
    pub cpu_threads: u32,
    pub cpu_percent: f64,
    pub cpu_clock_ghz: f64,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    pub ram_percent: f64,
    pub gpu_name: String,
    pub gpu_percent: f64,
    pub gpu_decode_percent: f64,
    pub gpu_mem_used_gb: f64,
    pub net_name: String,
    pub net_rx_bps: f64,
    pub net_tx_bps: f64,
    pub battery_percent: f64,
    pub battery_charging: bool,
    pub battery_ac_online: bool,
    pub battery_life_sec: i64,
    pub timestamp: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub cpu_percent: f64,
    pub ram_mb: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSpectrumState {
    pub bands: Vec<f64>,
    pub peak_l: f64,
    pub peak_r: f64,
    pub volume: f64,
    pub muted: bool,
    pub mode: AudioCaptureMode,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HourlyForecast {
    pub time_iso: String,
    pub temp_c: f64,
    pub weather_code: i32,
    pub is_day: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherState {
    pub city_name: String,
    pub country: String,
    pub temp_c: f64,
    pub feels_like_c: f64,
    pub humidity: f64,
    pub wind_kmh: f64,
    pub weather_code: i32,
    pub is_day: bool,
    pub hourly: Vec<HourlyForecast>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CityResult {
    pub name: String,
    pub country: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub admin1: Option<String>,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CityTarget {
    pub name: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub is_primary: bool,
    pub bounds: DisplayRect,
    pub work_area: DisplayRect,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaysChangedPayload {
    pub displays: Vec<DisplayInfo>,
    pub active_display: DisplayInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperInfo {
    pub url: String,
    pub style: WallpaperStyle,
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blurred_url_base: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPosition {
    pub x: i32,
    pub y: i32,
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<i32>,
}

impl WidgetPosition {
    pub const fn new(x: i32, y: i32, visible: bool) -> Self {
        Self {
            x,
            y,
            visible,
            width: None,
            height: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPositionPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
}

pub type WidgetLayout = BTreeMap<WidgetId, WidgetPosition>;
pub type LayoutsByDisplay = BTreeMap<String, WidgetLayout>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub text: String,
    pub done: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroDurations {
    pub focus_min: f64,
    pub short_break_min: f64,
    pub long_break_min: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroState {
    pub phase: PomodoroPhase,
    pub running: bool,
    pub remaining_sec: i32,
    pub total_sec: i32,
    pub completed_today: i32,
    pub completed_date: String,
    pub active_task_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub theme_mode: ThemeMode,
    pub island_mode: IslandMode,
    pub glass_blur: f64,
    pub glass_refraction: f64,
    pub glass_opacity: f64,
    pub layout_locked: bool,
    pub active_display_id: Option<i64>,
    pub autostart: bool,
    pub city: CityTarget,
    pub layouts_by_display: LayoutsByDisplay,
    pub todos: Vec<TodoItem>,
    pub pomodoro_durations: PomodoroDurations,
    pub active_scene: SceneId,
    pub hero_clock: HeroClockConfig,
    pub atmosphere: AtmosphereConfig,
    pub horizon_audio: HorizonAudioConfig,
    pub dock: DockConfig,
    pub taskbar: TaskbarConfig,
    pub eco: EcoConfig,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialStatePayload {
    pub config: AppConfig,
    pub displays: Vec<DisplayInfo>,
    pub active_display: DisplayInfo,
    pub wallpaper: Option<WallpaperInfo>,
    pub media: Option<MediaState>,
    pub telemetry: Option<TelemetryState>,
    pub audio: Option<AudioSpectrumState>,
    pub weather: Option<WeatherState>,
    pub pomodoro: PomodoroState,
    pub island_auto_hide: IslandAutoHideState,
    pub runtime: WorkspaceRuntimeState,
    pub dock_apps: DockAppsSnapshot,
    #[serde(default)]
    pub tray_icons: Vec<TrayIconItem>,
    #[serde(default)]
    pub system_status: Option<SystemStatusState>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAtmospherePreset {
    pub enabled: bool,
    pub weather_particles: bool,
    pub ambient_aurora: bool,
    pub cursor_ripple: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneHorizonAudioPreset {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<HorizonAudioStyle>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenePresetDefinition {
    pub id: BuiltinSceneId,
    pub name: String,
    pub label_vi: String,
    pub description: String,
    pub layout_preset: LayoutPreset,
    pub widgets: BTreeMap<WidgetId, bool>,
    pub atmosphere: SceneAtmospherePreset,
    pub horizon_audio: SceneHorizonAudioPreset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dock_mode: Option<DockMode>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_exact_enum_strings() {
        assert_eq!(json!(PerformanceMode::Epic), json!("epic"));
        assert_eq!(json!(PerformanceMode::Balanced), json!("balanced"));
        assert_eq!(json!(PerformanceMode::UltraLight), json!("ultraLight"));

        assert_eq!(json!(DockIconStyle::SquircleColor), json!("squircle-color"));
        assert_eq!(json!(DockIconStyle::CrystalMono), json!("crystal-mono"));

        assert_eq!(json!(MediaStatus::Playing), json!("Playing"));
        assert_eq!(json!(MediaStatus::Paused), json!("Paused"));
        assert_eq!(json!(MediaStatus::Stopped), json!("Stopped"));
        assert_eq!(json!(MediaStatus::Closed), json!("Closed"));

        assert_eq!(json!(WidgetId::ClockWeather), json!("clockWeather"));
        assert_eq!(json!(WidgetId::StudyFocus), json!("studyFocus"));
        assert_eq!(json!(WidgetId::HeroClock), json!("heroClock"));

        assert_eq!(
            json!(SystemControlAction::OpenQuickSettings),
            json!("openQuickSettings")
        );
        assert_eq!(
            json!(SystemControlAction::PeekTaskbar),
            json!("peekTaskbar")
        );
    }

    #[test]
    fn media_and_wallpaper_optional_fields_skip_when_none() {
        let media = MediaState {
            source_app: "Spotify.exe".to_string(),
            is_spotify: true,
            title: "Midnight City".to_string(),
            artist: "M83".to_string(),
            album: "Hurry Up, We're Dreaming".to_string(),
            status: MediaStatus::Playing,
            position_sec: 42.5,
            duration_sec: 243.0,
            thumbnail_base64: None,
            dominant_color_hex: None,
            updated_at: 1_700_000_000_000,
        };
        let v = serde_json::to_value(&media).unwrap();
        assert!(v.get("thumbnailBase64").unwrap().is_null());
        assert!(v.get("dominantColorHex").is_none());

        let mut media_with_color = media.clone();
        media_with_color.dominant_color_hex = Some("#6366f1".to_string());
        let v2 = serde_json::to_value(&media_with_color).unwrap();
        assert_eq!(v2["dominantColorHex"], json!("#6366f1"));

        let wp = WallpaperInfo {
            url: "http://liquid-asset.localhost/wallpaper/current?v=1".to_string(),
            style: WallpaperStyle::Fill,
            revision: 1,
            blurred_url_base: None,
        };
        let wp_val = serde_json::to_value(&wp).unwrap();
        assert!(wp_val.get("blurredUrlBase").is_none());

        let wp_with_blur = WallpaperInfo {
            blurred_url_base: Some(
                "http://liquid-asset.localhost/wallpaper/blurred?v=1".to_string(),
            ),
            ..wp
        };
        let wp_val2 = serde_json::to_value(&wp_with_blur).unwrap();
        assert_eq!(
            wp_val2["blurredUrlBase"],
            json!("http://liquid-asset.localhost/wallpaper/blurred?v=1")
        );
    }

    #[test]
    fn display_info_and_dock_payload_match_camel_case() {
        let display = DisplayInfo {
            id: 2_528_732_444_i64,
            label: "Màn hình 1".to_string(),
            is_primary: true,
            bounds: DisplayRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: DisplayRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
            scale_factor: 1.25,
        };
        let v = serde_json::to_value(&display).unwrap();
        assert_eq!(v["id"], json!(2_528_732_444_i64));
        assert_eq!(v["isPrimary"], json!(true));
        assert_eq!(v["workArea"]["height"], json!(1032));
        assert_eq!(v["scaleFactor"], json!(1.25));

        let payload: DockActionPayload = serde_json::from_value(json!({
            "hwnd": "131942",
            "exePath": "C:\\Windows\\explorer.exe"
        }))
        .unwrap();
        assert_eq!(payload.hwnd.as_deref(), Some("131942"));
        assert_eq!(
            payload.exe_path.as_deref(),
            Some("C:\\Windows\\explorer.exe")
        );
        assert_eq!(payload.args, None);
    }

    #[test]
    fn tray_icon_models_serialize_and_deserialize_camel_case() {
        let item = TrayIconItem {
            id: "12345:1".to_string(),
            hwnd: "12345".to_string(),
            u_id: 1,
            pid: 9876,
            process_name: "UniKeyNT".to_string(),
            exe_path: "C:\\Tools\\UniKeyNT.exe".to_string(),
            title: "UniKey".to_string(),
            tooltip: "Vietnamese (Telex)".to_string(),
            icon_data_url: Some("data:image/png;base64,AAAA".to_string()),
            is_promoted: false,
            is_native: true,
            order: 0,
        };
        let v = serde_json::to_value(&item).unwrap();
        assert_eq!(v["uId"], json!(1));
        assert_eq!(v["processName"], json!("UniKeyNT"));
        assert_eq!(v["exePath"], json!("C:\\Tools\\UniKeyNT.exe"));
        assert_eq!(v["iconDataUrl"], json!("data:image/png;base64,AAAA"));
        assert_eq!(v["isPromoted"], json!(false));
        assert_eq!(v["isNative"], json!(true));

        let parsed_action: TrayIconActionKind =
            serde_json::from_value(json!("rightClick")).unwrap();
        assert_eq!(parsed_action, TrayIconActionKind::RightClick);

        let action_payload: TrayIconActionPayload = serde_json::from_value(json!({
            "id": "12345:1",
            "action": "doubleClick",
            "screenX": 1450,
            "screenY": 990
        }))
        .unwrap();
        assert_eq!(action_payload.id, "12345:1");
        assert_eq!(action_payload.action, TrayIconActionKind::DoubleClick);
        assert_eq!(action_payload.screen_x, Some(1450));
        assert_eq!(action_payload.screen_y, Some(990));
    }
}

#![forbid(unsafe_code)]

pub mod eco;
pub mod lyrics;
pub mod models;
pub mod store;
pub mod wallpaper;
pub mod weather;

pub use eco::{
    resolve_eco_state, EcoManager, EcoRuntimeSnapshot, EcoSignals, EcoTelemetryPolicy,
    ResolvedEcoState, WorkspaceVisibilitySignals,
};
pub use lyrics::{build_track_key, clean_track_metadata, parse_lrc, LyricsService};
pub use models::*;
pub use store::{
    clamp_position, compute_default_layout, create_default_config, create_default_countdowns,
    create_default_countdowns_at, create_empty_dock_apps_snapshot, create_initial_pomodoro_state,
    create_initial_runtime_state, format_local_date, get_day_progress_percent, get_days_until,
    get_default_layout, get_display_ui_scale, get_island_ui_scale, get_local_date_string,
    get_scaled_widget_dimensions, get_scene_preset, js_round, rescale_layout,
    resolve_island_visibility_state, scene_presets, snap_to_grid, widget_dimensions,
    write_json_atomic, ConfigStore, SCENE_PRESETS, WIDGET_IDS,
};
pub use wallpaper::{
    clear_preblurred_wallpaper_cache, extract_dominant_color, extract_dominant_color_from_data_url,
    extract_dominant_color_hex, generate_preblurred_jpeg, map_wallpaper_style, sniff_mime_type,
    CachedWallpaper, DominantColor, HslColor, WallpaperManager, FALLBACK_DOMINANT_COLOR_HEX,
};
pub use weather::WeatherService;

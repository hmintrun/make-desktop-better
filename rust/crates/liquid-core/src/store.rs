use crate::models::{
    AppConfig, AtmosphereConfig, BuiltinSceneId, CityTarget, CountdownAccent, CountdownItem,
    DockAppsSnapshot, DockConfig, DockIconStyle, DockMode, DockPinnedItem, EcoConfig,
    HeroClockConfig, HeroClockFont, HorizonAudioConfig, HorizonAudioStyle, IslandMode,
    IslandVisibilityState, LayoutPreset, LayoutsByDisplay, PerformanceMode, Point,
    PomodoroDurations, PomodoroPhase, PomodoroState, SceneAtmospherePreset,
    SceneHorizonAudioPreset, SceneId, ScenePresetDefinition, Size, TaskbarConfig, TaskbarStyle,
    ThemeMode, TodoItem, WidgetId, WidgetLayout, WidgetPosition, WidgetPositionPatch,
    WorkspaceRuntimeState,
};
use jiff::{civil::Date, Span, ZonedDateTime};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

pub const WIDGET_IDS: [WidgetId; 5] = [
    WidgetId::Spotify,
    WidgetId::Telemetry,
    WidgetId::ClockWeather,
    WidgetId::StudyFocus,
    WidgetId::HeroClock,
];

const LEGACY_WIDGET_IDS: [WidgetId; 4] = [
    WidgetId::Spotify,
    WidgetId::Telemetry,
    WidgetId::ClockWeather,
    WidgetId::StudyFocus,
];

pub static SCENE_PRESETS: LazyLock<BTreeMap<BuiltinSceneId, ScenePresetDefinition>> =
    LazyLock::new(build_scene_presets);

fn build_widget_visibility(
    hero_clock: bool,
    spotify: bool,
    telemetry: bool,
    clock_weather: bool,
    study_focus: bool,
) -> BTreeMap<WidgetId, bool> {
    let mut map = BTreeMap::new();
    map.insert(WidgetId::HeroClock, hero_clock);
    map.insert(WidgetId::Spotify, spotify);
    map.insert(WidgetId::Telemetry, telemetry);
    map.insert(WidgetId::ClockWeather, clock_weather);
    map.insert(WidgetId::StudyFocus, study_focus);
    map
}

fn build_scene_presets() -> BTreeMap<BuiltinSceneId, ScenePresetDefinition> {
    let mut presets = BTreeMap::new();

    presets.insert(
        BuiltinSceneId::Showcase,
        ScenePresetDefinition {
            id: BuiltinSceneId::Showcase,
            name: "Showcase".to_string(),
            label_vi: "Trưng bày".to_string(),
            description:
                "Full Liquid Glass Symmetric Wing layout with Living Atmosphere & Horizon Audio"
                    .to_string(),
            layout_preset: LayoutPreset::Showcase,
            widgets: build_widget_visibility(true, true, true, true, true),
            atmosphere: SceneAtmospherePreset {
                enabled: true,
                weather_particles: true,
                ambient_aurora: true,
                cursor_ripple: true,
            },
            horizon_audio: SceneHorizonAudioPreset {
                enabled: true,
                style: Some(HorizonAudioStyle::Ribbon),
            },
            dock_mode: Some(DockMode::Smart),
        },
    );

    presets.insert(
        BuiltinSceneId::Focus,
        ScenePresetDefinition {
            id: BuiltinSceneId::Focus,
            name: "Focus".to_string(),
            label_vi: "Tập trung".to_string(),
            description: "Calm study workspace with Hero Clock, Pomodoro Focus & Spotify"
                .to_string(),
            layout_preset: LayoutPreset::Showcase,
            widgets: build_widget_visibility(true, true, false, false, true),
            atmosphere: SceneAtmospherePreset {
                enabled: true,
                weather_particles: false,
                ambient_aurora: true,
                cursor_ripple: false,
            },
            horizon_audio: SceneHorizonAudioPreset {
                enabled: false,
                style: None,
            },
            dock_mode: Some(DockMode::Smart),
        },
    );

    presets.insert(
        BuiltinSceneId::Dev,
        ScenePresetDefinition {
            id: BuiltinSceneId::Dev,
            name: "Dev".to_string(),
            label_vi: "Lập trình".to_string(),
            description:
                "Tactical developer telemetry, tasks & media with lightweight zero-canvas canvas budget"
                    .to_string(),
            layout_preset: LayoutPreset::Bento,
            widgets: build_widget_visibility(false, true, true, true, true),
            atmosphere: SceneAtmospherePreset {
                enabled: false,
                weather_particles: false,
                ambient_aurora: false,
                cursor_ripple: false,
            },
            horizon_audio: SceneHorizonAudioPreset {
                enabled: false,
                style: None,
            },
            dock_mode: Some(DockMode::Smart),
        },
    );

    presets.insert(
        BuiltinSceneId::Zen,
        ScenePresetDefinition {
            id: BuiltinSceneId::Zen,
            name: "Zen".to_string(),
            label_vi: "Tối giản".to_string(),
            description: "Minimalist Hero Clock over Living Atmosphere & ambient halo audio"
                .to_string(),
            layout_preset: LayoutPreset::Showcase,
            widgets: build_widget_visibility(true, false, false, false, false),
            atmosphere: SceneAtmospherePreset {
                enabled: true,
                weather_particles: true,
                ambient_aurora: true,
                cursor_ripple: true,
            },
            horizon_audio: SceneHorizonAudioPreset {
                enabled: true,
                style: Some(HorizonAudioStyle::Halo),
            },
            dock_mode: Some(DockMode::Desktop),
        },
    );

    presets
}

pub fn scene_presets() -> &'static BTreeMap<BuiltinSceneId, ScenePresetDefinition> {
    &SCENE_PRESETS
}

pub fn get_scene_preset(scene: BuiltinSceneId) -> ScenePresetDefinition {
    SCENE_PRESETS.get(&scene).cloned().unwrap_or_else(|| {
        build_scene_presets()
            .remove(&scene)
            .unwrap_or_else(default_showcase_preset)
    })
}

fn default_showcase_preset() -> ScenePresetDefinition {
    ScenePresetDefinition {
        id: BuiltinSceneId::Showcase,
        name: "Showcase".to_string(),
        label_vi: "Trưng bày".to_string(),
        description:
            "Full Liquid Glass Symmetric Wing layout with Living Atmosphere & Horizon Audio"
                .to_string(),
        layout_preset: LayoutPreset::Showcase,
        widgets: build_widget_visibility(true, true, true, true, true),
        atmosphere: SceneAtmospherePreset {
            enabled: true,
            weather_particles: true,
            ambient_aurora: true,
            cursor_ripple: true,
        },
        horizon_audio: SceneHorizonAudioPreset {
            enabled: true,
            style: Some(HorizonAudioStyle::Ribbon),
        },
        dock_mode: Some(DockMode::Smart),
    }
}

/// ECMA-262 `Math.round` semantics (rounds `.5` toward `+Infinity`).
pub fn js_round(v: f64) -> f64 {
    if !v.is_finite() || v == 0.0 {
        return 0.0;
    }
    let f = v.floor();
    if v - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn js_round_i32(v: f64) -> i32 {
    js_round(v) as i32
}

fn clamp_f64(value: f64, min: f64, max: f64) -> f64 {
    if !value.is_finite() {
        return min;
    }
    if max < min {
        min
    } else {
        value.clamp(min, max)
    }
}

/// Truncates a string to at most `max_utf16_units` UTF-16 code units without splitting surrogates
/// or panicking on multi-byte UTF-8 boundaries (matching JavaScript `str.slice(0, max)` on BMP/UTF-16 text).
fn truncate_utf16(s: &str, max_utf16_units: usize) -> String {
    let mut used = 0_usize;
    let mut out = String::with_capacity(s.len().min(max_utf16_units * 3));
    for ch in s.chars() {
        let len16 = ch.len_utf16();
        if used + len16 > max_utf16_units {
            break;
        }
        used += len16;
        out.push(ch);
    }
    out
}

pub const fn widget_dimensions(id: WidgetId) -> Size {
    match id {
        WidgetId::Spotify => Size {
            width: 348,
            height: 224,
        },
        WidgetId::Telemetry => Size {
            width: 348,
            height: 262,
        },
        WidgetId::ClockWeather => Size {
            width: 348,
            height: 224,
        },
        WidgetId::StudyFocus => Size {
            width: 348,
            height: 262,
        },
        WidgetId::HeroClock => Size {
            width: 500,
            height: 192,
        },
    }
}

pub fn resolve_island_visibility_state(
    island_mode: Option<IslandMode>,
    obstructed: bool,
    peeked: bool,
    expanded: bool,
) -> IslandVisibilityState {
    let mode = island_mode.unwrap_or(IslandMode::Smart);
    if mode == IslandMode::Hidden && !expanded {
        return IslandVisibilityState::Hidden;
    }
    if expanded {
        return IslandVisibilityState::Visible;
    }
    let wants_auto_hide = mode == IslandMode::Edge || (mode == IslandMode::Smart && obstructed);
    if wants_auto_hide && !peeked {
        return IslandVisibilityState::Tucked;
    }
    IslandVisibilityState::Visible
}

pub fn get_display_ui_scale(width: f64, height: f64) -> f64 {
    let safe_w = js_round(width).max(800.0);
    let safe_h = js_round(height).max(600.0);
    let raw = (safe_w / 1660.0).min(safe_h / 940.0);
    if raw >= 0.96 {
        return 1.0;
    }
    js_round(raw.clamp(0.74, 1.0) * 100.0) / 100.0
}

pub fn get_island_ui_scale(width: f64, height: f64) -> f64 {
    let safe_w = js_round(width).max(800.0);
    let safe_h = js_round(height).max(600.0);
    let raw = (safe_w / 1500.0).min(safe_h / 880.0);
    if raw >= 0.97 {
        return 1.0;
    }
    js_round(raw.clamp(0.84, 1.0) * 100.0) / 100.0
}

pub fn get_scaled_widget_dimensions(id: WidgetId, scale: f64) -> Size {
    let base = widget_dimensions(id);
    let s = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    Size {
        width: js_round_i32(f64::from(base.width) * s),
        height: js_round_i32(f64::from(base.height) * s),
    }
}

fn snap_coord(value: f64, step: i32) -> i32 {
    let s = if step > 1 { f64::from(step) } else { 1.0 };
    js_round_i32(js_round(value / s) * s)
}

pub fn snap_to_grid(pos: Point, grid_size: i32) -> Point {
    let step = if grid_size > 1 { grid_size } else { 1 };
    Point {
        x: snap_coord(f64::from(pos.x), step),
        y: snap_coord(f64::from(pos.y), step),
    }
}

pub fn clamp_position(pos: Point, widget_size: Size, work_area: Size, padding: i32) -> Point {
    let pad = padding.max(0);
    let max_x = pad.max(work_area.width - widget_size.width - pad);
    let max_y = pad.max(work_area.height - widget_size.height - pad);
    Point {
        x: pos.x.clamp(pad, max_x),
        y: pos.y.clamp(pad, max_y),
    }
}

const WIDGET_PADDING: i32 = 16;

fn widget_extent_limit(extent: i32) -> i32 {
    (extent - 2 * WIDGET_PADDING).max(1)
}

fn clamp_widget(id: WidgetId, widget: WidgetPosition, work_area: Size) -> WidgetPosition {
    let scale = get_display_ui_scale(f64::from(work_area.width), f64::from(work_area.height));
    let defaults = get_scaled_widget_dimensions(id, scale);
    let dim = Size {
        width: widget
            .width
            .unwrap_or(defaults.width)
            .clamp(1, widget_extent_limit(work_area.width)),
        height: widget
            .height
            .unwrap_or(defaults.height)
            .clamp(1, widget_extent_limit(work_area.height)),
    };
    let clamped = clamp_position(
        Point {
            x: widget.x,
            y: widget.y,
        },
        dim,
        work_area,
        WIDGET_PADDING,
    );
    WidgetPosition {
        x: clamped.x,
        y: clamped.y,
        ..widget
    }
}

/// Computes balanced, symmetric non-overlapping default widget layouts tailored for both
/// 27" desktop monitors (1920x1080) and compact 14" laptop displays (1280x800 / 1280x752).
pub fn compute_default_layout(
    work_width: i32,
    work_height: i32,
    preset: LayoutPreset,
) -> WidgetLayout {
    let safe_w = work_width.max(800);
    let safe_h = work_height.max(600);
    let scale = get_display_ui_scale(f64::from(safe_w), f64::from(safe_h));

    let spotify_size = get_scaled_widget_dimensions(WidgetId::Spotify, scale);
    let telemetry_size = get_scaled_widget_dimensions(WidgetId::Telemetry, scale);
    let clock_size = get_scaled_widget_dimensions(WidgetId::ClockWeather, scale);
    let study_size = get_scaled_widget_dimensions(WidgetId::StudyFocus, scale);
    let hero_size = get_scaled_widget_dimensions(WidgetId::HeroClock, scale);

    let side_margin = if safe_w >= 1600 {
        80
    } else {
        32.max(snap_coord(js_round(f64::from(safe_w) * 0.05), 16))
    };
    let mut left_col_x = if safe_w >= 1600 { 112 } else { side_margin };
    let mut right_col_x = safe_w - clock_size.width - left_col_x;

    if right_col_x < left_col_x + spotify_size.width + 24 {
        left_col_x = 16;
        right_col_x =
            (left_col_x + spotify_size.width + 24).max(safe_w - clock_size.width - left_col_x);
    }

    let gap = 14.max(js_round_i32(24.0 * scale));
    let top_y = snap_coord(
        f64::from(56.max(js_round_i32(f64::from(safe_h) * 0.088))),
        16,
    );
    let row2_y = snap_coord(f64::from(top_y + spotify_size.height + gap), 16);
    let hero_center_x = js_round_i32(f64::from(safe_w - hero_size.width) / 2.0);
    let hero_top_y = js_round_i32(64.0 + 8.0 * scale);

    let mut raw = BTreeMap::new();

    match preset {
        LayoutPreset::Showcase => {
            let showcase_side_margin = if safe_w >= 1600 {
                80
            } else {
                24.max(snap_coord(js_round(f64::from(safe_w) * 0.032), 16))
            };
            let mut wing_left_x = if safe_w >= 1600 {
                96
            } else {
                showcase_side_margin
            };
            let mut wing_right_x = safe_w - clock_size.width - wing_left_x;

            if wing_left_x + spotify_size.width + 16 > hero_center_x {
                wing_left_x = 16;
                wing_right_x = safe_w - clock_size.width - wing_left_x;
            }

            let showcase_hero_top_y = if safe_h <= 840 { 52 } else { hero_top_y };
            let bottom_safe = if safe_h <= 840 {
                js_round_i32(88.0 * scale)
            } else {
                js_round_i32(96.0 * scale)
            };
            let wing_gap = 14.max(js_round_i32(22.0 * scale));
            let left_stack_h = spotify_size.height + wing_gap + telemetry_size.height;
            let right_stack_h = clock_size.height + wing_gap + study_size.height;
            let max_stack_h = left_stack_h.max(right_stack_h);
            let max_wing_top_y = 16.max(safe_h - bottom_safe - max_stack_h);
            let desired_wing_top_y = snap_coord(
                f64::from(88.max(js_round_i32(f64::from(safe_h) * 0.16))),
                16,
            );
            let mut wing_top_y = desired_wing_top_y.min(max_wing_top_y);

            let horizontal_collision = wing_left_x + spotify_size.width + 8 > hero_center_x
                || hero_center_x + hero_size.width + 8 > wing_right_x;
            if horizontal_collision {
                let collision_max_top_y = 16.max(safe_h - 16 - max_stack_h);
                wing_top_y =
                    collision_max_top_y.min(showcase_hero_top_y + hero_size.height + wing_gap);
            }

            let effective_bottom_safe = if horizontal_collision {
                16
            } else {
                bottom_safe
            };
            let wing_row2_y =
                (safe_h - effective_bottom_safe - telemetry_size.height.max(study_size.height))
                    .min(snap_coord(
                        f64::from(wing_top_y + spotify_size.height + wing_gap),
                        16,
                    ));

            raw.insert(
                WidgetId::HeroClock,
                WidgetPosition::new(hero_center_x, showcase_hero_top_y, true),
            );
            raw.insert(
                WidgetId::Spotify,
                WidgetPosition::new(wing_left_x, wing_top_y, true),
            );
            raw.insert(
                WidgetId::Telemetry,
                WidgetPosition::new(wing_left_x, wing_row2_y, true),
            );
            raw.insert(
                WidgetId::ClockWeather,
                WidgetPosition::new(wing_right_x, wing_top_y, true),
            );
            raw.insert(
                WidgetId::StudyFocus,
                WidgetPosition::new(wing_right_x, wing_row2_y, true),
            );
        }
        LayoutPreset::Corners => {
            let mut corner_top_y = snap_coord(
                f64::from(48.max(js_round_i32(f64::from(safe_h) * 0.075))),
                16,
            );
            if left_col_x + telemetry_size.width + 8 > hero_center_x {
                corner_top_y = hero_top_y + hero_size.height + gap;
            }
            let bottom_margin = 24.max(js_round_i32(48.0 * scale));
            let spotify_bottom_y = safe_h - spotify_size.height - bottom_margin;
            let study_bottom_y = safe_h - study_size.height - bottom_margin;

            raw.insert(
                WidgetId::Telemetry,
                WidgetPosition::new(left_col_x, corner_top_y, true),
            );
            raw.insert(
                WidgetId::Spotify,
                WidgetPosition::new(left_col_x, spotify_bottom_y, true),
            );
            raw.insert(
                WidgetId::ClockWeather,
                WidgetPosition::new(right_col_x, corner_top_y, true),
            );
            raw.insert(
                WidgetId::StudyFocus,
                WidgetPosition::new(right_col_x, study_bottom_y, true),
            );
            raw.insert(
                WidgetId::HeroClock,
                WidgetPosition::new(hero_center_x, hero_top_y, true),
            );
        }
        LayoutPreset::Study => {
            let mid_right_x = left_col_x.max(snap_coord(
                f64::from(right_col_x - spotify_size.width - gap),
                16,
            ));
            let study_hero_x = 16.max(js_round_i32(f64::from(mid_right_x - hero_size.width) / 2.0));

            raw.insert(
                WidgetId::Spotify,
                WidgetPosition::new(mid_right_x, top_y, true),
            );
            raw.insert(
                WidgetId::Telemetry,
                WidgetPosition::new(mid_right_x, row2_y, true),
            );
            raw.insert(
                WidgetId::ClockWeather,
                WidgetPosition::new(right_col_x, top_y, true),
            );
            raw.insert(
                WidgetId::StudyFocus,
                WidgetPosition::new(right_col_x, row2_y, true),
            );
            raw.insert(
                WidgetId::HeroClock,
                WidgetPosition::new(study_hero_x, hero_top_y, true),
            );
        }
        LayoutPreset::Bento => {
            let bento_top_y = if left_col_x + spotify_size.width + 8 > hero_center_x {
                hero_top_y + hero_size.height + gap
            } else {
                top_y
            };
            let bento_row2_y = if bento_top_y == top_y {
                row2_y
            } else {
                snap_coord(f64::from(bento_top_y + spotify_size.height + gap), 16)
            };

            raw.insert(
                WidgetId::Spotify,
                WidgetPosition::new(left_col_x, bento_top_y, true),
            );
            raw.insert(
                WidgetId::Telemetry,
                WidgetPosition::new(left_col_x, bento_row2_y, true),
            );
            raw.insert(
                WidgetId::ClockWeather,
                WidgetPosition::new(right_col_x, bento_top_y, true),
            );
            raw.insert(
                WidgetId::StudyFocus,
                WidgetPosition::new(right_col_x, bento_row2_y, true),
            );
            raw.insert(
                WidgetId::HeroClock,
                WidgetPosition::new(hero_center_x, hero_top_y, true),
            );
        }
    }

    let mut result = BTreeMap::new();
    for id in WIDGET_IDS {
        if let Some(pos) = raw.get(&id) {
            result.insert(
                id,
                clamp_widget(
                    id,
                    *pos,
                    Size {
                        width: safe_w,
                        height: safe_h,
                    },
                ),
            );
        }
    }
    result
}

pub fn get_default_layout(width: i32, height: i32, preset: LayoutPreset) -> WidgetLayout {
    compute_default_layout(width, height, preset)
}

pub fn rescale_layout(layout: &WidgetLayout, from_size: Size, to_size: Size) -> WidgetLayout {
    if from_size.width <= 0 || from_size.height <= 0 {
        return compute_default_layout(to_size.width, to_size.height, LayoutPreset::Showcase);
    }
    let scale_x = f64::from(to_size.width) / f64::from(from_size.width);
    let scale_y = f64::from(to_size.height) / f64::from(from_size.height);
    let fallback = compute_default_layout(to_size.width, to_size.height, LayoutPreset::Showcase);
    let mut result = BTreeMap::new();

    for id in WIDGET_IDS {
        if let Some(current) = layout.get(&id) {
            let scaled = WidgetPosition {
                x: js_round_i32(f64::from(current.x) * scale_x),
                y: js_round_i32(f64::from(current.y) * scale_y),
                ..*current
            };
            result.insert(id, clamp_widget(id, scaled, to_size));
        } else if let Some(fb) = fallback.get(&id) {
            result.insert(id, *fb);
        }
    }
    result
}

pub fn format_local_date(date: Date) -> String {
    format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day())
}

pub fn get_local_date_string() -> String {
    format_local_date(ZonedDateTime::now().date())
}

pub fn create_default_countdowns_at(today: Date) -> Vec<CountdownItem> {
    let finals_date = today.checked_add(Span::new().days(21)).unwrap_or(today);
    let project_date = today.checked_add(Span::new().days(45)).unwrap_or(today);
    vec![
        CountdownItem {
            id: "cd-finals".to_string(),
            title: "Thi cuối kỳ HCMUS".to_string(),
            target_date: format_local_date(finals_date),
            accent: CountdownAccent::Sky,
        },
        CountdownItem {
            id: "cd-project".to_string(),
            title: "Bảo vệ đồ án AI".to_string(),
            target_date: format_local_date(project_date),
            accent: CountdownAccent::Violet,
        },
    ]
}

pub fn create_default_countdowns() -> Vec<CountdownItem> {
    create_default_countdowns_at(ZonedDateTime::now().date())
}

pub fn get_days_until(target_date: &str, today: Date) -> i64 {
    let trimmed = target_date.trim();
    if trimmed.is_empty() {
        return 0;
    }
    let date_part = trimmed.get(..10).unwrap_or(trimmed);
    let Ok(parsed) = Date::strptime("%Y-%m-%d", date_part) else {
        return 0;
    };
    today
        .until(parsed)
        .map_or(0, |span| i64::from(span.get_days()))
}

pub fn get_day_progress_percent() -> f64 {
    let now = ZonedDateTime::now();
    let elapsed_sec = f64::from(
        i32::from(now.hour()) * 3600 + i32::from(now.minute()) * 60 + i32::from(now.second()),
    );
    let pct = (elapsed_sec / 86_400.0) * 100.0;
    js_round(pct.clamp(0.0, 100.0) * 10.0) / 10.0
}

pub fn create_default_config() -> AppConfig {
    AppConfig {
        theme_mode: ThemeMode::Auto,
        island_mode: IslandMode::Smart,
        glass_blur: 20.0,
        glass_refraction: 12.0,
        glass_opacity: 0.34,
        layout_locked: false,
        active_display_id: None,
        autostart: false,
        city: CityTarget {
            name: "Ho Chi Minh City".to_string(),
            country: "Vietnam".to_string(),
            lat: 10.8231,
            lon: 106.6297,
        },
        layouts_by_display: BTreeMap::new(),
        todos: Vec::new(),
        pomodoro_durations: PomodoroDurations {
            focus_min: 25.0,
            short_break_min: 5.0,
            long_break_min: 15.0,
        },
        active_scene: SceneId::Showcase,
        hero_clock: HeroClockConfig {
            font: HeroClockFont::Liquid,
            show_seconds: false,
            show_day_progress: true,
            show_greeting: true,
            countdowns: create_default_countdowns(),
        },
        atmosphere: AtmosphereConfig {
            enabled: true,
            weather_particles: true,
            ambient_aurora: true,
            cursor_ripple: true,
            intensity: 0.72,
        },
        horizon_audio: HorizonAudioConfig {
            enabled: true,
            style: HorizonAudioStyle::Ribbon,
            opacity: 0.78,
        },
        dock: DockConfig {
            enabled: true,
            mode: DockMode::Smart,
            icon_style: DockIconStyle::SquircleColor,
            magnification: true,
            attention_bounce: Some(true),
            show_running_apps: true,
            show_scene_switcher: false,
            group_windows: Some(true),
            pinned_items: Vec::new(),
        },
        taskbar: TaskbarConfig {
            hybrid_auto_hide: false,
            style: TaskbarStyle::Default,
            center_align: false,
            compact_search: false,
        },
        eco: EcoConfig {
            performance_mode: PerformanceMode::Balanced,
            pause_when_occluded: true,
            pause_on_fullscreen: true,
            auto_eco_on_battery: true,
            battery_threshold_pct: 30,
            studio_enabled: true,
        },
    }
}

pub fn create_initial_runtime_state(eco: Option<&EcoConfig>) -> WorkspaceRuntimeState {
    let mode = eco.map_or(PerformanceMode::Balanced, |e| e.performance_mode);
    let studio_enabled = eco.is_none_or(|e| e.studio_enabled);
    WorkspaceRuntimeState {
        desktop_occluded: false,
        fullscreen_active: false,
        dock_obstructed: false,
        dock_peeked: false,
        on_battery: false,
        effective_performance_mode: if studio_enabled {
            mode
        } else {
            PerformanceMode::UltraLight
        },
        frozen: !studio_enabled,
        studio_enabled,
    }
}

pub fn create_empty_dock_apps_snapshot() -> DockAppsSnapshot {
    DockAppsSnapshot::default()
}

pub fn create_initial_pomodoro_state(durations: &PomodoroDurations) -> PomodoroState {
    let total_sec = 60.max(js_round_i32(durations.focus_min * 60.0));
    PomodoroState {
        phase: PomodoroPhase::Focus,
        running: false,
        remaining_sec: total_sec,
        total_sec,
        completed_today: 0,
        completed_date: get_local_date_string(),
        active_task_id: None,
    }
}

/// Replaces the previous JSON only after a complete sibling file has been written and flushed.
pub fn write_json_atomic<T: Serialize + ?Sized>(
    file_path: &Path,
    payload: &T,
) -> Result<(), String> {
    let dir = file_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create config directory: {e}"))?;
    let json = serde_json::to_string_pretty(payload)
        .map_err(|e| format!("Failed to serialize JSON payload: {e}"))?;

    let mut temp = tempfile::NamedTempFile::new_in(dir)
        .map_err(|e| format!("Failed to create temporary JSON file: {e}"))?;
    temp.write_all(json.as_bytes())
        .and_then(|()| temp.as_file().sync_all())
        .map_err(|e| format!("Failed to write temporary JSON file: {e}"))?;
    temp.persist(file_path)
        .map_err(|e| format!("Failed to replace JSON file: {}", e.error))?;
    Ok(())
}

fn parse_theme_mode(val: Option<&Value>) -> Option<ThemeMode> {
    match val.and_then(Value::as_str) {
        Some("auto") => Some(ThemeMode::Auto),
        Some("light") => Some(ThemeMode::Light),
        Some("dark") => Some(ThemeMode::Dark),
        _ => None,
    }
}

fn parse_island_mode(val: Option<&Value>) -> Option<IslandMode> {
    match val.and_then(Value::as_str) {
        Some("smart") => Some(IslandMode::Smart),
        Some("edge") => Some(IslandMode::Edge),
        Some("always") => Some(IslandMode::Always),
        Some("hidden") => Some(IslandMode::Hidden),
        _ => None,
    }
}

fn parse_scene_id(val: Option<&Value>) -> Option<SceneId> {
    match val.and_then(Value::as_str) {
        Some("showcase") => Some(SceneId::Showcase),
        Some("focus") => Some(SceneId::Focus),
        Some("dev") => Some(SceneId::Dev),
        Some("zen") => Some(SceneId::Zen),
        Some("custom") => Some(SceneId::Custom),
        _ => None,
    }
}

fn parse_performance_mode(val: Option<&Value>) -> Option<PerformanceMode> {
    match val.and_then(Value::as_str) {
        Some("epic") => Some(PerformanceMode::Epic),
        Some("balanced") => Some(PerformanceMode::Balanced),
        Some("ultraLight") => Some(PerformanceMode::UltraLight),
        _ => None,
    }
}

fn parse_dock_mode(val: Option<&Value>) -> Option<DockMode> {
    match val.and_then(Value::as_str) {
        Some("smart") => Some(DockMode::Smart),
        Some("always") => Some(DockMode::Always),
        Some("desktop") => Some(DockMode::Desktop),
        Some("hidden") => Some(DockMode::Hidden),
        _ => None,
    }
}

fn parse_dock_icon_style(val: Option<&Value>) -> Option<DockIconStyle> {
    match val.and_then(Value::as_str) {
        Some("squircle-color") => Some(DockIconStyle::SquircleColor),
        Some("crystal-mono") => Some(DockIconStyle::CrystalMono),
        _ => None,
    }
}

fn parse_hero_clock_font(val: Option<&Value>) -> Option<HeroClockFont> {
    match val.and_then(Value::as_str) {
        Some("liquid") => Some(HeroClockFont::Liquid),
        Some("editorial") => Some(HeroClockFont::Editorial),
        Some("mono") => Some(HeroClockFont::Mono),
        _ => None,
    }
}

fn parse_taskbar_style(val: Option<&Value>) -> Option<TaskbarStyle> {
    match val.and_then(Value::as_str) {
        Some("default") => Some(TaskbarStyle::Default),
        Some("clear") => Some(TaskbarStyle::Clear),
        Some("acrylic") => Some(TaskbarStyle::Acrylic),
        Some("blur") => Some(TaskbarStyle::Blur),
        _ => None,
    }
}

fn parse_horizon_audio_style(val: Option<&Value>) -> Option<HorizonAudioStyle> {
    match val.and_then(Value::as_str) {
        Some("ribbon") => Some(HorizonAudioStyle::Ribbon),
        Some("bars") => Some(HorizonAudioStyle::Bars),
        Some("halo") => Some(HorizonAudioStyle::Halo),
        _ => None,
    }
}

fn parse_countdown_accent(val: Option<&Value>) -> Option<CountdownAccent> {
    match val.and_then(Value::as_str) {
        Some("sky") => Some(CountdownAccent::Sky),
        Some("emerald") => Some(CountdownAccent::Emerald),
        Some("amber") => Some(CountdownAccent::Amber),
        Some("rose") => Some(CountdownAccent::Rose),
        Some("violet") => Some(CountdownAccent::Violet),
        _ => None,
    }
}

fn parse_finite_f64(val: Option<&Value>) -> Option<f64> {
    val.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn sanitize_todos(raw: Option<&Value>) -> Vec<TodoItem> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut cleaned = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(text) = obj.get("text").and_then(Value::as_str) else {
            continue;
        };
        let Some(done) = obj.get("done").and_then(Value::as_bool) else {
            continue;
        };
        let created_at = if let Some(i) = obj.get("createdAt").and_then(Value::as_i64) {
            i
        } else if let Some(f) = parse_finite_f64(obj.get("createdAt")) {
            js_round(f) as i64
        } else {
            continue;
        };
        cleaned.push(TodoItem {
            id: id.to_string(),
            text: text.to_string(),
            done,
            created_at,
        });
        if cleaned.len() >= 100 {
            break;
        }
    }
    cleaned
}

fn sanitize_countdowns(raw: Option<&Value>, fallback: &[CountdownItem]) -> Vec<CountdownItem> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return fallback.to_vec();
    };
    let mut cleaned = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if id.trim().is_empty() {
            continue;
        }
        let Some(title) = obj.get("title").and_then(Value::as_str) else {
            continue;
        };
        let trimmed_title = title.trim();
        if trimmed_title.is_empty() {
            continue;
        }
        let Some(target_date) = obj.get("targetDate").and_then(Value::as_str) else {
            continue;
        };
        let trimmed_date = target_date.trim();
        if trimmed_date.is_empty() {
            continue;
        }
        cleaned.push(CountdownItem {
            id: truncate_utf16(id, 64).trim_end().to_string(),
            title: truncate_utf16(trimmed_title, 80).trim_end().to_string(),
            target_date: truncate_utf16(trimmed_date, 32).trim_end().to_string(),
            accent: parse_countdown_accent(obj.get("accent")).unwrap_or(CountdownAccent::Sky),
        });
        if cleaned.len() >= 10 {
            break;
        }
    }
    cleaned
}

fn sanitize_dock_pinned_items(raw: Option<&Value>) -> Vec<DockPinnedItem> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut cleaned = Vec::new();
    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str) else {
            continue;
        };
        if id.trim().is_empty() {
            continue;
        }
        let Some(name) = obj.get("name").and_then(Value::as_str) else {
            continue;
        };
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() {
            continue;
        }
        let Some(target_path) = obj.get("targetPath").and_then(Value::as_str) else {
            continue;
        };
        let trimmed_path = target_path.trim();
        if trimmed_path.is_empty() {
            continue;
        }
        cleaned.push(DockPinnedItem {
            id: truncate_utf16(id, 80),
            name: truncate_utf16(trimmed_name, 80),
            target_path: trimmed_path.to_string(),
            args: obj.get("args").and_then(Value::as_str).map(String::from),
            icon_key: obj.get("iconKey").and_then(Value::as_str).map(String::from),
            icon_data_url: obj
                .get("iconDataUrl")
                .and_then(Value::as_str)
                .map(String::from),
        });
        if cleaned.len() >= 48 {
            break;
        }
    }
    cleaned
}

fn sanitize_hero_clock(raw: Option<&Value>, fallback: &HeroClockConfig) -> HeroClockConfig {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    HeroClockConfig {
        font: parse_hero_clock_font(obj.get("font")).unwrap_or(fallback.font),
        show_seconds: obj
            .get("showSeconds")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_seconds),
        show_day_progress: obj
            .get("showDayProgress")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_day_progress),
        show_greeting: obj
            .get("showGreeting")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_greeting),
        countdowns: if obj.contains_key("countdowns") {
            sanitize_countdowns(obj.get("countdowns"), &fallback.countdowns)
        } else {
            fallback.countdowns.clone()
        },
    }
}

fn sanitize_atmosphere(raw: Option<&Value>, fallback: &AtmosphereConfig) -> AtmosphereConfig {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    AtmosphereConfig {
        enabled: obj
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.enabled),
        weather_particles: obj
            .get("weatherParticles")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.weather_particles),
        ambient_aurora: obj
            .get("ambientAurora")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.ambient_aurora),
        cursor_ripple: obj
            .get("cursorRipple")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.cursor_ripple),
        intensity: parse_finite_f64(obj.get("intensity")).map_or(fallback.intensity, |v| {
            js_round(clamp_f64(v, 0.1, 1.0) * 100.0) / 100.0
        }),
    }
}

fn sanitize_horizon_audio(
    raw: Option<&Value>,
    fallback: &HorizonAudioConfig,
) -> HorizonAudioConfig {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    HorizonAudioConfig {
        enabled: obj
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.enabled),
        style: parse_horizon_audio_style(obj.get("style")).unwrap_or(fallback.style),
        opacity: parse_finite_f64(obj.get("opacity")).map_or(fallback.opacity, |v| {
            js_round(clamp_f64(v, 0.1, 1.0) * 100.0) / 100.0
        }),
    }
}

fn sanitize_dock(raw: Option<&Value>, fallback: &DockConfig) -> DockConfig {
    let fallback_group = fallback.group_windows != Some(false);
    let Some(obj) = raw.and_then(Value::as_object) else {
        return DockConfig {
            group_windows: Some(fallback_group),
            ..fallback.clone()
        };
    };
    DockConfig {
        enabled: obj
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.enabled),
        mode: parse_dock_mode(obj.get("mode")).unwrap_or(fallback.mode),
        icon_style: parse_dock_icon_style(obj.get("iconStyle")).unwrap_or(fallback.icon_style),
        magnification: obj
            .get("magnification")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.magnification),
        attention_bounce: Some(
            obj.get("attentionBounce")
                .and_then(Value::as_bool)
                .or(fallback.attention_bounce)
                .unwrap_or(true),
        ),
        show_running_apps: obj
            .get("showRunningApps")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_running_apps),
        show_scene_switcher: obj
            .get("showSceneSwitcher")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_scene_switcher),
        group_windows: Some(
            obj.get("groupWindows")
                .and_then(Value::as_bool)
                .unwrap_or(fallback_group),
        ),
        pinned_items: if obj.contains_key("pinnedItems") {
            sanitize_dock_pinned_items(obj.get("pinnedItems"))
        } else {
            fallback.pinned_items.clone()
        },
    }
}

fn sanitize_taskbar(raw: Option<&Value>, fallback: &TaskbarConfig) -> TaskbarConfig {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    TaskbarConfig {
        hybrid_auto_hide: obj
            .get("hybridAutoHide")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.hybrid_auto_hide),
        style: parse_taskbar_style(obj.get("style")).unwrap_or(fallback.style),
        center_align: obj
            .get("centerAlign")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.center_align),
        compact_search: obj
            .get("compactSearch")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.compact_search),
    }
}

fn sanitize_eco(raw: Option<&Value>, fallback: &EcoConfig) -> EcoConfig {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    EcoConfig {
        performance_mode: parse_performance_mode(obj.get("performanceMode"))
            .unwrap_or(fallback.performance_mode),
        pause_when_occluded: obj
            .get("pauseWhenOccluded")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.pause_when_occluded),
        pause_on_fullscreen: obj
            .get("pauseOnFullscreen")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.pause_on_fullscreen),
        auto_eco_on_battery: obj
            .get("autoEcoOnBattery")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.auto_eco_on_battery),
        battery_threshold_pct: parse_finite_f64(obj.get("batteryThresholdPct"))
            .map_or(fallback.battery_threshold_pct, |v| {
                js_round_i32(clamp_f64(v, 10.0, 80.0))
            }),
        studio_enabled: obj
            .get("studioEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.studio_enabled),
    }
}

fn parse_widget_size(value: Option<f64>) -> Option<i32> {
    value
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| js_round_i32(n).max(1))
}

fn parse_widget_pos(raw: Option<&Value>) -> Option<WidgetPosition> {
    let obj = raw?.as_object()?;
    let x = parse_finite_f64(obj.get("x"))?;
    let y = parse_finite_f64(obj.get("y"))?;
    let visible = obj.get("visible")?.as_bool()?;
    Some(WidgetPosition {
        x: js_round_i32(x),
        y: js_round_i32(y),
        visible,
        width: parse_widget_size(parse_finite_f64(obj.get("width"))),
        height: parse_widget_size(parse_finite_f64(obj.get("height"))),
    })
}

fn sanitize_layouts(raw: Option<&Value>) -> LayoutsByDisplay {
    let Some(entries) = raw.and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    let mut result = BTreeMap::new();
    for (display_key, entry) in entries {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let mut layout = BTreeMap::new();
        let mut legacy_valid = true;
        for id in LEGACY_WIDGET_IDS {
            if let Some(pos) = parse_widget_pos(obj.get(id.as_str())) {
                layout.insert(id, pos);
            } else {
                legacy_valid = false;
                break;
            }
        }
        if !legacy_valid {
            continue;
        }
        let hero_pos = parse_widget_pos(obj.get(WidgetId::HeroClock.as_str()))
            .unwrap_or(WidgetPosition::new(-1, -1, true));
        layout.insert(WidgetId::HeroClock, hero_pos);
        result.insert(display_key.clone(), layout);
    }
    result
}

fn sanitize_city(raw: Option<&Value>, fallback: &CityTarget) -> CityTarget {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return fallback.clone();
    };
    let Some(name) = obj.get("name").and_then(Value::as_str) else {
        return fallback.clone();
    };
    let Some(country) = obj.get("country").and_then(Value::as_str) else {
        return fallback.clone();
    };
    let Some(lat) = parse_finite_f64(obj.get("lat")) else {
        return fallback.clone();
    };
    let Some(lon) = parse_finite_f64(obj.get("lon")) else {
        return fallback.clone();
    };
    CityTarget {
        name: name.to_string(),
        country: country.to_string(),
        lat,
        lon,
    }
}

fn sanitize_durations(raw: Option<&Value>, fallback: &PomodoroDurations) -> PomodoroDurations {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return *fallback;
    };
    PomodoroDurations {
        focus_min: parse_finite_f64(obj.get("focusMin"))
            .map_or(fallback.focus_min, |v| clamp_f64(v, 1.0, 120.0)),
        short_break_min: parse_finite_f64(obj.get("shortBreakMin"))
            .map_or(fallback.short_break_min, |v| clamp_f64(v, 1.0, 60.0)),
        long_break_min: parse_finite_f64(obj.get("longBreakMin"))
            .map_or(fallback.long_break_min, |v| clamp_f64(v, 1.0, 90.0)),
    }
}

fn merge_json_objects(base: Value, patch: &Value) -> Value {
    match (base, patch) {
        (Value::Object(mut base_map), Value::Object(patch_map)) => {
            for (k, v) in patch_map {
                base_map.insert(k.clone(), v.clone());
            }
            Value::Object(base_map)
        }
        (_, other) => other.clone(),
    }
}

fn default_appdata_dir() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata);
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return PathBuf::from(profile).join("AppData").join("Roaming");
        }
    }
    std::env::temp_dir()
}

pub struct ConfigStore {
    user_data_dir: PathBuf,
    legacy_study_manager_dir: PathBuf,
    config_path: PathBuf,
    pomodoro_path: PathBuf,
    config: AppConfig,
    pomodoro: PomodoroState,
    last_pomodoro_write: Option<Instant>,
    persisted_pomodoro: Option<PomodoroState>,
}

impl Default for ConfigStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ConfigStore {
    pub fn default_user_data_dir() -> PathBuf {
        default_appdata_dir().join("liquid-desktop-studio")
    }

    pub fn new() -> Self {
        Self::with_dir(Self::default_user_data_dir())
    }

    pub fn with_dir(user_data_dir: PathBuf) -> Self {
        let legacy_dir = if user_data_dir.file_name().and_then(|s| s.to_str())
            == Some("liquid-desktop-studio")
        {
            user_data_dir.parent().map_or_else(
                || user_data_dir.join("__legacy_study_manager"),
                |p| p.join("liquid-study-manager"),
            )
        } else {
            user_data_dir.join("__legacy_study_manager")
        };
        Self::with_legacy_dir(user_data_dir, legacy_dir)
    }

    pub fn with_legacy_dir(user_data_dir: PathBuf, legacy_study_manager_dir: PathBuf) -> Self {
        let config_path = user_data_dir.join("config.json");
        let pomodoro_path = user_data_dir.join("pomodoro.json");
        let mut store = Self {
            user_data_dir,
            legacy_study_manager_dir,
            config_path,
            pomodoro_path,
            config: create_default_config(),
            last_pomodoro_write: None,
            persisted_pomodoro: None,
            pomodoro: create_initial_pomodoro_state(&PomodoroDurations {
                focus_min: 25.0,
                short_break_min: 5.0,
                long_break_min: 15.0,
            }),
        };
        store.migrate_from_study_manager_if_needed();
        store.config = store.load_config_from_disk();
        store.pomodoro = store.load_pomodoro_from_disk();
        store
    }

    pub fn user_data_dir(&self) -> &Path {
        &self.user_data_dir
    }

    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    pub fn pomodoro_path(&self) -> &Path {
        &self.pomodoro_path
    }

    /// Performs a one-time, strictly read-only migration from legacy Liquid Study Manager v1
    /// (`%APPDATA%\liquid-study-manager`) when `liquid-desktop-studio` has no `config.json` yet.
    pub fn migrate_from_study_manager_if_needed(&self) -> bool {
        if self.config_path.exists() {
            return false;
        }
        let legacy_config_path = self.legacy_study_manager_dir.join("config.json");
        let legacy_pomodoro_path = self.legacy_study_manager_dir.join("pomodoro.json");

        let has_legacy_config = legacy_config_path.exists();
        let has_legacy_pomodoro = legacy_pomodoro_path.exists();
        if !has_legacy_config && !has_legacy_pomodoro {
            return false;
        }

        if has_legacy_config {
            if let Ok(raw_text) = fs::read_to_string(&legacy_config_path) {
                if let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw_text) {
                    let defaults = create_default_config();
                    let migrated = AppConfig {
                        theme_mode: parse_theme_mode(parsed.get("themeMode"))
                            .unwrap_or(defaults.theme_mode),
                        glass_blur: parse_finite_f64(parsed.get("glassBlur"))
                            .map_or(defaults.glass_blur, |v| clamp_f64(v, 8.0, 36.0)),
                        glass_refraction: parse_finite_f64(parsed.get("glassRefraction"))
                            .map_or(defaults.glass_refraction, |v| clamp_f64(v, 0.0, 24.0)),
                        glass_opacity: parse_finite_f64(parsed.get("glassOpacity"))
                            .map_or(defaults.glass_opacity, |v| clamp_f64(v, 0.15, 0.75)),
                        city: sanitize_city(parsed.get("city"), &defaults.city),
                        todos: sanitize_todos(parsed.get("todos")),
                        pomodoro_durations: sanitize_durations(
                            parsed.get("pomodoroDurations"),
                            &defaults.pomodoro_durations,
                        ),
                        ..defaults
                    };
                    let _ = write_json_atomic(&self.config_path, &migrated);
                }
            }
        }

        if has_legacy_pomodoro && !self.pomodoro_path.exists() {
            if let Ok(raw_pomodoro) = fs::read_to_string(&legacy_pomodoro_path) {
                if let Ok(Value::Object(mut parsed_pomo)) =
                    serde_json::from_str::<Value>(&raw_pomodoro)
                {
                    parsed_pomo.insert("running".to_string(), Value::Bool(false));
                    let _ = write_json_atomic(&self.pomodoro_path, &Value::Object(parsed_pomo));
                }
            }
        }

        true
    }

    fn load_config_from_disk(&self) -> AppConfig {
        let defaults = create_default_config();
        let Ok(raw_text) = fs::read_to_string(&self.config_path) else {
            return defaults;
        };
        let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw_text) else {
            return defaults;
        };

        let active_display_id = match parsed.get("activeDisplayId") {
            Some(Value::Number(num)) => num.as_i64().or_else(|| {
                num.as_f64()
                    .filter(|f| f.is_finite())
                    .map(|f| js_round(f) as i64)
            }),
            _ => defaults.active_display_id,
        };

        AppConfig {
            theme_mode: parse_theme_mode(parsed.get("themeMode")).unwrap_or(defaults.theme_mode),
            island_mode: parse_island_mode(parsed.get("islandMode"))
                .unwrap_or(defaults.island_mode),
            glass_blur: parse_finite_f64(parsed.get("glassBlur"))
                .map_or(defaults.glass_blur, |v| clamp_f64(v, 8.0, 36.0)),
            glass_refraction: parse_finite_f64(parsed.get("glassRefraction"))
                .map_or(defaults.glass_refraction, |v| clamp_f64(v, 0.0, 24.0)),
            glass_opacity: parse_finite_f64(parsed.get("glassOpacity"))
                .map_or(defaults.glass_opacity, |v| clamp_f64(v, 0.15, 0.75)),
            layout_locked: parsed
                .get("layoutLocked")
                .and_then(Value::as_bool)
                .unwrap_or(defaults.layout_locked),
            active_display_id,
            autostart: parsed
                .get("autostart")
                .and_then(Value::as_bool)
                .unwrap_or(defaults.autostart),
            city: sanitize_city(parsed.get("city"), &defaults.city),
            layouts_by_display: sanitize_layouts(parsed.get("layoutsByDisplay")),
            todos: sanitize_todos(parsed.get("todos")),
            pomodoro_durations: sanitize_durations(
                parsed.get("pomodoroDurations"),
                &defaults.pomodoro_durations,
            ),
            active_scene: parse_scene_id(parsed.get("activeScene"))
                .unwrap_or(defaults.active_scene),
            hero_clock: sanitize_hero_clock(parsed.get("heroClock"), &defaults.hero_clock),
            atmosphere: sanitize_atmosphere(parsed.get("atmosphere"), &defaults.atmosphere),
            horizon_audio: sanitize_horizon_audio(
                parsed.get("horizonAudio"),
                &defaults.horizon_audio,
            ),
            dock: sanitize_dock(parsed.get("dock"), &defaults.dock),
            taskbar: sanitize_taskbar(parsed.get("taskbar"), &defaults.taskbar),
            eco: sanitize_eco(parsed.get("eco"), &defaults.eco),
        }
    }

    fn load_pomodoro_from_disk(&self) -> PomodoroState {
        let fallback = create_initial_pomodoro_state(&self.config.pomodoro_durations);
        let today = get_local_date_string();
        let Ok(raw_text) = fs::read_to_string(&self.pomodoro_path) else {
            return fallback;
        };
        let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&raw_text) else {
            return fallback;
        };

        let phase = match parsed.get("phase").and_then(Value::as_str) {
            Some("shortBreak") => PomodoroPhase::ShortBreak,
            Some("longBreak") => PomodoroPhase::LongBreak,
            _ => PomodoroPhase::Focus,
        };
        let same_day = parsed.get("completedDate").and_then(Value::as_str) == Some(today.as_str());
        let total_sec = parse_finite_f64(parsed.get("totalSec"))
            .filter(|v| *v >= 60.0)
            .map_or(fallback.total_sec, js_round_i32);
        let raw_remaining = parse_finite_f64(parsed.get("remainingSec"))
            .filter(|v| *v >= 0.0)
            .map_or(total_sec, |v| total_sec.min(js_round_i32(v)));
        let remaining_sec = if raw_remaining > 0 {
            raw_remaining
        } else {
            total_sec
        };
        let completed_today = if same_day {
            parse_finite_f64(parsed.get("completedToday")).map_or(0, |v| 0.max(js_round_i32(v)))
        } else {
            0
        };

        PomodoroState {
            phase,
            running: false,
            remaining_sec,
            total_sec,
            completed_today,
            completed_date: today,
            active_task_id: parsed
                .get("activeTaskId")
                .and_then(Value::as_str)
                .map(String::from),
        }
    }

    pub fn get_config(&self) -> &AppConfig {
        &self.config
    }

    pub fn get_pomodoro(&mut self) -> PomodoroState {
        let today = get_local_date_string();
        if self.pomodoro.completed_date != today {
            let next = PomodoroState {
                completed_today: 0,
                completed_date: today,
                ..self.pomodoro.clone()
            };
            return self.save_pomodoro(next);
        }
        self.pomodoro.clone()
    }

    pub fn save_pomodoro(&mut self, next: PomodoroState) -> PomodoroState {
        let today = get_local_date_string();
        let has_explicit_other_day =
            !next.completed_date.is_empty() && next.completed_date != today;
        let completed_date = if next.completed_date.is_empty() {
            today
        } else {
            next.completed_date
        };
        let completed_today = if has_explicit_other_day {
            0
        } else {
            0.max(next.completed_today)
        };

        self.pomodoro = PomodoroState {
            completed_date,
            completed_today,
            ..next
        };
        let state = &self.pomodoro;
        let important_change = self.persisted_pomodoro.as_ref().is_none_or(|saved| {
            state.phase != saved.phase
                || state.running != saved.running
                || state.completed_today != saved.completed_today
                || state.completed_date != saved.completed_date
                || state.total_sec != saved.total_sec
                || state.active_task_id != saved.active_task_id
        });
        if important_change
            || self
                .last_pomodoro_write
                .is_none_or(|last| last.elapsed() >= Duration::from_secs(60))
        {
            self.flush_pomodoro();
        }
        self.pomodoro.clone()
    }

    pub fn flush_pomodoro(&mut self) {
        if self.persisted_pomodoro.as_ref() == Some(&self.pomodoro) {
            return;
        }
        match write_json_atomic(&self.pomodoro_path, &self.pomodoro) {
            Ok(()) => {
                self.persisted_pomodoro = Some(self.pomodoro.clone());
                self.last_pomodoro_write = Some(Instant::now());
            }
            Err(error) => eprintln!("Could not save Pomodoro state: {error}"),
        }
    }

    pub fn ensure_display_layout(&mut self, display_key: &str, work_area: Size) -> AppConfig {
        let existing = self.config.layouts_by_display.get(display_key).cloned();

        let is_legacy_compact_default = existing.as_ref().is_some_and(|ex| {
            work_area.width < 1500
                && ex.values().all(|p| p.width.is_none() && p.height.is_none())
                && ex
                    .get(&WidgetId::Spotify)
                    .is_some_and(|p| p.x == 240 && p.y == 64)
                && ex
                    .get(&WidgetId::Telemetry)
                    .is_some_and(|p| p.x == 240 && p.y == 304)
                && ex
                    .get(&WidgetId::ClockWeather)
                    .is_some_and(|p| p.x >= 912 && p.y == 64)
                && ex
                    .get(&WidgetId::StudyFocus)
                    .is_some_and(|p| p.x >= 912 && p.y == 304)
        });

        let needs_hero_placement = existing.as_ref().is_some_and(|ex| {
            ex.get(&WidgetId::HeroClock)
                .is_none_or(|h| h.x < 0 || h.y < 0)
        });

        if existing.is_none() || is_legacy_compact_default {
            let mut fresh =
                compute_default_layout(work_area.width, work_area.height, LayoutPreset::Showcase);
            if let Some(ex) = &existing {
                for id in WIDGET_IDS {
                    if let (Some(prev), Some(slot)) = (ex.get(&id), fresh.get_mut(&id)) {
                        slot.visible = prev.visible;
                    }
                }
            }
            self.config
                .layouts_by_display
                .insert(display_key.to_string(), fresh);
            self.persist_config();
        } else if needs_hero_placement {
            if let Some(mut ex) = existing {
                let fresh = compute_default_layout(
                    work_area.width,
                    work_area.height,
                    LayoutPreset::Showcase,
                );
                let prev_visible = ex.get(&WidgetId::HeroClock).is_none_or(|h| h.visible);
                if let Some(fresh_hero) = fresh.get(&WidgetId::HeroClock) {
                    ex.insert(
                        WidgetId::HeroClock,
                        WidgetPosition {
                            visible: prev_visible,
                            ..*fresh_hero
                        },
                    );
                }
                for id in WIDGET_IDS {
                    if let Some(pos) = ex.get(&id).copied() {
                        ex.insert(id, clamp_widget(id, pos, work_area));
                    }
                }
                self.config
                    .layouts_by_display
                    .insert(display_key.to_string(), ex);
                self.persist_config();
            }
        } else if let Some(mut ex) = existing {
            let mut clamped_changed = false;
            for id in WIDGET_IDS {
                if let Some(pos) = ex.get(&id).copied() {
                    let next = clamp_widget(id, pos, work_area);
                    if next != pos {
                        ex.insert(id, next);
                        clamped_changed = true;
                    }
                }
            }
            if clamped_changed {
                self.config
                    .layouts_by_display
                    .insert(display_key.to_string(), ex);
                self.persist_config();
            }
        }

        self.config.clone()
    }

    pub fn apply_scene(
        &mut self,
        display_key: &str,
        work_area: Size,
        scene: BuiltinSceneId,
    ) -> AppConfig {
        let preset = get_scene_preset(scene);
        let fallback_layout =
            compute_default_layout(work_area.width, work_area.height, preset.layout_preset);
        let base_layout = self
            .config
            .layouts_by_display
            .get(display_key)
            .cloned()
            .unwrap_or_else(|| fallback_layout.clone());

        let mut next_layout = BTreeMap::new();
        for id in WIDGET_IDS {
            let source = base_layout
                .get(&id)
                .filter(|p| p.x >= 0 && p.y >= 0)
                .or_else(|| fallback_layout.get(&id))
                .copied()
                .unwrap_or(WidgetPosition::new(16, 16, true));
            let visible = preset.widgets.get(&id).copied().unwrap_or(true);
            next_layout.insert(
                id,
                clamp_widget(id, WidgetPosition { visible, ..source }, work_area),
            );
        }

        self.config.active_scene = SceneId::from(scene);
        self.config
            .layouts_by_display
            .insert(display_key.to_string(), next_layout);
        self.config.atmosphere = AtmosphereConfig {
            enabled: preset.atmosphere.enabled,
            weather_particles: preset.atmosphere.weather_particles,
            ambient_aurora: preset.atmosphere.ambient_aurora,
            cursor_ripple: preset.atmosphere.cursor_ripple,
            intensity: self.config.atmosphere.intensity,
        };
        self.config.horizon_audio = HorizonAudioConfig {
            enabled: preset.horizon_audio.enabled,
            style: preset
                .horizon_audio
                .style
                .unwrap_or(self.config.horizon_audio.style),
            opacity: self.config.horizon_audio.opacity,
        };
        if let Some(dock_mode) = preset.dock_mode {
            self.config.dock.mode = dock_mode;
        }

        self.persist_config();
        self.config.clone()
    }

    pub fn update_config_patch(&mut self, patch: Value) -> AppConfig {
        let Some(patch_obj) = patch.as_object() else {
            return self.config.clone();
        };
        self.apply_config_patch_map(patch_obj)
    }

    fn apply_config_patch_map(&mut self, patch: &Map<String, Value>) -> AppConfig {
        let mut next = self.config.clone();

        if let Some(mode) = parse_theme_mode(patch.get("themeMode")) {
            next.theme_mode = mode;
        }
        if let Some(mode) = parse_island_mode(patch.get("islandMode")) {
            next.island_mode = mode;
        }
        if let Some(scene) = parse_scene_id(patch.get("activeScene")) {
            next.active_scene = scene;
        }
        if let Some(blur) = parse_finite_f64(patch.get("glassBlur")) {
            next.glass_blur = clamp_f64(blur, 8.0, 36.0);
        }
        if let Some(refraction) = parse_finite_f64(patch.get("glassRefraction")) {
            next.glass_refraction = clamp_f64(refraction, 0.0, 24.0);
        }
        if let Some(opacity) = parse_finite_f64(patch.get("glassOpacity")) {
            next.glass_opacity = clamp_f64(opacity, 0.15, 0.75);
        }
        if let Some(locked) = patch.get("layoutLocked").and_then(Value::as_bool) {
            next.layout_locked = locked;
        }
        if let Some(display_val) = patch.get("activeDisplayId") {
            match display_val {
                Value::Null => next.active_display_id = None,
                Value::Number(n) => {
                    if let Some(id) = n.as_i64().or_else(|| {
                        n.as_f64()
                            .filter(|f| f.is_finite())
                            .map(|f| js_round(f) as i64)
                    }) {
                        next.active_display_id = Some(id);
                    }
                }
                _ => {}
            }
        }
        if let Some(autostart) = patch.get("autostart").and_then(Value::as_bool) {
            next.autostart = autostart;
        }
        if let Some(city_val) = patch.get("city") {
            next.city = sanitize_city(Some(city_val), &self.config.city);
        }
        if let Some(dur_val) = patch.get("pomodoroDurations") {
            let base = serde_json::to_value(self.config.pomodoro_durations)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, dur_val);
            next.pomodoro_durations =
                sanitize_durations(Some(&merged), &self.config.pomodoro_durations);
        }
        if let Some(layouts_val) = patch.get("layoutsByDisplay") {
            for (k, v) in sanitize_layouts(Some(layouts_val)) {
                next.layouts_by_display.insert(k, v);
            }
        }
        if let Some(todos_val) = patch.get("todos") {
            next.todos = sanitize_todos(Some(todos_val));
        }
        if let Some(hero_val) = patch.get("heroClock") {
            let base = serde_json::to_value(&self.config.hero_clock)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, hero_val);
            next.hero_clock = sanitize_hero_clock(Some(&merged), &self.config.hero_clock);
        }
        if let Some(atmo_val) = patch.get("atmosphere") {
            let base = serde_json::to_value(&self.config.atmosphere)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, atmo_val);
            next.atmosphere = sanitize_atmosphere(Some(&merged), &self.config.atmosphere);
        }
        if let Some(audio_val) = patch.get("horizonAudio") {
            let base = serde_json::to_value(&self.config.horizon_audio)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, audio_val);
            next.horizon_audio = sanitize_horizon_audio(Some(&merged), &self.config.horizon_audio);
        }
        if let Some(dock_val) = patch.get("dock") {
            let base = serde_json::to_value(&self.config.dock)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, dock_val);
            next.dock = sanitize_dock(Some(&merged), &self.config.dock);
        }
        if let Some(taskbar_val) = patch.get("taskbar") {
            let base = serde_json::to_value(&self.config.taskbar)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, taskbar_val);
            next.taskbar = sanitize_taskbar(Some(&merged), &self.config.taskbar);
        }
        if let Some(eco_val) = patch.get("eco") {
            let base = serde_json::to_value(&self.config.eco)
                .unwrap_or_else(|_| Value::Object(Map::new()));
            let merged = merge_json_objects(base, eco_val);
            next.eco = sanitize_eco(Some(&merged), &self.config.eco);
        }

        next.glass_blur = clamp_f64(next.glass_blur, 8.0, 36.0);
        next.glass_refraction = clamp_f64(next.glass_refraction, 0.0, 24.0);
        next.glass_opacity = clamp_f64(next.glass_opacity, 0.15, 0.75);

        self.config = next;
        self.persist_config();
        self.config.clone()
    }

    pub fn update_widget_position(
        &mut self,
        display_key: &str,
        widget_id: WidgetId,
        pos: WidgetPositionPatch,
        work_area: Size,
    ) -> AppConfig {
        let default_layout =
            compute_default_layout(work_area.width, work_area.height, LayoutPreset::Showcase);
        let mut current_layout = self
            .config
            .layouts_by_display
            .get(display_key)
            .cloned()
            .unwrap_or_else(|| default_layout.clone());
        let prev_widget = current_layout
            .get(&widget_id)
            .or_else(|| default_layout.get(&widget_id))
            .copied()
            .unwrap_or(WidgetPosition::new(16, 16, true));

        let width =
            parse_widget_size(pos.width).map(|w| w.min(widget_extent_limit(work_area.width)));
        let height =
            parse_widget_size(pos.height).map(|h| h.min(widget_extent_limit(work_area.height)));
        let resized = width.is_some() || height.is_some();
        let next_visible = pos.visible.unwrap_or(prev_widget.visible);
        let visibility_changed = pos.visible.is_some_and(|v| v != prev_widget.visible);
        let next = clamp_widget(
            widget_id,
            WidgetPosition {
                x: pos.x.map_or(prev_widget.x, js_round_i32),
                y: pos.y.map_or(prev_widget.y, js_round_i32),
                visible: next_visible,
                width: width.or(prev_widget.width),
                height: height.or(prev_widget.height),
            },
            work_area,
        );

        if visibility_changed {
            self.config.active_scene = SceneId::Custom;
        }
        current_layout.insert(
            widget_id,
            WidgetPosition {
                x: if pos.x.is_some() || resized {
                    next.x
                } else {
                    prev_widget.x
                },
                y: if pos.y.is_some() || resized {
                    next.y
                } else {
                    prev_widget.y
                },
                ..next
            },
        );
        self.config
            .layouts_by_display
            .insert(display_key.to_string(), current_layout);
        self.persist_config();
        self.config.clone()
    }

    pub fn reset_layout(
        &mut self,
        display_key: &str,
        work_area: Size,
        preset: Option<LayoutPreset>,
    ) -> AppConfig {
        let layout = compute_default_layout(
            work_area.width,
            work_area.height,
            preset.unwrap_or(LayoutPreset::Showcase),
        );
        self.config
            .layouts_by_display
            .insert(display_key.to_string(), layout);
        self.persist_config();
        self.config.clone()
    }

    fn persist_config(&self) {
        if let Err(error) = write_json_atomic(&self.config_path, &self.config) {
            eprintln!("Could not save Studio settings: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    #[test]
    fn pomodoro_ticks_persist_on_interval_and_flush() {
        let tmp = TempDir::new().unwrap();
        let mut store =
            ConfigStore::with_legacy_dir(tmp.path().to_path_buf(), tmp.path().join("legacy"));
        let read_disk = |store: &ConfigStore| -> PomodoroState {
            serde_json::from_slice(&fs::read(store.pomodoro_path()).unwrap()).unwrap()
        };

        let mut initial = store.get_pomodoro();
        initial.running = true;
        store.save_pomodoro(initial.clone());
        assert_eq!(read_disk(&store), initial);

        let mut tick = initial.clone();
        tick.remaining_sec -= 1;
        store.save_pomodoro(tick.clone());
        assert_eq!(store.get_pomodoro(), tick);
        assert_eq!(read_disk(&store), initial);

        store.last_pomodoro_write = Some(Instant::now() - Duration::from_secs(61));
        tick.remaining_sec -= 1;
        store.save_pomodoro(tick.clone());
        assert_eq!(read_disk(&store), tick);

        tick.remaining_sec -= 1;
        store.save_pomodoro(tick.clone());
        assert_ne!(read_disk(&store), tick);
        store.flush_pomodoro();
        assert_eq!(read_disk(&store), tick);

        tick.running = false;
        store.save_pomodoro(tick.clone());
        assert_eq!(read_disk(&store), tick);
    }

    #[test]
    fn countdown_uses_local_calendar_days_across_leap_day() {
        let today = Date::new(2028, 2, 28).unwrap();
        assert_eq!(get_days_until("2028-03-01", today), 2);
        assert_eq!(get_days_until("2028-02-27", today), -1);
        assert_eq!(get_days_until("2028-02-30", today), 0);
        assert_eq!(
            create_default_countdowns_at(today)[0].target_date,
            "2028-03-20"
        );
    }

    #[test]
    fn ui_scale_and_default_layouts_stay_in_bounds_and_symmetric() {
        assert_eq!(get_display_ui_scale(1920.0, 1080.0), 1.0);
        assert_eq!(get_display_ui_scale(1280.0, 752.0), 0.77);
        assert_eq!(get_island_ui_scale(1920.0, 1080.0), 1.0);
        assert_eq!(get_island_ui_scale(1280.0, 800.0), 0.85);

        for (w, h) in [(1920, 1080), (1280, 752), (2560, 1440), (1024, 768)] {
            let scale = get_display_ui_scale(f64::from(w), f64::from(h));
            for preset in [
                LayoutPreset::Showcase,
                LayoutPreset::Bento,
                LayoutPreset::Corners,
                LayoutPreset::Study,
            ] {
                let layout = compute_default_layout(w, h, preset);
                assert_eq!(layout.len(), 5);
                for id in WIDGET_IDS {
                    let pos = layout.get(&id).unwrap();
                    let dim = get_scaled_widget_dimensions(id, scale);
                    assert!(pos.x >= 16);
                    assert!(pos.y >= 16);
                    assert!(pos.x + dim.width <= w - 16);
                    assert!(pos.y + dim.height <= h - 16);
                }
            }

            let showcase = compute_default_layout(w, h, LayoutPreset::Showcase);
            let spotify = showcase.get(&WidgetId::Spotify).unwrap();
            let clock = showcase.get(&WidgetId::ClockWeather).unwrap();
            let clock_w = get_scaled_widget_dimensions(WidgetId::ClockWeather, scale).width;
            assert!((spotify.x - (w - clock_w - clock.x)).abs() <= 2);
        }
    }

    #[test]
    fn rescale_layout_preserves_visibility_and_clamps() {
        let base = compute_default_layout(1920, 1080, LayoutPreset::Showcase);
        let mut custom = base;
        custom.get_mut(&WidgetId::Telemetry).unwrap().visible = false;
        let scaled = rescale_layout(
            &custom,
            Size {
                width: 1920,
                height: 1080,
            },
            Size {
                width: 1280,
                height: 800,
            },
        );
        assert!(!scaled.get(&WidgetId::Telemetry).unwrap().visible);
        assert!(scaled.get(&WidgetId::Spotify).unwrap().visible);
    }

    #[test]
    fn config_store_atomic_persistence_sanitizers_and_partial_patches() {
        let tmp = TempDir::new().unwrap();
        let dir = tmp.path().join("liquid-desktop-studio");
        let mut store = ConfigStore::with_dir(dir.clone());

        assert_eq!(store.get_config().theme_mode, ThemeMode::Auto);
        assert_eq!(store.get_config().hero_clock.countdowns.len(), 2);

        let vietnamese_long =
            "Bảo vệ khóa luận tốt nghiệp đại học Khoa học Tự nhiên ĐHQG-HCM ".repeat(3);
        let updated = store.update_config_patch(json!({
            "themeMode": "dark",
            "glassBlur": 999,
            "glassOpacity": 0.01,
            "activeDisplayId": 42,
            "pomodoroDurations": { "focusMin": 500, "shortBreakMin": 0 },
            "atmosphere": { "intensity": 5.0, "weatherParticles": false },
            "eco": { "performanceMode": "ultraLight", "batteryThresholdPct": 95 },
            "heroClock": {
                "font": "editorial",
                "countdowns": [
                    {
                        "id": "cd-1",
                        "title": vietnamese_long,
                        "targetDate": "2027-01-15",
                        "accent": "invalid-color"
                    }
                ]
            },
            "todos": [
                { "id": "t1", "text": "Port liquid-core", "done": true, "createdAt": 1700000000 },
                { "invalid": true }
            ]
        }));

        assert_eq!(updated.theme_mode, ThemeMode::Dark);
        assert_eq!(updated.glass_blur, 36.0);
        assert_eq!(updated.glass_opacity, 0.15);
        assert_eq!(updated.active_display_id, Some(42));
        assert_eq!(updated.pomodoro_durations.focus_min, 120.0);
        assert_eq!(updated.pomodoro_durations.short_break_min, 1.0);
        assert_eq!(updated.pomodoro_durations.long_break_min, 15.0);
        assert_eq!(updated.atmosphere.intensity, 1.0);
        assert!(!updated.atmosphere.weather_particles);
        assert!(updated.atmosphere.ambient_aurora);
        assert_eq!(updated.eco.performance_mode, PerformanceMode::UltraLight);
        assert_eq!(updated.eco.battery_threshold_pct, 80);
        assert_eq!(updated.hero_clock.font, HeroClockFont::Editorial);
        assert_eq!(updated.hero_clock.countdowns.len(), 1);
        assert!(
            updated.hero_clock.countdowns[0]
                .title
                .encode_utf16()
                .count()
                <= 80
        );
        assert_eq!(
            updated.hero_clock.countdowns[0].accent,
            CountdownAccent::Sky
        );
        assert_eq!(updated.todos.len(), 1);

        // Reload from disk to verify atomic persistence
        let reloaded = ConfigStore::with_dir(dir);
        assert_eq!(reloaded.get_config(), &updated);
    }

    #[test]
    fn scenes_and_widget_position_updates_switch_to_custom_on_visibility_toggle() {
        let tmp = TempDir::new().unwrap();
        let mut store = ConfigStore::with_dir(tmp.path().to_path_buf());
        let wa = Size {
            width: 1920,
            height: 1080,
        };

        let after_dev = store.apply_scene("display-1", wa, BuiltinSceneId::Dev);
        assert_eq!(after_dev.active_scene, SceneId::Dev);
        assert!(!after_dev.atmosphere.enabled);
        assert!(!after_dev.layouts_by_display["display-1"][&WidgetId::HeroClock].visible);

        // Moving without changing visibility keeps activeScene == Dev
        let moved = store.update_widget_position(
            "display-1",
            WidgetId::Spotify,
            WidgetPositionPatch {
                x: Some(200.4),
                y: Some(120.6),
                ..Default::default()
            },
            wa,
        );
        assert_eq!(moved.active_scene, SceneId::Dev);
        assert_eq!(
            moved.layouts_by_display["display-1"][&WidgetId::Spotify].x,
            200
        );
        assert_eq!(
            moved.layouts_by_display["display-1"][&WidgetId::Spotify].y,
            121
        );

        // Toggling visibility marks scene as Custom
        let toggled = store.update_widget_position(
            "display-1",
            WidgetId::HeroClock,
            WidgetPositionPatch {
                visible: Some(true),
                ..Default::default()
            },
            wa,
        );
        assert_eq!(toggled.active_scene, SceneId::Custom);
        assert!(toggled.layouts_by_display["display-1"][&WidgetId::HeroClock].visible);
    }

    #[test]
    fn resized_widgets_survive_restart_and_keep_size_until_layout_reset() {
        let tmp = TempDir::new().unwrap();
        let area = Size {
            width: 1600,
            height: 900,
        };
        let mut store = ConfigStore::with_dir(tmp.path().to_path_buf());
        store.ensure_display_layout("1", area);
        store.update_widget_position(
            "1",
            WidgetId::Spotify,
            WidgetPositionPatch {
                x: Some(151.0),
                y: Some(127.0),
                width: Some(10_000.0),
                height: Some(291.0),
                ..Default::default()
            },
            area,
        );
        drop(store);

        let mut reopened = ConfigStore::with_dir(tmp.path().to_path_buf());
        let config = reopened.ensure_display_layout("1", area);
        let resized = config.layouts_by_display["1"][&WidgetId::Spotify];
        assert_eq!((resized.x, resized.y), (16, 127));
        assert_eq!((resized.width, resized.height), (Some(1568), Some(291)));

        let hidden = reopened.update_widget_position(
            "1",
            WidgetId::Spotify,
            WidgetPositionPatch {
                visible: Some(false),
                width: Some(-1.0),
                ..Default::default()
            },
            area,
        );
        assert_eq!(
            hidden.layouts_by_display["1"][&WidgetId::Spotify],
            WidgetPosition {
                visible: false,
                ..resized
            }
        );
        let scene = reopened.apply_scene("1", area, BuiltinSceneId::Showcase);
        assert_eq!(scene.layouts_by_display["1"][&WidgetId::Spotify], resized);
        let reset = reopened.reset_layout("1", area, Some(LayoutPreset::Showcase));
        assert_eq!(
            reset.layouts_by_display["1"][&WidgetId::Spotify].width,
            None
        );
    }

    #[test]
    fn migrates_from_legacy_study_manager_read_only() {
        let tmp = TempDir::new().unwrap();
        let legacy_dir = tmp.path().join("liquid-study-manager");
        let studio_dir = tmp.path().join("liquid-desktop-studio");
        fs::create_dir_all(&legacy_dir).unwrap();

        let legacy_cfg = json!({
            "themeMode": "light",
            "glassBlur": 28,
            "city": { "name": "Da Nang", "country": "Vietnam", "lat": 16.0544, "lon": 108.2022 },
            "todos": [{ "id": "legacy-1", "text": "Study Rust", "done": false, "createdAt": 100 }],
            "pomodoroDurations": { "focusMin": 40, "shortBreakMin": 10, "longBreakMin": 20 }
        });
        let legacy_pomo = json!({
            "phase": "shortBreak",
            "running": true,
            "remainingSec": 300,
            "totalSec": 600,
            "completedToday": 3,
            "completedDate": get_local_date_string(),
            "activeTaskId": "legacy-1"
        });
        let legacy_cfg_raw = serde_json::to_string_pretty(&legacy_cfg).unwrap();
        let legacy_pomo_raw = serde_json::to_string_pretty(&legacy_pomo).unwrap();
        fs::write(legacy_dir.join("config.json"), &legacy_cfg_raw).unwrap();
        fs::write(legacy_dir.join("pomodoro.json"), &legacy_pomo_raw).unwrap();

        let mut store = ConfigStore::with_dir(studio_dir.clone());
        assert_eq!(store.get_config().theme_mode, ThemeMode::Light);
        assert_eq!(store.get_config().glass_blur, 28.0);
        assert_eq!(store.get_config().city.name, "Da Nang");
        assert_eq!(store.get_config().todos.len(), 1);
        assert_eq!(store.get_config().pomodoro_durations.focus_min, 40.0);

        let pomo = store.get_pomodoro();
        assert_eq!(pomo.phase, PomodoroPhase::ShortBreak);
        assert!(!pomo.running);
        assert_eq!(pomo.completed_today, 3);
        assert_eq!(pomo.active_task_id.as_deref(), Some("legacy-1"));

        // Verify legacy files were NOT modified
        assert_eq!(
            fs::read_to_string(legacy_dir.join("config.json")).unwrap(),
            legacy_cfg_raw
        );
        assert_eq!(
            fs::read_to_string(legacy_dir.join("pomodoro.json")).unwrap(),
            legacy_pomo_raw
        );
    }
}

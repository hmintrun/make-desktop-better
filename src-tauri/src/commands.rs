use crate::state::AppState;
use liquid_core::{
    AppConfig, BuiltinSceneId, CityResult, CityTarget, DockAction, DockActionPayload,
    DockPinnedItem, InitialStatePayload, InteractiveRect, LayoutPreset, LyricsPayload, LyricsQuery,
    MediaAction, PerformanceMode, PomodoroState, SystemControlAction, TrayIconActionKind,
    TrayIconActionPayload, WidgetId, WidgetPositionPatch, WindowKind,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State, Wry};
use tauri_plugin_dialog::DialogExt;

#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::HWND;
#[cfg(windows)]
use windows::Win32::UI::Shell::ShellExecuteW;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

/// Strictly validates external URLs against the `https:`, `http:`, and `spotify:` allowlist.
pub fn validate_external_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c == '\r' || c == '\n' || c == '\0')
    {
        return None;
    }

    let parsed = url::Url::parse(trimmed).ok()?;
    match parsed.scheme() {
        "https" | "http" => {
            if parsed.host_str().is_none_or(str::is_empty) {
                return None;
            }
            Some(parsed.to_string())
        }
        "spotify" => {
            if trimmed
                .chars()
                .any(|c| c.is_whitespace() || c == '"' || c == '\'')
            {
                return None;
            }
            Some(trimmed.to_string())
        }
        _ => None,
    }
}

#[cfg(windows)]
fn shell_open_uri(uri: &str) {
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let target: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `verb` and `target` are NUL-terminated UTF-16 slices alive for the duration of `ShellExecuteW`.
    unsafe {
        let _ = ShellExecuteW(
            HWND::default(),
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

#[cfg(not(windows))]
fn shell_open_uri(_uri: &str) {}

// ---- All 28 Tauri v2 Commands matching `src/lib/tauri-api.ts` ----

#[tauri::command]
pub fn get_initial_state(
    window: tauri::WebviewWindow<Wry>,
    state: State<'_, Arc<AppState>>,
) -> InitialStatePayload {
    state.get_initial_state(window.label())
}

#[tauri::command]
pub fn update_config(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    patch: serde_json::Value,
) -> AppConfig {
    state.update_config_patch(&app, patch)
}

#[tauri::command]
pub fn update_widget_position(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    display_key: String,
    widget_id: WidgetId,
    pos: WidgetPositionPatch,
) -> AppConfig {
    state.update_widget_position(&app, &display_key, widget_id, pos)
}

#[tauri::command]
pub fn reset_layout(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    preset: Option<LayoutPreset>,
) -> AppConfig {
    state.reset_layout(&app, preset)
}

#[tauri::command]
pub fn apply_scene(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    scene: BuiltinSceneId,
) -> AppConfig {
    state.apply_scene(&app, scene)
}

#[tauri::command]
pub async fn pick_dock_app(app: AppHandle<Wry>) -> Option<DockPinnedItem> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Chọn ứng dụng để ghim lên Liquid Dock")
        .add_filter("Ứng dụng Windows", &["exe", "lnk"])
        .add_filter("Tất cả tệp", &["*"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });

    let picked = rx.await.ok()??;
    let path: PathBuf = picked.into_path().ok()?;
    let target_path = path.to_string_lossy().to_string();
    let base_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("App")
        .to_string();

    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0u128, |d| d.as_millis());
    Some(DockPinnedItem {
        id: format!("custom-{ts_ms}"),
        name: base_name,
        target_path,
        args: None,
        icon_key: None,
        icon_data_url: None,
    })
}

#[tauri::command]
pub fn restore_taskbar(app: AppHandle<Wry>, state: State<'_, Arc<AppState>>) {
    state.restore_taskbar(&app);
}

#[tauri::command]
pub fn toggle_studio(app: AppHandle<Wry>, state: State<'_, Arc<AppState>>) -> bool {
    state.toggle_studio(&app)
}

#[tauri::command]
pub fn toggle_eco(app: AppHandle<Wry>, state: State<'_, Arc<AppState>>) -> PerformanceMode {
    state.toggle_eco(&app)
}

#[tauri::command]
pub fn switch_monitor(app: AppHandle<Wry>, state: State<'_, Arc<AppState>>, display_id: i64) {
    state.switch_monitor(&app, display_id);
}

#[tauri::command]
pub async fn search_city(
    state: State<'_, Arc<AppState>>,
    query: String,
) -> Result<Vec<CityResult>, String> {
    Ok(state.search_city(&query).await)
}

#[tauri::command]
pub async fn select_city(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    city: CityTarget,
) -> Result<(), String> {
    state.select_city(&app, city).await;
    Ok(())
}

#[tauri::command]
pub async fn refresh_weather(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    state.refresh_weather(&app, true).await;
    Ok(())
}

#[tauri::command]
pub async fn get_lyrics(
    state: State<'_, Arc<AppState>>,
    query: LyricsQuery,
) -> Result<LyricsPayload, String> {
    Ok(state.lyrics.get_lyrics(&query).await)
}

#[tauri::command]
pub fn media_action(
    state: State<'_, Arc<AppState>>,
    action: MediaAction,
    position_sec: Option<f64>,
) {
    state.media_action(action, position_sec);
}

#[tauri::command]
pub fn set_volume(state: State<'_, Arc<AppState>>, level: Option<f32>, mute: Option<bool>) {
    state.set_volume(level, mute);
}

#[tauri::command]
pub fn request_processes(state: State<'_, Arc<AppState>>) {
    state.request_processes();
}

#[tauri::command]
pub fn set_ignore_mouse(state: State<'_, Arc<AppState>>, window_kind: WindowKind, ignore: bool) {
    state.set_ignore_mouse(window_kind, ignore);
}

#[tauri::command]
pub fn set_focusable(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    window_kind: WindowKind,
    focusable: bool,
) {
    state.set_focusable(&app, window_kind, focusable);
}

#[tauri::command]
pub fn set_island_expanded(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    expanded: bool,
    from_island: Option<bool>,
) {
    state.set_island_expanded(&app, expanded, from_island.unwrap_or(false));
}

#[tauri::command]
pub fn set_dock_popover_open(state: State<'_, Arc<AppState>>, open: bool) {
    state.set_dock_popover_open(open);
}

#[tauri::command]
pub fn dock_action(
    state: State<'_, Arc<AppState>>,
    action: DockAction,
    payload: Option<DockActionPayload>,
) {
    state.dock_action(action, payload);
}

#[tauri::command]
pub fn request_dock_apps(state: State<'_, Arc<AppState>>) {
    state.request_dock_apps();
}

#[tauri::command]
pub fn request_tray_icons(state: State<'_, Arc<AppState>>, refresh: Option<bool>) {
    state.request_tray_icons(refresh.unwrap_or(false));
}

#[tauri::command]
pub fn tray_icon_action(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    id: String,
    action: TrayIconActionKind,
    screen_x: Option<i32>,
    screen_y: Option<i32>,
) {
    state.tray_icon_action(
        &app,
        TrayIconActionPayload {
            id,
            action,
            screen_x,
            screen_y,
        },
    );
}

#[tauri::command]
pub async fn dock_window_previews(
    window: tauri::WebviewWindow<Wry>,
    state: State<'_, Arc<AppState>>,
    hwnds: Vec<String>,
) -> Result<HashMap<String, String>, ()> {
    if window.label() != "dock" || hwnds.is_empty() || hwnds.len() > 32 {
        return Ok(HashMap::new());
    }
    let targets = state.dock_preview_targets(&hwnds);
    let visible_windows = targets
        .iter()
        .filter(|(_, minimized)| !minimized)
        .map(|(key, _)| key.clone())
        .collect();
    if let Some(capture) = state.dock_previews.begin_capture(visible_windows) {
        // The worker also enforces a deadline on each capture process.
        let job = tokio::task::spawn_blocking(move || capture.run());
        let _ = tokio::time::timeout(Duration::from_millis(650), job).await;
    }
    let current = state
        .dock_preview_targets(&hwnds)
        .into_iter()
        .map(|(key, _)| key)
        .collect::<Vec<_>>();
    Ok(state.dock_previews.images_for(&current))
}

#[tauri::command]
pub fn system_control(
    app: AppHandle<Wry>,
    state: State<'_, Arc<AppState>>,
    action: SystemControlAction,
    value: Option<i32>,
) {
    state.system_control(&app, action, value);
}

#[tauri::command]
pub fn request_system_status(state: State<'_, Arc<AppState>>) {
    state.request_system_status();
}

#[tauri::command]
pub fn update_pomodoro(
    window: tauri::WebviewWindow<Wry>,
    app: AppHandle<Wry>,
    app_state: State<'_, Arc<AppState>>,
    state: PomodoroState,
) {
    app_state.update_pomodoro(&app, window.label(), state);
}

#[tauri::command]
pub fn open_spotify() {
    if let Ok(appdata) = std::env::var("APPDATA") {
        let spotify_exe = PathBuf::from(appdata).join("Spotify").join("Spotify.exe");
        if spotify_exe.is_file() && std::process::Command::new(&spotify_exe).spawn().is_ok() {
            return;
        }
    }
    shell_open_uri("spotify:");
}

#[tauri::command]
pub fn open_external(url: String) {
    if let Some(safe) = validate_external_uri(&url) {
        shell_open_uri(&safe);
    }
}

#[tauri::command]
pub fn report_interactive_rects(
    window: tauri::WebviewWindow<Wry>,
    state: State<'_, Arc<AppState>>,
    window_kind: WindowKind,
    rects: Vec<InteractiveRect>,
) {
    let expected_label = match window_kind {
        WindowKind::Desktop => "desktop",
        WindowKind::Island => "island",
        WindowKind::Dock => "dock",
    };
    if window.label() == expected_label {
        state.report_interactive_rects(&window, window_kind, rects);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_uri_allowlist_blocks_unsafe_schemes() {
        assert_eq!(
            validate_external_uri("https://open.spotify.com/track/123").as_deref(),
            Some("https://open.spotify.com/track/123")
        );
        assert_eq!(
            validate_external_uri("http://localhost:5173/").as_deref(),
            Some("http://localhost:5173/")
        );
        assert_eq!(
            validate_external_uri("spotify:track:abc").as_deref(),
            Some("spotify:track:abc")
        );
        assert!(validate_external_uri("file:///C:/Windows/System32/cmd.exe").is_none());
        assert!(validate_external_uri("javascript:alert(1)").is_none());
        assert!(validate_external_uri("powershell.exe").is_none());
        assert!(validate_external_uri("spotify:track:abc \"bad\"").is_none());
        assert!(validate_external_uri("https://example.com/\r\nX-Injected: 1").is_none());
    }
}

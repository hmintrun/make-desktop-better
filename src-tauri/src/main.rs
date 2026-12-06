#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bench;
mod commands;
mod displays;
mod hit_test;
mod runtime_lock;
mod state;
mod tray;

use crate::state::AppState;
use liquid_core::{ConfigStore, WallpaperManager, WallpaperStyle};
use std::sync::Arc;
use tauri::http::{Method, Response, StatusCode};
use tauri::{Manager, RunEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(windows)]
fn enable_per_monitor_dpi_awareness() {
    use windows::Win32::UI::HiDpi::{
        SetProcessDpiAwareness, SetProcessDpiAwarenessContext,
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, PROCESS_PER_MONITOR_DPI_AWARE,
    };
    use windows::Win32::UI::WindowsAndMessaging::SetProcessDPIAware;

    // SAFETY: Setting process DPI awareness before window creation is a standard Win32 call
    // with no pointer or memory invariants.
    unsafe {
        if SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).is_ok() {
            return;
        }
        if SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE).is_ok() {
            return;
        }
        let _ = SetProcessDPIAware();
    }
}

#[cfg(not(windows))]
fn enable_per_monitor_dpi_awareness() {}

fn build_cors_error_response(status: StatusCode, body: &'static [u8]) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        .body(body.to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn wallpaper_current_cache_control(parsed_url: Option<&url::Url>) -> &'static str {
    let has_version =
        parsed_url.is_some_and(|u| u.query_pairs().any(|(k, v)| k == "v" && !v.is_empty()));
    if has_version {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    }
}

fn handle_liquid_asset_request(
    wallpaper: WallpaperManager,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    if request.method() == Method::OPTIONS {
        let resp = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, OPTIONS")
            .header("Access-Control-Allow-Headers", "*")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new()));
        responder.respond(resp);
        return;
    }

    let raw_pq = request.uri().path_and_query().map_or("/", |pq| pq.as_str());
    let parsed_url = url::Url::parse(&format!("http://liquid-asset.localhost{raw_pq}"));
    let path = parsed_url
        .as_ref()
        .map(|u| u.path().to_string())
        .unwrap_or_else(|_| request.uri().path().to_string());

    if path == "/wallpaper/current" {
        let cache_control = wallpaper_current_cache_control(parsed_url.as_ref().ok());
        let resp = match wallpaper.get_current_bytes() {
            Some((bytes, mime)) => Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", mime)
                .header("Cache-Control", cache_control)
                .header("Access-Control-Allow-Origin", "*")
                .header("X-Content-Type-Options", "nosniff")
                .body((*bytes).clone())
                .unwrap_or_else(|_| Response::new(Vec::new())),
            None => build_cors_error_response(StatusCode::NOT_FOUND, b"No active wallpaper"),
        };
        responder.respond(resp);
        return;
    }

    if path == "/wallpaper/blurred" {
        let mut blur_px: f32 = 18.0;
        let mut monitor_w: u32 = 1920;
        let mut monitor_h: u32 = 1080;
        let mut style: Option<WallpaperStyle> = None;

        if let Ok(u) = parsed_url {
            for (k, v) in u.query_pairs() {
                match k.as_ref() {
                    "blur" => {
                        if let Ok(b) = v.parse::<f32>() {
                            if b.is_finite() {
                                blur_px = b.clamp(0.0, 64.0);
                            }
                        }
                    }
                    "w" => {
                        if let Ok(w) = v.parse::<u32>() {
                            monitor_w = w.clamp(64, 7680);
                        }
                    }
                    "h" => {
                        if let Ok(h) = v.parse::<u32>() {
                            monitor_h = h.clamp(64, 4320);
                        }
                    }
                    "style" => {
                        style = Some(WallpaperStyle::parse_query(&v));
                    }
                    _ => {}
                }
            }
        }

        tauri::async_runtime::spawn(async move {
            let result = tokio::task::spawn_blocking(move || {
                wallpaper.get_blurred_jpeg(blur_px, monitor_w, monitor_h, style)
            })
            .await;

            let resp = match result {
                Ok(Ok(jpeg_bytes)) => Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Type", "image/jpeg")
                    .header("Cache-Control", "public, max-age=300")
                    .header("Access-Control-Allow-Origin", "*")
                    .header("X-Content-Type-Options", "nosniff")
                    .body(jpeg_bytes)
                    .unwrap_or_else(|_| Response::new(Vec::new())),
                _ => build_cors_error_response(
                    StatusCode::NOT_FOUND,
                    b"Unable to generate blurred wallpaper",
                ),
            };
            responder.respond(resp);
        });
        return;
    }

    responder.respond(build_cors_error_response(
        StatusCode::NOT_FOUND,
        b"Not Found",
    ));
}

fn main() {
    if let Some(code) = liquid_desktop_win32::window_previews::maybe_run_preview_cli() {
        std::process::exit(code);
    }

    // 1. Crash-safe taskbar watchdog mode (~1.5 MB RAM, 0% CPU, zero WebView2)
    if let Some(code) = liquid_desktop_win32::watchdog::maybe_run_watchdog_cli() {
        std::process::exit(code);
    }

    // 2. Headless single-shot benchmark mode (`--bench-once [--bench-out <path>]`)
    if let Some(code) = bench::maybe_run_bench_cli() {
        std::process::exit(code);
    }

    // 3. Per-Monitor DPI Awareness V2 before WebView2 / Win32 window creation
    enable_per_monitor_dpi_awareness();

    let wallpaper_manager = WallpaperManager::new();
    let protocol_wallpaper = wallpaper_manager.clone();

    let shortcut_toggle_studio =
        Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyD);
    let shortcut_toggle_eco = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyE);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(state) = app.try_state::<Arc<AppState>>() {
                state.open_control_center(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    if let Some(state) = app.try_state::<Arc<AppState>>() {
                        if shortcut == &shortcut_toggle_studio {
                            let _ = state.toggle_studio(app);
                        } else if shortcut == &shortcut_toggle_eco {
                            let _ = state.toggle_eco(app);
                        }
                    }
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(
            "liquid-asset",
            move |_ctx, request, responder| {
                handle_liquid_asset_request(protocol_wallpaper.clone(), request, responder);
            },
        )
        .setup(move |app| {
            let studio_lock = runtime_lock::StudioLock::acquire(&ConfigStore::default_user_data_dir())
                .map_err(|error| std::io::Error::new(error.kind(),
                    format!("Could not lock Liquid Desktop Studio data. Close the other runtime first: {error}")))?;
            app.manage(studio_lock);
            let app_handle = app.handle().clone();
            let state = AppState::new(app_handle.clone(), wallpaper_manager.clone());
            app.manage(Arc::clone(&state));

            // Register global shortcuts (ignore conflicts gracefully)
            let _ = app.global_shortcut().register(shortcut_toggle_studio);
            let _ = app.global_shortcut().register(shortcut_toggle_eco);

            state.initialize_and_launch(&app_handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_initial_state,
            commands::update_config,
            commands::update_widget_position,
            commands::reset_layout,
            commands::apply_scene,
            commands::pick_dock_app,
            commands::restore_taskbar,
            commands::toggle_studio,
            commands::toggle_eco,
            commands::switch_monitor,
            commands::search_city,
            commands::select_city,
            commands::refresh_weather,
            commands::get_lyrics,
            commands::media_action,
            commands::set_volume,
            commands::request_processes,
            commands::set_ignore_mouse,
            commands::set_focusable,
            commands::set_island_expanded,
            commands::set_dock_popover_open,
            commands::dock_action,
            commands::request_dock_apps,
            commands::request_tray_icons,
            commands::tray_icon_action,
            commands::dock_window_previews,
            commands::system_control,
            commands::request_system_status,
            commands::update_pomodoro,
            commands::open_spotify,
            commands::open_external,
            commands::report_interactive_rects,
        ]);

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(err) => {
            eprintln!("Failed to build Liquid Desktop Studio: {err}");
            std::process::exit(1);
        }
    };

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                if !state.is_quitting() {
                    // Prevent unintended exit when Dock window is destroyed or windows are hidden
                    api.prevent_exit();
                }
            }
        }
        RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                state.shutdown();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_current_uses_immutable_cache_when_version_query_present() {
        let versioned =
            url::Url::parse("http://liquid-asset.localhost/wallpaper/current?v=9a8b7c").unwrap();
        assert_eq!(
            wallpaper_current_cache_control(Some(&versioned)),
            "public, max-age=31536000, immutable"
        );

        let unversioned =
            url::Url::parse("http://liquid-asset.localhost/wallpaper/current").unwrap();
        assert_eq!(
            wallpaper_current_cache_control(Some(&unversioned)),
            "no-store"
        );

        let empty_version =
            url::Url::parse("http://liquid-asset.localhost/wallpaper/current?v=").unwrap();
        assert_eq!(
            wallpaper_current_cache_control(Some(&empty_version)),
            "no-store"
        );
    }
}

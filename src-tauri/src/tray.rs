use crate::state::AppState;
use liquid_core::{
    AppConfig, BuiltinSceneId, DisplayInfo, IslandMode, LayoutPreset, PerformanceMode, SceneId,
    ThemeMode,
};
use std::sync::Arc;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

pub const TRAY_ID: &str = "liquid-tray";

/// Generates a procedural 32x32 RGBA Liquid Orb tray icon with glass specular and Fresnel shading.
pub fn generate_liquid_orb_rgba(size: u32) -> Vec<u8> {
    let s = size as usize;
    let mut rgba = vec![0u8; s * s * 4];
    let cx = (f64::from(size) - 1.0) / 2.0;
    let cy = (f64::from(size) - 1.0) / 2.0;
    let radius = f64::from(size) * (13.0 / 32.0);
    let aa = (f64::from(size) * (0.75 / 32.0)).max(0.75);

    for y in 0..s {
        for x in 0..s {
            let dx = x as f64 - cx;
            let dy = y as f64 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let coverage = ((radius + aa - dist) / aa.max(1.0)).clamp(0.0, 1.0);
            if coverage <= 0.0 {
                continue;
            }

            let nx = dx / radius;
            let ny = dy / radius;
            let radial = (dist / radius).min(1.0);

            // Translucent glass cyan-sky to deep sapphire gradient
            let t = ((nx + ny + 2.0) * 0.25).clamp(0.0, 1.0);
            let mut r = 82.0 + (46.0 - 82.0) * t;
            let mut g = 208.0 + (134.0 - 208.0) * t;
            let mut b = 255.0 + (245.0 - 255.0) * t;

            // Specular crescent highlight near top-left
            let hx = nx + 0.38;
            let hy = ny + 0.42;
            let h_dist = (hx * hx + hy * hy).sqrt();
            let specular = (1.0 - h_dist / 0.58).max(0.0);
            let spec_boost = specular.powf(2.1) * 0.85;

            // Fresnel glass rim glow
            let rim = ((radial - 0.72) / 0.28).max(0.0);
            let rim_boost = rim.powf(1.4) * if ny < 0.2 { 0.55 } else { 0.25 };

            let light = (spec_boost + rim_boost).min(1.0);
            r = (r + (255.0 - r) * light).min(255.0);
            g = (g + (255.0 - g) * light).min(255.0);
            b = (b + (255.0 - b) * light).min(255.0);

            let alpha = (coverage * (0.76 + 0.22 * (1.0 - radial * 0.4) + light * 0.2) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8;

            let idx = (y * s + x) * 4;
            rgba[idx] = r.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 1] = g.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 2] = b.round().clamp(0.0, 255.0) as u8;
            rgba[idx + 3] = alpha;
        }
    }

    rgba
}

pub fn build_tray_menu(
    app: &AppHandle<Wry>,
    config: &AppConfig,
    displays: &[DisplayInfo],
    active_display: &DisplayInfo,
) -> tauri::Result<Menu<Wry>> {
    let open_cc =
        MenuItemBuilder::with_id("open-control-center", "Mở Control Center").build(app)?;
    let toggle_studio =
        CheckMenuItemBuilder::with_id("toggle-studio", "Bật Desktop Studio (Ctrl+Alt+D)")
            .checked(config.eco.studio_enabled)
            .build(app)?;

    // Scene submenu
    let scene_showcase = CheckMenuItemBuilder::with_id("scene:showcase", "Showcase (Trưng bày)")
        .checked(config.active_scene == SceneId::Showcase)
        .build(app)?;
    let scene_focus = CheckMenuItemBuilder::with_id("scene:focus", "Focus (Tập trung)")
        .checked(config.active_scene == SceneId::Focus)
        .build(app)?;
    let scene_dev = CheckMenuItemBuilder::with_id("scene:dev", "Dev (Lập trình)")
        .checked(config.active_scene == SceneId::Dev)
        .build(app)?;
    let scene_zen = CheckMenuItemBuilder::with_id("scene:zen", "Zen (Tối giản)")
        .checked(config.active_scene == SceneId::Zen)
        .build(app)?;
    let scene_menu = SubmenuBuilder::new(app, "Không gian (Scene)")
        .items(&[&scene_showcase, &scene_focus, &scene_dev, &scene_zen])
        .build()?;

    // Performance submenu
    let perf_epic = CheckMenuItemBuilder::with_id("perf:epic", "Hoành tráng (Epic)")
        .checked(config.eco.performance_mode == PerformanceMode::Epic)
        .build(app)?;
    let perf_balanced = CheckMenuItemBuilder::with_id("perf:balanced", "Cân bằng (Balanced)")
        .checked(config.eco.performance_mode == PerformanceMode::Balanced)
        .build(app)?;
    let perf_eco = CheckMenuItemBuilder::with_id("perf:ultraLight", "Siêu nhẹ (Eco • Ctrl+Alt+E)")
        .checked(config.eco.performance_mode == PerformanceMode::UltraLight)
        .build(app)?;
    let perf_menu = SubmenuBuilder::new(app, "Hiệu năng (Performance)")
        .items(&[&perf_epic, &perf_balanced, &perf_eco])
        .build()?;

    let toggle_dock = CheckMenuItemBuilder::with_id("toggle-dock", "Bật Liquid Glass Dock")
        .checked(config.dock.enabled)
        .build(app)?;
    let peek_taskbar =
        MenuItemBuilder::with_id("peek-taskbar", "Hiện tạm Taskbar Windows (8s)").build(app)?;
    let restore_taskbar =
        MenuItemBuilder::with_id("restore-taskbar", "Khôi phục Taskbar Windows gốc").build(app)?;

    let lock_label = if config.layout_locked {
        "Mở kéo thả"
    } else {
        "Khóa kéo thả"
    };
    let toggle_lock = CheckMenuItemBuilder::with_id("toggle-lock", lock_label)
        .checked(config.layout_locked)
        .build(app)?;

    // Theme submenu
    let theme_auto = CheckMenuItemBuilder::with_id("theme:auto", "Tự động (Auto)")
        .checked(config.theme_mode == ThemeMode::Auto)
        .build(app)?;
    let theme_light = CheckMenuItemBuilder::with_id("theme:light", "Sáng (Light)")
        .checked(config.theme_mode == ThemeMode::Light)
        .build(app)?;
    let theme_dark = CheckMenuItemBuilder::with_id("theme:dark", "Tối (Dark)")
        .checked(config.theme_mode == ThemeMode::Dark)
        .build(app)?;
    let theme_menu = SubmenuBuilder::new(app, "Giao diện")
        .items(&[&theme_auto, &theme_light, &theme_dark])
        .build()?;

    // Dynamic Island submenu
    let island_smart =
        CheckMenuItemBuilder::with_id("island:smart", "Tự ẩn thông minh (Khuyên dùng)")
            .checked(config.island_mode == IslandMode::Smart)
            .build(app)?;
    let island_edge = CheckMenuItemBuilder::with_id("island:edge", "Luôn gọn mép trên (Edge Peek)")
        .checked(config.island_mode == IslandMode::Edge)
        .build(app)?;
    let island_always = CheckMenuItemBuilder::with_id("island:always", "Luôn hiện")
        .checked(config.island_mode == IslandMode::Always)
        .build(app)?;
    let island_hidden = CheckMenuItemBuilder::with_id("island:hidden", "Ẩn hoàn toàn")
        .checked(config.island_mode == IslandMode::Hidden)
        .build(app)?;
    let island_menu = SubmenuBuilder::new(app, "Dynamic Island")
        .items(&[&island_smart, &island_edge, &island_always, &island_hidden])
        .build()?;

    // Monitor submenu
    let mut monitor_builder = SubmenuBuilder::new(app, "Chuyển màn hình");
    for d in displays {
        let suffix = if d.is_primary { " • Chính" } else { "" };
        let label = format!(
            "{} ({}×{}){}",
            d.label, d.work_area.width, d.work_area.height, suffix
        );
        let item = CheckMenuItemBuilder::with_id(format!("monitor:{}", d.id), label)
            .checked(d.id == active_display.id)
            .build(app)?;
        monitor_builder = monitor_builder.item(&item);
    }
    let monitor_menu = monitor_builder.build()?;

    let toggle_autostart = CheckMenuItemBuilder::with_id("toggle-autostart", "Chạy cùng Windows")
        .checked(config.autostart)
        .build(app)?;

    // Reset layout submenu
    let reset_showcase =
        MenuItemBuilder::with_id("reset:showcase", "Showcase (Mặc định)").build(app)?;
    let reset_bento = MenuItemBuilder::with_id("reset:bento", "Bento").build(app)?;
    let reset_corners =
        MenuItemBuilder::with_id("reset:corners", "Góc thoáng (Corners)").build(app)?;
    let reset_study = MenuItemBuilder::with_id("reset:study", "Học tập (Study)").build(app)?;
    let reset_menu = SubmenuBuilder::new(app, "Reset bố cục")
        .items(&[&reset_showcase, &reset_bento, &reset_corners, &reset_study])
        .build()?;

    let quit_item = MenuItemBuilder::with_id("quit", "Thoát").build(app)?;

    MenuBuilder::new(app)
        .item(&open_cc)
        .item(&toggle_studio)
        .separator()
        .item(&scene_menu)
        .item(&perf_menu)
        .item(&toggle_dock)
        .item(&peek_taskbar)
        .item(&restore_taskbar)
        .separator()
        .item(&toggle_lock)
        .item(&theme_menu)
        .item(&island_menu)
        .item(&monitor_menu)
        .separator()
        .item(&toggle_autostart)
        .item(&reset_menu)
        .separator()
        .item(&quit_item)
        .build()
}

pub fn init_tray(
    app: &AppHandle<Wry>,
    config: &AppConfig,
    displays: &[DisplayInfo],
    active_display: &DisplayInfo,
) -> tauri::Result<()> {
    let rgba = generate_liquid_orb_rgba(32);
    let icon = Image::new_owned(rgba, 32, 32);
    let menu = build_tray_menu(app, config, displays, active_display)?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Liquid Desktop Studio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| {
            let state = app_handle.state::<Arc<AppState>>();
            handle_tray_menu_action(app_handle, &state, event.id().as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_handle = tray.app_handle();
                let state = app_handle.state::<Arc<AppState>>();
                state.open_control_center(app_handle);
            }
        })
        .build(app)?;

    Ok(())
}

pub fn update_menu(
    app: &AppHandle<Wry>,
    config: &AppConfig,
    displays: &[DisplayInfo],
    active_display: &DisplayInfo,
) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, config, displays, active_display) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn handle_tray_menu_action(app: &AppHandle<Wry>, state: &Arc<AppState>, id: &str) {
    match id {
        "open-control-center" => state.open_control_center(app),
        "toggle-studio" => {
            let _ = state.toggle_studio(app);
        }
        "scene:showcase" => {
            let _ = state.apply_scene(app, BuiltinSceneId::Showcase);
        }
        "scene:focus" => {
            let _ = state.apply_scene(app, BuiltinSceneId::Focus);
        }
        "scene:dev" => {
            let _ = state.apply_scene(app, BuiltinSceneId::Dev);
        }
        "scene:zen" => {
            let _ = state.apply_scene(app, BuiltinSceneId::Zen);
        }
        "perf:epic" => state.set_performance_mode_with_toast(app, PerformanceMode::Epic),
        "perf:balanced" => state.set_performance_mode_with_toast(app, PerformanceMode::Balanced),
        "perf:ultraLight" => {
            state.set_performance_mode_with_toast(app, PerformanceMode::UltraLight)
        }
        "toggle-dock" => state.toggle_dock(app),
        "peek-taskbar" => state.peek_taskbar_with_toast(app, 8000),
        "restore-taskbar" => state.restore_taskbar(app),
        "toggle-lock" => state.toggle_layout_lock(app),
        "theme:auto" => state.set_theme_mode(app, ThemeMode::Auto),
        "theme:light" => state.set_theme_mode(app, ThemeMode::Light),
        "theme:dark" => state.set_theme_mode(app, ThemeMode::Dark),
        "island:smart" => state.set_island_mode(app, IslandMode::Smart),
        "island:edge" => state.set_island_mode(app, IslandMode::Edge),
        "island:always" => state.set_island_mode(app, IslandMode::Always),
        "island:hidden" => state.set_island_mode(app, IslandMode::Hidden),
        "toggle-autostart" => state.toggle_autostart(app),
        "reset:showcase" => {
            let _ = state.reset_layout(app, Some(LayoutPreset::Showcase));
        }
        "reset:bento" => {
            let _ = state.reset_layout(app, Some(LayoutPreset::Bento));
        }
        "reset:corners" => {
            let _ = state.reset_layout(app, Some(LayoutPreset::Corners));
        }
        "reset:study" => {
            let _ = state.reset_layout(app, Some(LayoutPreset::Study));
        }
        "quit" => {
            state.request_quit(app);
        }
        other => {
            if let Some(rest) = other.strip_prefix("monitor:") {
                if let Ok(display_id) = rest.parse::<i64>() {
                    state.switch_monitor(app, display_id);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liquid_orb_icon_has_expected_dimensions_and_alpha() {
        let rgba = generate_liquid_orb_rgba(32);
        assert_eq!(rgba.len(), 32 * 32 * 4);
        // Corner pixel should be transparent
        assert_eq!(rgba[3], 0);
        // Center pixel should be opaque bright glass cyan/blue
        let center_idx = (16 * 32 + 16) * 4;
        assert!(rgba[center_idx + 3] > 180);
        assert!(rgba[center_idx + 2] > rgba[center_idx]);
    }
}

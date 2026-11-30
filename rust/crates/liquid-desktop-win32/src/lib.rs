//! Native Win32 desktop shell integration for Liquid Desktop Studio.
//!
//! Modules:
//! - [`window_pinner`]: Desktop Z-order pinning, WebView2 chrome/click-through/focus helpers,
//!   and event-driven workspace visibility/obstruction tracking.
//! - [`dock_tracker`]: Real-time `SetWinEventHook` running window tracker, pinned `.lnk`
//!   scanner, UWP `ApplicationFrameHost` resolver, 48x48 PNG icon cache, and window actions.
//! - [`taskbar`]: Windows 11 hybrid auto-hide, accent policy, alignment/search Registry
//!   controls, and temporary taskbar peek.
//! - [`watchdog`]: Self-spawning crash-safe `--taskbar-watchdog` daemon.
//! - [`system_controls`]: Native Wi-Fi, Ethernet, Bluetooth, CoreAudio output device,
//!   fast `\\.\LCD` `DeviceIoControl` brightness (with WMI fallback), and shell control actions.

pub mod dock_tracker;
pub mod system_controls;
pub mod taskbar;
pub mod tray_monitor;
pub mod watchdog;
pub mod window_pinner;
pub mod window_previews;

pub use dock_tracker::{
    bgra_to_rgba, detect_curated_icon_key, encode_bgra_to_png_data_url, encode_rgba_to_png,
    infer_uwp_process_name_from_title, make_stable_pin_id, try_extract_msix_aumid, DockAppTracker,
    DockSnapshotCallback,
};
pub use system_controls::{
    clamp_brightness, decode_ssid_bytes, is_virtual_ethernet_adapter, SystemControls,
    SystemStatusCallback,
};
pub use taskbar::{
    find_explorer_taskbar_hwnd, restore_taskbar_state, TaskbarManager, TaskbarOriginalState,
    TaskbarStateCallback, TaskbarStateEvent,
};
pub use tray_monitor::{
    build_tray_icon_key, format_tray_app_title, is_fallback_tray_candidate, is_png_bytes,
    parse_notify_icon_rect_data, parse_shell_tray_data, png_bytes_to_data_url,
    ParsedShellTrayMessage, SystemTrayMonitor, TrayIconsCallback,
};
pub use watchdog::{
    build_watchdog_args, maybe_run_watchdog_cli, parse_watchdog_args, run_watchdog, WatchdogConfig,
    WATCHDOG_FLAG,
};
pub use window_pinner::{
    evaluate_workspace_visibility_from_candidates, is_ignored_window_class, WinRect,
    WindowCandidate, WindowPinner, WorkspaceVisibilityCallback, WorkspaceVisibilityEvent,
    WorkspaceZonesConfig,
};

use liquid_core::{AppConfig, DisplayInfo, DisplayRect};
use std::mem::size_of;

#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::{BOOL, LPARAM, RECT, TRUE};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, DISPLAY_DEVICEW, HDC, HMONITOR,
    MONITORINFO, MONITORINFOEXW,
};
#[cfg(windows)]
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;

/// Display geometry containing both DIP `DisplayInfo` (for React/layout) and exact
/// physical-pixel rects (for multi-DPI Win32 `SetWindowPos` and `GetCursorPos` hit-testing).
#[derive(Debug, Clone, PartialEq)]
pub struct PhysicalDisplayInfo {
    pub info: DisplayInfo,
    pub phys_bounds: DisplayRect,
    pub phys_work_area: DisplayRect,
}

impl PhysicalDisplayInfo {
    /// Returns the effective DIP work area: full monitor bounds when hybrid taskbar auto-hide
    /// is active, otherwise the OS work area.
    pub fn effective_work_area_dip(&self, effective_auto_hide: bool) -> DisplayRect {
        if effective_auto_hide {
            self.info.bounds
        } else {
            self.info.work_area
        }
    }

    /// Returns the effective physical-pixel work area matching `effective_work_area_dip`.
    pub fn effective_work_area_phys(&self, effective_auto_hide: bool) -> DisplayRect {
        if effective_auto_hide {
            self.phys_bounds
        } else {
            self.phys_work_area
        }
    }

    /// Converts a DIP rectangle positioned relative to this monitor's DIP coordinate space
    /// into exact physical screen pixels without cross-monitor DPI scaling drift.
    pub fn dip_rect_to_physical(&self, dip: DisplayRect) -> DisplayRect {
        let sf = sanitize_scale_factor(self.info.scale_factor);
        let dx = f64::from(dip.x - self.info.bounds.x);
        let dy = f64::from(dip.y - self.info.bounds.y);
        DisplayRect {
            x: self.phys_bounds.x + (dx * sf).round() as i32,
            y: self.phys_bounds.y + (dy * sf).round() as i32,
            width: (f64::from(dip.width) * sf).round().max(1.0) as i32,
            height: (f64::from(dip.height) * sf).round().max(1.0) as i32,
        }
    }

    /// Converts a physical screen point `(phys_x, phys_y)` into this monitor's DIP coordinates.
    pub fn physical_point_to_dip(&self, phys_x: i32, phys_y: i32) -> (f64, f64) {
        let sf = sanitize_scale_factor(self.info.scale_factor);
        let dip_x = f64::from(self.info.bounds.x) + f64::from(phys_x - self.phys_bounds.x) / sf;
        let dip_y = f64::from(self.info.bounds.y) + f64::from(phys_y - self.phys_bounds.y) / sf;
        (dip_x, dip_y)
    }

    /// Produces a frontend `DisplayInfo` with `work_area` adjusted for effective taskbar auto-hide.
    pub fn with_effective_work_area(&self, cfg: &AppConfig) -> DisplayInfo {
        let effective_auto_hide = is_effective_taskbar_auto_hide(cfg);
        DisplayInfo {
            work_area: self.effective_work_area_dip(effective_auto_hide),
            ..self.info.clone()
        }
    }
}

pub fn is_effective_taskbar_auto_hide(cfg: &AppConfig) -> bool {
    cfg.eco.studio_enabled
        && cfg.dock.enabled
        && cfg.dock.mode != liquid_core::DockMode::Hidden
        && cfg.taskbar.hybrid_auto_hide
}

pub fn sanitize_scale_factor(sf: f64) -> f64 {
    if sf.is_finite() && sf > 0.25 && sf <= 8.0 {
        sf
    } else {
        1.0
    }
}

fn stable_display_id(device_name: &str, index: usize) -> i64 {
    let seed = if device_name.trim().is_empty() {
        format!("DISPLAY_{index}")
    } else {
        device_name.trim().to_ascii_uppercase()
    };
    // Deterministic FNV-1a 64-bit hash masked to JS MAX_SAFE_INTEGER positive 52-bit range
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in seed.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let masked = (hash & 0x000f_ffff_ffff_ffff).max(1);
    masked as i64
}

fn phys_rect_to_dip(phys: DisplayRect, sf: f64) -> DisplayRect {
    let scale = sanitize_scale_factor(sf);
    DisplayRect {
        x: (f64::from(phys.x) / scale).round() as i32,
        y: (f64::from(phys.y) / scale).round() as i32,
        width: (f64::from(phys.width) / scale).round().max(1.0) as i32,
        height: (f64::from(phys.height) / scale).round().max(1.0) as i32,
    }
}

fn fallback_display() -> PhysicalDisplayInfo {
    let bounds = DisplayRect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let work_area = DisplayRect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1032,
    };
    PhysicalDisplayInfo {
        info: DisplayInfo {
            id: 1,
            label: "Màn hình 1".to_string(),
            is_primary: true,
            bounds,
            work_area,
            scale_factor: 1.0,
        },
        phys_bounds: bounds,
        phys_work_area: work_area,
    }
}

#[cfg(windows)]
fn utf16_z_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end]).trim().to_string()
}

#[cfg(windows)]
fn resolve_monitor_friendly_label(device_name_w: &[u16], index: usize) -> String {
    let mut dd = DISPLAY_DEVICEW {
        cb: size_of::<DISPLAY_DEVICEW>() as u32,
        ..DISPLAY_DEVICEW::default()
    };
    // SAFETY: `device_name_w` is a NUL-terminated UTF-16 buffer from `MONITORINFOEXW.szDevice`
    // and `dd.cb` is properly initialized to `size_of::<DISPLAY_DEVICEW>()`.
    let ok = unsafe { EnumDisplayDevicesW(PCWSTR(device_name_w.as_ptr()), 0, &mut dd, 0) };
    if ok.as_bool() {
        let name = utf16_z_to_string(&dd.DeviceString);
        if !name.is_empty() && !name.eq_ignore_ascii_case("Generic PnP Monitor") {
            return name;
        }
    }
    format!("Màn hình {}", index + 1)
}

#[cfg(windows)]
struct EnumCollector {
    items: Vec<PhysicalDisplayInfo>,
}

#[cfg(windows)]
unsafe extern "system" fn monitor_enum_proc(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _clip_rect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    if lparam.0 == 0 {
        return TRUE;
    }
    // SAFETY: `lparam` carries a valid `&mut EnumCollector` pointer owned by `enumerate_displays`
    // for the synchronous duration of `EnumDisplayMonitors`.
    let collector = unsafe { &mut *(lparam.0 as *mut EnumCollector) };

    let mut mi = MONITORINFOEXW {
        monitorInfo: MONITORINFO {
            cbSize: size_of::<MONITORINFOEXW>() as u32,
            ..MONITORINFO::default()
        },
        ..MONITORINFOEXW::default()
    };

    // SAFETY: `mi.monitorInfo.cbSize` is initialized to `size_of::<MONITORINFOEXW>()`.
    let got_info = unsafe {
        GetMonitorInfoW(
            hmonitor,
            (&mut mi as *mut MONITORINFOEXW).cast::<MONITORINFO>(),
        )
    };
    if !got_info.as_bool() {
        return TRUE;
    }

    let mut dpi_x: u32 = 96;
    let mut dpi_y: u32 = 96;
    // SAFETY: `hmonitor` is a valid monitor handle provided by `EnumDisplayMonitors`.
    let dpi_res = unsafe { GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) };
    let scale_factor = if dpi_res.is_ok() && dpi_x > 0 {
        sanitize_scale_factor(f64::from(dpi_x) / 96.0)
    } else {
        1.0
    };

    let rc = mi.monitorInfo.rcMonitor;
    let rcw = mi.monitorInfo.rcWork;
    let phys_bounds = DisplayRect {
        x: rc.left,
        y: rc.top,
        width: (rc.right - rc.left).max(1),
        height: (rc.bottom - rc.top).max(1),
    };
    let phys_work_area = DisplayRect {
        x: rcw.left,
        y: rcw.top,
        width: (rcw.right - rcw.left).max(1),
        height: (rcw.bottom - rcw.top).max(1),
    };

    let dip_bounds = phys_rect_to_dip(phys_bounds, scale_factor);
    let dip_work_area = phys_rect_to_dip(phys_work_area, scale_factor);
    let idx = collector.items.len();
    let dev_name = utf16_z_to_string(&mi.szDevice);
    let label = resolve_monitor_friendly_label(&mi.szDevice, idx);
    let is_primary = (mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0;

    collector.items.push(PhysicalDisplayInfo {
        info: DisplayInfo {
            id: stable_display_id(&dev_name, idx),
            label,
            is_primary,
            bounds: dip_bounds,
            work_area: dip_work_area,
            scale_factor,
        },
        phys_bounds,
        phys_work_area,
    });

    TRUE
}

/// Enumerates all active Windows monitors with physical-pixel geometry and per-monitor DPI.
pub fn enumerate_displays() -> Vec<PhysicalDisplayInfo> {
    #[cfg(windows)]
    {
        let mut collector = EnumCollector { items: Vec::new() };
        // SAFETY: `monitor_enum_proc` executes synchronously before `EnumDisplayMonitors` returns,
        // so the mutable pointer to `collector` remains valid for the entire call.
        let _ = unsafe {
            EnumDisplayMonitors(
                HDC::default(),
                None,
                Some(monitor_enum_proc),
                LPARAM((&mut collector as *mut EnumCollector) as isize),
            )
        };
        if !collector.items.is_empty() {
            // Sort primary first, then left-to-right for deterministic tray menu ordering.
            collector.items.sort_by(|a, b| {
                b.info
                    .is_primary
                    .cmp(&a.info.is_primary)
                    .then_with(|| a.phys_bounds.x.cmp(&b.phys_bounds.x))
                    .then_with(|| a.phys_bounds.y.cmp(&b.phys_bounds.y))
            });
            return collector.items;
        }
    }

    vec![fallback_display()]
}

/// Picks the configured active display, falling back to primary or the first enumerated display.
pub fn select_active_display(
    displays: &[PhysicalDisplayInfo],
    preferred_id: Option<i64>,
) -> PhysicalDisplayInfo {
    if let Some(pid) = preferred_id {
        if let Some(found) = displays.iter().find(|d| d.info.id == pid) {
            return found.clone();
        }
    }
    displays
        .iter()
        .find(|d| d.info.is_primary)
        .or_else(|| displays.first())
        .cloned()
        .unwrap_or_else(fallback_display)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dip_to_physical_roundtrips_at_mixed_dpi_and_negative_origin() {
        let disp = PhysicalDisplayInfo {
            info: DisplayInfo {
                id: 42,
                label: "Secondary".to_string(),
                is_primary: false,
                bounds: DisplayRect {
                    x: -1707,
                    y: 0,
                    width: 1707,
                    height: 960,
                },
                work_area: DisplayRect {
                    x: -1707,
                    y: 0,
                    width: 1707,
                    height: 920,
                },
                scale_factor: 1.5,
            },
            phys_bounds: DisplayRect {
                x: -2560,
                y: 0,
                width: 2560,
                height: 1440,
            },
            phys_work_area: DisplayRect {
                x: -2560,
                y: 0,
                width: 2560,
                height: 1380,
            },
        };

        let island_dip = DisplayRect {
            x: -1707 + (1707 - 520) / 2,
            y: 0,
            width: 520,
            height: 380,
        };
        let phys = disp.dip_rect_to_physical(island_dip);
        assert_eq!(phys.width, 780);
        assert_eq!(phys.height, 570);
        assert!(phys.x > -2560 && phys.x + phys.width < 0);

        let (back_x, back_y) = disp.physical_point_to_dip(phys.x, phys.y);
        assert!((back_x - f64::from(island_dip.x)).abs() <= 1.0);
        assert!((back_y - f64::from(island_dip.y)).abs() <= 1.0);
    }

    #[test]
    fn live_monitor_enumeration_returns_valid_primary() {
        let displays = enumerate_displays();
        assert!(!displays.is_empty());
        let active = select_active_display(&displays, None);
        assert!(active.phys_bounds.width > 0);
        assert!(active.phys_bounds.height > 0);
        assert!(active.info.scale_factor > 0.0);
    }
}

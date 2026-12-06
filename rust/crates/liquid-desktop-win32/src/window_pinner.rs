//! Native Win32 window pinning, WebView2 style helpers, and event-driven
//! workspace obstruction/occlusion/fullscreen detection.

use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::ffi::c_void;
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{BOOL, COLORREF, HWND, LPARAM, RECT, TRUE, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CLOAKED,
    DWMWA_COLOR_NONE, DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND, DWM_WINDOW_CORNER_PREFERENCE,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetForegroundWindow,
    GetLayeredWindowAttributes, GetMessageW, GetShellWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowTextLengthW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, IsZoomed,
    KillTimer, PeekMessageW, PostThreadMessageW, SetForegroundWindow, SetTimer, SetWindowLongPtrW,
    SetWindowPos, ShowWindowAsync, TranslateMessage, EVENT_OBJECT_CLOAKED, EVENT_OBJECT_CREATE,
    EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_UNCLOAKED,
    EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART,
    EVENT_SYSTEM_MOVESIZEEND, GWLP_HWNDPARENT, GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM, HWND_TOPMOST,
    LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, MSG, OBJID_WINDOW, PM_NOREMOVE, SWP_ASYNCWINDOWPOS,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE,
    WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WM_QUIT, WM_TIMER, WS_CAPTION, WS_EX_APPWINDOW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_THICKFRAME,
};

const FALLBACK_TIMER_MS: u32 = 5_000;
const LOCATION_DEBOUNCE_MS: u32 = 40;

/// Exact set of system/shell window classes ignored during workspace visibility
/// and dock window scans (ported 1:1 from `native/WindowPinner.cs`).
const IGNORED_WINDOW_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "EdgeUiInputTopWndClass",
    "NativeHWNDHost",
    "DummyDWMListenerWindow",
    "ForegroundStaging",
    "ApplicationManager_DesktopShellWindow",
    "TaskListThumbnailWnd",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "Xaml_WindowedPopupClass",
];

/// Returns `true` if `class_name` belongs to the ignored Windows shell/system class set.
pub fn is_ignored_window_class(class_name: &str) -> bool {
    IGNORED_WINDOW_CLASSES
        .iter()
        .any(|ignored| ignored.eq_ignore_ascii_case(class_name))
}

/// Physical screen-space rectangle matching Win32 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WinRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl WinRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x.saturating_add(width),
            bottom: y.saturating_add(height),
        }
    }

    pub const fn is_valid(self) -> bool {
        self.right > self.left && self.bottom > self.top
    }

    pub const fn width(self) -> i32 {
        self.right.saturating_sub(self.left)
    }

    pub const fn height(self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    pub const fn area(self) -> i64 {
        if !self.is_valid() {
            0
        } else {
            (self.width() as i64) * (self.height() as i64)
        }
    }

    pub const fn intersects(self, other: Self) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }

    pub fn intersection(self, other: Self) -> Option<Self> {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right);
        let bottom = self.bottom.min(other.bottom);
        let rect = Self {
            left,
            top,
            right,
            bottom,
        };
        if rect.is_valid() {
            Some(rect)
        } else {
            None
        }
    }
}

impl From<RECT> for WinRect {
    fn from(r: RECT) -> Self {
        Self {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
        }
    }
}

/// Workspace visibility / obstruction snapshot emitted by [`WindowPinner`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceVisibilityEvent {
    pub island_obstructed: bool,
    pub dock_obstructed: bool,
    pub desktop_occluded: bool,
    pub fullscreen_active: bool,
}

/// Configuration of owned windows and monitored physical-pixel zones.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceZonesConfig {
    pub desktop_hwnd: isize,
    pub island_hwnd: isize,
    pub dock_hwnd: isize,
    pub display_bounds: WinRect,
    pub island_zone: WinRect,
    pub dock_zone: WinRect,
}

/// Pure representation of a candidate top-level window for obstruction math.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowCandidate {
    pub rect: WinRect,
    pub is_zoomed: bool,
    pub is_foreground: bool,
    pub has_caption_or_thickframe: bool,
}

/// Pure obstruction/occlusion/fullscreen evaluator matching `WindowPinner.cs` rules.
pub fn evaluate_workspace_visibility_from_candidates(
    display_bounds: Option<WinRect>,
    island_zone: Option<WinRect>,
    dock_zone: Option<WinRect>,
    candidates: &[WindowCandidate],
) -> WorkspaceVisibilityEvent {
    let mut result = WorkspaceVisibilityEvent::default();

    let display = display_bounds.filter(|r| r.area() > 0);
    let island = island_zone.filter(|r| r.is_valid());
    let dock = dock_zone.filter(|r| r.is_valid());

    let display_width = display.map_or(0, WinRect::width);
    let display_height = display.map_or(0, WinRect::height);
    let display_area = display.map_or(0, WinRect::area);

    let mut seen_top_normal_on_display = false;

    for cand in candidates {
        let width = cand.rect.width();
        let height = cand.rect.height();
        if width < 120 || height < 80 {
            continue;
        }

        if let Some(iz) = island {
            if !result.island_obstructed && cand.rect.intersects(iz) {
                result.island_obstructed = true;
            }
        }

        if let Some(dz) = dock {
            if !result.dock_obstructed && cand.rect.intersects(dz) {
                result.dock_obstructed = true;
            }
        }

        if let Some(db) = display {
            if let Some(overlap) = cand.rect.intersection(db) {
                let overlap_area = overlap.area();
                let area_ratio = (overlap_area as f64) / (display_area as f64);

                if !result.desktop_occluded {
                    if area_ratio >= 0.72 {
                        result.desktop_occluded = true;
                    } else if cand.is_zoomed {
                        let center_x = cand.rect.left.saturating_add(cand.rect.right) / 2;
                        let center_y = cand.rect.top.saturating_add(cand.rect.bottom) / 2;
                        let center_on_display = center_x >= db.left
                            && center_x < db.right
                            && center_y >= db.top
                            && center_y < db.bottom;
                        if center_on_display || area_ratio >= 0.40 {
                            result.desktop_occluded = true;
                        }
                    }
                }

                if !result.fullscreen_active && (cand.is_foreground || !seen_top_normal_on_display)
                {
                    let width_ratio = (overlap.width() as f64) / (display_width as f64);
                    let height_ratio = (overlap.height() as f64) / (display_height as f64);
                    if width_ratio >= 0.99 && height_ratio >= 0.99 {
                        let is_maximized_with_chrome =
                            cand.is_zoomed && cand.has_caption_or_thickframe;
                        if !is_maximized_with_chrome {
                            result.fullscreen_active = true;
                            result.desktop_occluded = true;
                        }
                    }
                }

                seen_top_normal_on_display = true;
            }
        }

        let island_done = island.is_none() || result.island_obstructed;
        let dock_done = dock.is_none() || result.dock_obstructed;
        let display_done =
            display.is_none() || (result.desktop_occluded && result.fullscreen_active);
        if island_done && dock_done && display_done {
            break;
        }
    }

    result
}

/// Callback invoked whenever workspace visibility state changes (or on forced evaluation).
pub type WorkspaceVisibilityCallback = Arc<dyn Fn(WorkspaceVisibilityEvent) + Send + Sync>;

#[derive(Default)]
struct PinnerInner {
    pinned_hwnd: isize,
    disabled: bool,
    island_hwnd: isize,
    dock_hwnd: isize,
    own_pid: u32,
    display_bounds: Option<WinRect>,
    island_zone: Option<WinRect>,
    dock_zone: Option<WinRect>,
    last_visibility: Option<WorkspaceVisibilityEvent>,
    hook_thread: Option<JoinHandle<()>>,
}

struct PinnerShared {
    inner: Mutex<PinnerInner>,
    callback: WorkspaceVisibilityCallback,
    hook_thread_id: AtomicU32,
    disposed: AtomicBool,
}

thread_local! {
    static DEBOUNCE_TIMER: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static ACTIVE_PINNER: RefCell<Option<Arc<PinnerShared>>> = const { RefCell::new(None) };
}

/// Native Win32 Desktop window pinner, WebView2 style helper, and workspace visibility monitor.
pub struct WindowPinner {
    shared: Arc<PinnerShared>,
}

impl WindowPinner {
    /// Creates a new `WindowPinner` with a visibility event callback.
    pub fn new<F>(on_visibility: F) -> Self
    where
        F: Fn(WorkspaceVisibilityEvent) + Send + Sync + 'static,
    {
        Self {
            shared: Arc::new(PinnerShared {
                inner: Mutex::new(PinnerInner {
                    own_pid: std::process::id(),
                    ..PinnerInner::default()
                }),
                callback: Arc::new(on_visibility),
                hook_thread_id: AtomicU32::new(0),
                disposed: AtomicBool::new(false),
            }),
        }
    }

    /// Creates a `WindowPinner` whose visibility callback is a no-op.
    pub fn new_noop() -> Self {
        Self::new(|_| {})
    }

    /// Returns the tracked process ID of the application's owned windows.
    pub fn own_pid(&self) -> u32 {
        self.shared
            .inner
            .lock()
            .map(|guard| guard.own_pid)
            .unwrap_or_else(|e| e.into_inner().own_pid)
    }

    /// Returns `true` if `hwnd` is one of the registered Desktop, Island, or Dock windows.
    pub fn is_own_hwnd(&self, hwnd: isize) -> bool {
        if hwnd == 0 {
            return false;
        }
        let guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        hwnd == guard.pinned_hwnd || hwnd == guard.island_hwnd || hwnd == guard.dock_hwnd
    }

    /// Returns the most recently evaluated [`WorkspaceVisibilityEvent`], if any.
    pub fn last_visibility(&self) -> Option<WorkspaceVisibilityEvent> {
        let guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        guard.last_visibility
    }

    /// Strips native window chrome, hides the window from taskbar/Alt-Tab (`WS_EX_TOOLWINDOW`),
    /// disables Windows 11 rounded corners and border color, and positions at top-most or bottom.
    pub fn strip_chrome(&self, hwnd_raw: isize, keep_top_most: bool) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };

        self.capture_pid_if_missing(hwnd);

        // SAFETY: `hwnd` was validated with `IsWindow`. Standard GWL_EXSTYLE, DWM attributes,
        // and SetWindowPos calls operate safely on a live HWND.
        unsafe {
            let mut ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            ex_style |= WS_EX_TOOLWINDOW.0 as isize;
            ex_style &= !(WS_EX_APPWINDOW.0 as isize);
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);

            let corner_pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corner_pref as *const DWM_WINDOW_CORNER_PREFERENCE).cast::<c_void>(),
                size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            );

            let border_color = COLORREF(DWMWA_COLOR_NONE);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                (&border_color as *const COLORREF).cast::<c_void>(),
                size_of::<COLORREF>() as u32,
            );

            let z_order = if keep_top_most {
                HWND_TOPMOST
            } else {
                HWND_BOTTOM
            };
            let _ = SetWindowPos(
                hwnd,
                z_order,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    /// Moves and resizes a window in physical pixels without activating it.
    pub fn set_window_rect(&self, hwnd_raw: isize, x: i32, y: i32, w: i32, h: i32, top_most: bool) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };

        self.capture_pid_if_missing(hwnd);

        // SAFETY: `hwnd` is a validated live HWND.
        unsafe {
            let z_order = if top_most { HWND_TOPMOST } else { HWND_BOTTOM };
            let _ = SetWindowPos(hwnd, z_order, x, y, w, h, SWP_NOACTIVATE);
        }
    }

    /// Cleanly toggles `WS_EX_TRANSPARENT | WS_EX_LAYERED` click-through while preserving
    /// `WS_EX_TOOLWINDOW`. When `ignore == false`, both `WS_EX_TRANSPARENT` and `WS_EX_LAYERED`
    /// are cleared (matching `tao`'s `IGNORE_CURSOR_EVENT` behavior) so WebView2 DWM transparency
    /// stays intact. Performs no Win32 mutation if already in target state.
    pub fn set_click_through(&self, hwnd_raw: isize, ignore: bool) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };

        // Updating the extended style is sufficient for layered-window hit testing.
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let mut desired = ex_style | (WS_EX_TOOLWINDOW.0 as isize);
            if ignore {
                desired |= (WS_EX_TRANSPARENT.0 as isize) | (WS_EX_LAYERED.0 as isize);
            } else {
                desired &= !((WS_EX_TRANSPARENT.0 as isize) | (WS_EX_LAYERED.0 as isize));
            }

            if desired == ex_style {
                return;
            }

            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE
                    | SWP_NOSIZE
                    | SWP_NOZORDER
                    | SWP_NOACTIVATE
                    | SWP_FRAMECHANGED
                    | SWP_ASYNCWINDOWPOS,
            );
        }
    }

    /// Toggles `WS_EX_NOACTIVATE` for WebView2 overlay windows, focusing or blurring cleanly.
    pub fn set_focusable(&self, hwnd_raw: isize, focusable: bool, top_most: bool) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };

        // SAFETY: `hwnd` is validated with `IsWindow`. Modifying `WS_EX_NOACTIVATE` and
        // managing foreground focus are standard Win32 operations.
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let desired = if focusable {
                ex_style & !(WS_EX_NOACTIVATE.0 as isize)
            } else {
                ex_style | (WS_EX_NOACTIVATE.0 as isize)
            };

            if desired != ex_style {
                let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
            }

            let z_order = if top_most { HWND_TOPMOST } else { HWND_BOTTOM };
            if focusable {
                let _ = SetWindowPos(
                    hwnd,
                    z_order,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED,
                );
                let _ = SetForegroundWindow(hwnd);
            } else {
                let _ = SetWindowPos(
                    hwnd,
                    z_order,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
                if GetForegroundWindow() == hwnd {
                    let shell = find_desktop_owner_hwnd();
                    if !shell.0.is_null() && shell != hwnd {
                        let _ = SetForegroundWindow(shell);
                    }
                }
            }
        }
    }

    /// Pins the desktop widget canvas behind desktop icons (`Progman` / `GetShellWindow`),
    /// strips its chrome, and starts the WinEvent hook thread.
    pub fn pin_desktop(&self, hwnd_raw: isize) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };

        {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            guard.pinned_hwnd = hwnd_raw;
            capture_pid_into(&mut guard, hwnd);

            // SAFETY: `hwnd` is validated; `find_desktop_owner_hwnd` returns Progman/Shell HWND.
            unsafe {
                let owner = find_desktop_owner_hwnd();
                if !owner.0.is_null() && owner != hwnd {
                    let _ = SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner.0 as isize);
                }
            }
        }

        self.strip_chrome(hwnd_raw, false);
        self.ensure_hook_thread();
    }

    /// Keeps the desktop canvas visible (un-minimized) and parked at `HWND_BOTTOM`.
    pub fn keep_bottom(&self, hwnd_raw: isize) {
        let guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.disabled && guard.pinned_hwnd != 0 {
            let raw = if hwnd_raw == 0 {
                guard.pinned_hwnd
            } else {
                hwnd_raw
            };
            keep_hwnd_at_bottom(raw);
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.disabled = !enabled;
    }

    /// Updates just the island zone rectangle and triggers an immediate evaluation.
    pub fn set_island_zone(&self, island_hwnd: isize, zone: WinRect) {
        if !zone.is_valid() {
            return;
        }

        {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            if let Some(h) = valid_hwnd(island_hwnd) {
                guard.island_hwnd = island_hwnd;
                capture_pid_into(&mut guard, h);
            }
            guard.island_zone = Some(zone);
        }

        self.ensure_hook_thread();
        let _ = self.evaluate_obstruction(true);
    }

    /// Configures all workspace HWNDs and physical-pixel zones, starting the hook thread
    /// and emitting an immediate visibility snapshot.
    pub fn set_workspace_zones(&self, config: WorkspaceZonesConfig) {
        let should_hook = {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };

            if let Some(h) = valid_hwnd(config.desktop_hwnd) {
                guard.pinned_hwnd = config.desktop_hwnd;
                capture_pid_into(&mut guard, h);
            } else {
                guard.pinned_hwnd = 0;
            }
            if let Some(h) = valid_hwnd(config.island_hwnd) {
                guard.island_hwnd = config.island_hwnd;
                capture_pid_into(&mut guard, h);
            }
            if let Some(h) = valid_hwnd(config.dock_hwnd) {
                guard.dock_hwnd = config.dock_hwnd;
                capture_pid_into(&mut guard, h);
            } else {
                guard.dock_hwnd = 0;
            }

            guard.display_bounds = config
                .display_bounds
                .is_valid()
                .then_some(config.display_bounds);
            guard.island_zone = config.island_zone.is_valid().then_some(config.island_zone);
            guard.dock_zone = config.dock_zone.is_valid().then_some(config.dock_zone);

            guard.display_bounds.is_some()
                || guard.island_zone.is_some()
                || guard.dock_zone.is_some()
        };

        if should_hook {
            self.ensure_hook_thread();
        }
        let _ = self.evaluate_obstruction(true);
    }

    /// Scans the live Windows Z-order and evaluates obstruction/occlusion/fullscreen state.
    pub fn evaluate_obstruction(&self, force_emit: bool) -> WorkspaceVisibilityEvent {
        evaluate_shared(&self.shared, force_emit)
    }

    /// Cleanly terminates the background WinEvent hook thread.
    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }

        let tid = self.shared.hook_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_QUIT to our own Win32 message-pump thread causes `GetMessageW`
            // to return 0 and exit cleanly.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }

        let handle = {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            guard.hook_thread.take()
        };

        if let Some(join_handle) = handle {
            if join_handle.thread().id() != thread::current().id() {
                let _ = join_handle.join();
            }
        }
    }

    fn capture_pid_if_missing(&self, hwnd: HWND) {
        let mut guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if guard.own_pid == 0 {
            capture_pid_into(&mut guard, hwnd);
        }
    }

    fn ensure_hook_thread(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let mut guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if guard.hook_thread.is_some() || self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let shared = Arc::clone(&self.shared);
        let (tx, rx) = mpsc::sync_channel::<u32>(1);

        if let Ok(handle) = thread::Builder::new()
            .name("liquid-window-pinner".to_string())
            .spawn(move || hook_message_loop(shared, tx))
        {
            guard.hook_thread = Some(handle);
            drop(guard);
            if let Ok(tid) = rx.recv() {
                self.shared.hook_thread_id.store(tid, Ordering::Release);
            }
        }
    }
}

impl Drop for WindowPinner {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn valid_hwnd(raw: isize) -> Option<HWND> {
    if raw == 0 {
        return None;
    }
    let hwnd = HWND(raw as *mut c_void);
    // SAFETY: `IsWindow` safely validates whether an arbitrary HWND is a live window handle.
    if unsafe { IsWindow(hwnd).as_bool() } {
        Some(hwnd)
    } else {
        None
    }
}

fn capture_pid_into(inner: &mut PinnerInner, hwnd: HWND) {
    let mut pid: u32 = 0;
    // SAFETY: `hwnd` is a live window handle and `&mut pid` is a valid out-pointer.
    let tid = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if tid != 0 && pid != 0 {
        inner.own_pid = pid;
    }
}

fn find_desktop_owner_hwnd() -> HWND {
    // SAFETY: These are read-only Win32 queries using a static UTF-16 string.
    unsafe {
        let progman =
            FindWindowW(w!("Progman"), PCWSTR::null()).unwrap_or_else(|_| HWND::default());
        if !progman.0.is_null() {
            progman
        } else {
            GetShellWindow()
        }
    }
}

fn keep_hwnd_at_bottom(pinned_hwnd: isize) {
    let Some(target) = valid_hwnd(pinned_hwnd) else {
        return;
    };
    // SAFETY: The validated target is repositioned without blocking its owner thread.
    unsafe {
        if IsIconic(target).as_bool() || !IsWindowVisible(target).as_bool() {
            let _ = ShowWindowAsync(target, SW_SHOWNOACTIVATE);
        }
        let _ = SetWindowPos(
            target,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        );
    }
}

fn evaluate_shared(shared: &Arc<PinnerShared>, force_emit: bool) -> WorkspaceVisibilityEvent {
    if shared.disposed.load(Ordering::Acquire) {
        return WorkspaceVisibilityEvent::default();
    }

    let (display_bounds, island_zone, dock_zone, pinned_hwnd, island_hwnd, dock_hwnd, own_pid) = {
        let guard = match shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if guard.display_bounds.is_none()
            && guard.island_zone.is_none()
            && guard.dock_zone.is_none()
        {
            return WorkspaceVisibilityEvent::default();
        }
        (
            guard.display_bounds,
            guard.island_zone,
            guard.dock_zone,
            guard.pinned_hwnd,
            guard.island_hwnd,
            guard.dock_hwnd,
            guard.own_pid,
        )
    };

    let candidates = collect_z_order_candidates(pinned_hwnd, island_hwnd, dock_hwnd, own_pid);
    let snap = evaluate_workspace_visibility_from_candidates(
        display_bounds,
        island_zone,
        dock_zone,
        &candidates,
    );

    let should_emit = {
        let mut guard = match shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        let changed = guard.last_visibility != Some(snap);
        if force_emit || changed {
            guard.last_visibility = Some(snap);
            true
        } else {
            false
        }
    };

    if should_emit {
        (shared.callback)(snap);
    }

    snap
}

fn wide_class_eq(wide: &[u16], ascii: &str) -> bool {
    wide.len() == ascii.len()
        && wide
            .iter()
            .zip(ascii.bytes())
            .all(|(&ch, byte)| u8::try_from(ch).is_ok_and(|ch| ch.eq_ignore_ascii_case(&byte)))
}

struct EnumScanState {
    pinned_hwnd: isize,
    island_hwnd: isize,
    dock_hwnd: isize,
    own_pid: u32,
    fg_hwnd: HWND,
    candidates: Vec<WindowCandidate>,
}

fn collect_z_order_candidates(
    pinned_hwnd: isize,
    island_hwnd: isize,
    dock_hwnd: isize,
    own_pid: u32,
) -> Vec<WindowCandidate> {
    // SAFETY: `GetForegroundWindow` is a side-effect-free Win32 query.
    let fg_hwnd = unsafe { GetForegroundWindow() };
    let mut state = EnumScanState {
        pinned_hwnd,
        island_hwnd,
        dock_hwnd,
        own_pid,
        fg_hwnd,
        candidates: Vec::with_capacity(32),
    };

    let state_ptr = (&mut state as *mut EnumScanState) as isize;
    // SAFETY: `EnumWindows` synchronously invokes `enum_visibility_proc` on the current thread
    // before returning, so `state_ptr` remains valid and exclusively borrowed for the duration.
    unsafe {
        let _ = EnumWindows(Some(enum_visibility_proc), LPARAM(state_ptr));
    }

    state.candidates
}

unsafe extern "system" fn enum_visibility_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 || hwnd.0.is_null() {
        return TRUE;
    }

    // SAFETY: `lparam` points to the stack-allocated `EnumScanState` inside
    // `collect_z_order_candidates`, which is alive for the entire synchronous `EnumWindows` call.
    let state = unsafe { &mut *(lparam.0 as *mut EnumScanState) };
    let hwnd_raw = hwnd.0 as isize;

    if hwnd_raw == state.pinned_hwnd || hwnd_raw == state.island_hwnd || hwnd_raw == state.dock_hwnd
    {
        return TRUE;
    }

    // SAFETY: Standard Win32 inspection functions on an enumerated HWND.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return TRUE;
        }

        let mut class_buf = [0u16; 128];
        let class_len = GetClassNameW(hwnd, &mut class_buf);
        let class_name = &class_buf[..(class_len.max(0) as usize).min(class_buf.len())];

        // Stop Z-order walk when reaching the Desktop host (preserves Win+D Show Desktop cleanly)
        if wide_class_eq(class_name, "WorkerW") || wide_class_eq(class_name, "Progman") {
            let def_view = FindWindowExW(
                hwnd,
                HWND::default(),
                w!("SHELLDLL_DefView"),
                PCWSTR::null(),
            )
            .unwrap_or_else(|_| HWND::default());
            if !def_view.0.is_null() {
                return BOOL(0);
            }
            return TRUE;
        }

        if IGNORED_WINDOW_CLASSES
            .iter()
            .any(|ignored| wide_class_eq(class_name, ignored))
        {
            return TRUE;
        }

        if state.own_pid != 0 {
            let mut pid: u32 = 0;
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == state.own_pid {
                return TRUE;
            }
        }

        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as usize;
        if (ex_style & (WS_EX_TOOLWINDOW.0 as usize)) != 0 {
            return TRUE;
        }

        if (ex_style & (WS_EX_LAYERED.0 as usize)) != 0 {
            if (ex_style & (WS_EX_TRANSPARENT.0 as usize)) != 0 {
                return TRUE;
            }
            let mut cr_key = COLORREF(0);
            let mut alpha: u8 = 255;
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
            if GetLayeredWindowAttributes(
                hwnd,
                Some(&mut cr_key),
                Some(&mut alpha),
                Some(&mut flags),
            )
            .is_ok()
                && (flags.0 & LWA_ALPHA.0) != 0
                && alpha == 0
            {
                return TRUE;
            }
        }

        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return TRUE;
        }

        if GetWindowTextLengthW(hwnd) <= 0 {
            return TRUE;
        }

        let mut rect = RECT::default();
        let got_rect = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut rect as *mut RECT).cast::<c_void>(),
            size_of::<RECT>() as u32,
        )
        .is_ok()
            || GetWindowRect(hwnd, &mut rect).is_ok();

        if !got_rect {
            return TRUE;
        }

        let win_rect = WinRect::from(rect);
        if win_rect.width() < 120 || win_rect.height() < 80 {
            return TRUE;
        }

        let is_zoomed = IsZoomed(hwnd).as_bool();
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as usize;
        let has_caption_or_thickframe = (style & (WS_CAPTION.0 as usize))
            == (WS_CAPTION.0 as usize)
            || (style & (WS_THICKFRAME.0 as usize)) != 0;

        state.candidates.push(WindowCandidate {
            rect: win_rect,
            is_zoomed,
            is_foreground: hwnd == state.fg_hwnd,
            has_caption_or_thickframe,
        });
    }

    TRUE
}

fn hook_message_loop(shared: Arc<PinnerShared>, ready_tx: mpsc::SyncSender<u32>) {
    // SAFETY: Force-creating the message queue via PeekMessageW before reporting thread ID
    // ensures subsequent PostThreadMessageW(WM_QUIT) calls never fail due to missing queue.
    let tid = unsafe {
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_NOREMOVE);
        GetCurrentThreadId()
    };

    ACTIVE_PINNER.with(|slot| {
        *slot.borrow_mut() = Some(Arc::clone(&shared));
    });

    // SAFETY: Installing out-of-context WinEvent hooks on this message-pump thread and
    // unhooking them before thread exit is standard Win32 practice.
    let (hooks, timer_id) = unsafe {
        let hooks = [
            (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
            (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
            (EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND),
            (EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE),
            (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
            (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
        ]
        .map(|(first, last)| {
            let flags = if first >= EVENT_OBJECT_CREATE {
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS
            } else {
                WINEVENT_OUTOFCONTEXT
            };
            SetWinEventHook(first, last, None, Some(win_event_callback), 0, 0, flags)
        });
        (hooks, SetTimer(HWND::default(), 0, FALLBACK_TIMER_MS, None))
    };

    let _ = ready_tx.send(tid);

    // SAFETY: Standard Win32 message loop running until WM_QUIT or disposed flag.
    unsafe {
        let mut msg = MSG::default();
        while !shared.disposed.load(Ordering::Acquire)
            && GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0
        {
            if msg.message == WM_TIMER {
                let debounce = DEBOUNCE_TIMER.with(|timer| {
                    if timer.get() == msg.wParam.0 {
                        timer.set(0);
                        let _ = KillTimer(HWND::default(), msg.wParam.0);
                        true
                    } else {
                        false
                    }
                });
                if debounce || msg.wParam.0 == timer_id {
                    let _ = evaluate_shared(&shared, false);
                }
            }
            let _ = TranslateMessage(&msg);
            let _ = DispatchMessageW(&msg);
        }

        if timer_id != 0 {
            let _ = KillTimer(HWND::default(), timer_id);
        }
        let debounce = DEBOUNCE_TIMER.with(|timer| timer.replace(0));
        if debounce != 0 {
            let _ = KillTimer(HWND::default(), debounce);
        }
        for hook in hooks {
            if !hook.is_invalid() {
                let _ = UnhookWinEvent(hook);
            }
        }
    }

    ACTIVE_PINNER.with(|slot| {
        *slot.borrow_mut() = None;
    });
}

unsafe extern "system" fn win_event_callback(
    _hook: HWINEVENTHOOK,
    event_type: u32,
    hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    let maybe_shared = ACTIVE_PINNER.with(|slot| slot.borrow().clone());
    let Some(shared) = maybe_shared else {
        return;
    };

    if shared.disposed.load(Ordering::Acquire) {
        return;
    }

    if event_type >= EVENT_OBJECT_CREATE {
        if hwnd.0.is_null() || id_object != OBJID_WINDOW.0 || id_child != 0 {
            return;
        }
        // Keep one timer pending per burst, even during a continuous window drag.
        if DEBOUNCE_TIMER.with(|timer| {
            if timer.get() == 0 {
                timer.set(unsafe { SetTimer(HWND::default(), 0, LOCATION_DEBOUNCE_MS, None) });
            }
            timer.get() != 0
        }) {
            return;
        }
    }

    if matches!(
        event_type,
        EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND | EVENT_SYSTEM_FOREGROUND
    ) {
        let guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.disabled {
            keep_hwnd_at_bottom(guard.pinned_hwnd);
        }
    }

    let _ = evaluate_shared(&shared, false);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignored_classes_match_case_insensitively() {
        assert!(is_ignored_window_class("Progman"));
        assert!(is_ignored_window_class("workerw"));
        assert!(is_ignored_window_class("SHELL_TRAYWND"));
        assert!(is_ignored_window_class("Xaml_WindowedPopupClass"));
        assert!(!is_ignored_window_class("Chrome_WidgetWin_1"));
    }

    #[test]
    fn obstruction_detects_island_and_dock_separately() {
        let display = WinRect::from_xywh(0, 0, 1920, 1080);
        let island = WinRect::from_xywh(760, 0, 400, 64);
        let dock = WinRect::from_xywh(560, 990, 800, 90);

        let only_island = vec![WindowCandidate {
            rect: WinRect::from_xywh(700, 10, 500, 400),
            is_zoomed: false,
            is_foreground: true,
            has_caption_or_thickframe: true,
        }];
        let res = evaluate_workspace_visibility_from_candidates(
            Some(display),
            Some(island),
            Some(dock),
            &only_island,
        );
        assert!(res.island_obstructed);
        assert!(!res.dock_obstructed);
        assert!(!res.desktop_occluded);
        assert!(!res.fullscreen_active);

        let only_dock = vec![WindowCandidate {
            rect: WinRect::from_xywh(600, 600, 400, 450),
            is_zoomed: false,
            is_foreground: true,
            has_caption_or_thickframe: true,
        }];
        let res2 = evaluate_workspace_visibility_from_candidates(
            Some(display),
            Some(island),
            Some(dock),
            &only_dock,
        );
        assert!(!res2.island_obstructed);
        assert!(res2.dock_obstructed);
        assert!(!res2.desktop_occluded);
        assert!(!res2.fullscreen_active);
    }

    #[test]
    fn ignores_tiny_windows_below_threshold() {
        let display = WinRect::from_xywh(0, 0, 1920, 1080);
        let island = WinRect::from_xywh(760, 0, 400, 64);
        let tiny = vec![WindowCandidate {
            rect: WinRect::from_xywh(800, 10, 100, 50),
            is_zoomed: false,
            is_foreground: true,
            has_caption_or_thickframe: false,
        }];
        let res =
            evaluate_workspace_visibility_from_candidates(Some(display), Some(island), None, &tiny);
        assert!(!res.island_obstructed);
        assert!(!res.desktop_occluded);
    }

    #[test]
    fn occlusion_triggers_at_72_percent_or_maximized_window() {
        let display = WinRect::from_xywh(0, 0, 1920, 1080);

        // 75% width * 100% height = 75% area -> occluded
        let large_window = vec![WindowCandidate {
            rect: WinRect::from_xywh(0, 0, 1440, 1080),
            is_zoomed: false,
            is_foreground: true,
            has_caption_or_thickframe: true,
        }];
        let res =
            evaluate_workspace_visibility_from_candidates(Some(display), None, None, &large_window);
        assert!(res.desktop_occluded);
        assert!(!res.fullscreen_active);

        // Maximized window with chrome covering 100% -> occluded, NOT fullscreen
        let max_with_chrome = vec![WindowCandidate {
            rect: WinRect::from_xywh(0, 0, 1920, 1080),
            is_zoomed: true,
            is_foreground: true,
            has_caption_or_thickframe: true,
        }];
        let res2 = evaluate_workspace_visibility_from_candidates(
            Some(display),
            None,
            None,
            &max_with_chrome,
        );
        assert!(res2.desktop_occluded);
        assert!(!res2.fullscreen_active);
    }

    #[test]
    fn fullscreen_detects_borderless_or_exclusive_window() {
        let display = WinRect::from_xywh(0, 0, 1920, 1080);

        // Borderless fullscreen game/video covering 100% (no caption/thickframe)
        let borderless = vec![WindowCandidate {
            rect: WinRect::from_xywh(0, 0, 1920, 1080),
            is_zoomed: false,
            is_foreground: true,
            has_caption_or_thickframe: false,
        }];
        let res =
            evaluate_workspace_visibility_from_candidates(Some(display), None, None, &borderless);
        assert!(res.fullscreen_active);
        assert!(res.desktop_occluded);

        // Background fullscreen window occluded by another normal foreground window above it
        let behind_normal = vec![
            WindowCandidate {
                rect: WinRect::from_xywh(100, 100, 400, 300),
                is_zoomed: false,
                is_foreground: true,
                has_caption_or_thickframe: true,
            },
            WindowCandidate {
                rect: WinRect::from_xywh(0, 0, 1920, 1080),
                is_zoomed: false,
                is_foreground: false,
                has_caption_or_thickframe: false,
            },
        ];
        let res2 = evaluate_workspace_visibility_from_candidates(
            Some(display),
            None,
            None,
            &behind_normal,
        );
        assert!(!res2.fullscreen_active);
        assert!(res2.desktop_occluded);
    }
}

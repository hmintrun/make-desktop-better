//! Native Windows 11 Taskbar manager: hybrid auto-hide, accent composition policy,
//! Registry alignment & compact search settings, temporary peek, and automatic
//! crash-safe watchdog management.

use liquid_core::TaskbarStyle;
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::mem::size_of;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use windows::core::{w, PCSTR, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WAIT_OBJECT_0, WPARAM};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::System::SystemInformation::GetTickCount64;
use windows::Win32::System::Threading::{WaitForMultipleObjects, CREATE_NO_WINDOW};
use windows::Win32::UI::Shell::{
    SHAppBarMessage, ABM_GETSTATE, ABM_SETSTATE, ABS_AUTOHIDE, APPBARDATA,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, IsWindow, IsWindowVisible, SendMessageTimeoutW, SetForegroundWindow, ShowWindow,
    HWND_BROADCAST, SMTO_ABORTIFHUNG, SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE, WM_SETTINGCHANGE,
};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

use crate::watchdog::{
    build_watchdog_args, create_cancel_event, signal_and_close_cancel_event, WatchdogConfig,
};

const WCA_ACCENT_POLICY: i32 = 19;
const ACCENT_DISABLED: i32 = 0;
const ACCENT_ENABLE_TRANSPARENTGRADIENT: i32 = 2;
const ACCENT_ENABLE_BLURBEHIND: i32 = 3;
const ACCENT_ENABLE_ACRYLICBLURBEHIND: i32 = 4;

const REGISTRY_PATH_ADVANCED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
const REGISTRY_PATH_SEARCH: &str = r"Software\Microsoft\Windows\CurrentVersion\Search";
const VALUE_TASKBAR_AL: &str = "TaskbarAl";
const VALUE_SEARCHBOX_MODE: &str = "SearchboxTaskbarMode";

const REFRESH_INTERVAL_MS: u64 = 2500;
const DEFAULT_PEEK_DURATION_MS: u32 = 8000;
const MIN_PEEK_DURATION_MS: u32 = 1000;
const MAX_PEEK_DURATION_MS: u32 = 60_000;

static WATCHDOG_SEQ: AtomicU64 = AtomicU64::new(1);

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct AccentPolicy {
    accent_state: i32,
    accent_flags: i32,
    gradient_color: u32,
    animation_id: i32,
}

#[repr(C)]
struct WindowCompositionAttributeData {
    attribute: i32,
    data: *mut c_void,
    size_of_data: usize,
}

type SetWindowCompositionAttributeFn =
    unsafe extern "system" fn(HWND, *mut WindowCompositionAttributeData) -> i32;

/// Snapshot of the user's pre-existing Windows Taskbar configuration captured at startup.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskbarOriginalState {
    pub auto_hide: bool,
    pub taskbar_al: Option<i32>,
    pub search_mode: Option<i32>,
}

/// Event payload emitted whenever [`TaskbarManager`] applies or restores taskbar state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskbarStateEvent {
    pub applied: bool,
    pub auto_hide: bool,
    pub style: TaskbarStyle,
    pub center_align: bool,
    pub compact_search: bool,
}

/// Callback invoked whenever taskbar state changes.
pub type TaskbarStateCallback = Arc<dyn Fn(TaskbarStateEvent) + Send + Sync>;

struct WatchdogHandle {
    cancel_event_raw: isize,
    child: Option<Child>,
}

impl WatchdogHandle {
    fn cancel_and_release(&mut self) {
        if self.cancel_event_raw != 0 {
            signal_and_close_cancel_event(self.cancel_event_raw);
            self.cancel_event_raw = 0;
        }
        if let Some(mut child) = self.child.take() {
            // Reap briefly if already exited; never block shutdown indefinitely.
            let _ = child.try_wait();
        }
    }
}

impl Drop for WatchdogHandle {
    fn drop(&mut self) {
        self.cancel_and_release();
    }
}

struct TaskbarInner {
    original: TaskbarOriginalState,
    desired_auto_hide: bool,
    auto_hide_modified: bool,
    tray_hidden: bool,
    peek_active: bool,
    peek_until_tick: u64,
    accent_modified: bool,
    taskbar_al_modified: bool,
    search_mode_modified: bool,
    current_style: TaskbarStyle,
    watchdog_enabled: bool,
    watchdog: Option<WatchdogHandle>,
    refresh_thread: Option<JoinHandle<()>>,
}

impl TaskbarInner {
    fn needs_refresh_guard(&self) -> bool {
        self.tray_hidden || self.peek_active || self.current_style != TaskbarStyle::Default
    }
}

struct TaskbarShared {
    inner: Mutex<TaskbarInner>,
    condvar: Condvar,
    callback: TaskbarStateCallback,
    disposed: AtomicBool,
}

/// Manages Windows 11 Taskbar hiding, transparency/accent, Registry layout, and crash recovery.
pub struct TaskbarManager {
    shared: Arc<TaskbarShared>,
}

impl TaskbarManager {
    /// Creates a new `TaskbarManager` with automatic crash-safe watchdog spawning enabled.
    pub fn new<F>(on_state: F) -> Self
    where
        F: Fn(TaskbarStateEvent) + Send + Sync + 'static,
    {
        Self::new_with_watchdog(true, on_state)
    }

    /// Creates a `TaskbarManager` with no-op callback and automatic watchdog enabled.
    pub fn new_noop() -> Self {
        Self::new(|_| {})
    }

    /// Creates a `TaskbarManager` with explicit control over watchdog spawning (useful for tests).
    pub fn new_with_watchdog<F>(enable_watchdog: bool, on_state: F) -> Self
    where
        F: Fn(TaskbarStateEvent) + Send + Sync + 'static,
    {
        let original = TaskbarOriginalState {
            auto_hide: query_auto_hide(),
            taskbar_al: read_reg_dword(REGISTRY_PATH_ADVANCED, VALUE_TASKBAR_AL),
            search_mode: read_reg_dword(REGISTRY_PATH_SEARCH, VALUE_SEARCHBOX_MODE),
        };

        Self {
            shared: Arc::new(TaskbarShared {
                inner: Mutex::new(TaskbarInner {
                    original,
                    desired_auto_hide: false,
                    auto_hide_modified: false,
                    tray_hidden: false,
                    peek_active: false,
                    peek_until_tick: 0,
                    accent_modified: false,
                    taskbar_al_modified: false,
                    search_mode_modified: false,
                    current_style: TaskbarStyle::Default,
                    watchdog_enabled: enable_watchdog,
                    watchdog: None,
                    refresh_thread: None,
                }),
                condvar: Condvar::new(),
                callback: Arc::new(on_state),
                disposed: AtomicBool::new(false),
            }),
        }
    }

    /// Returns the original Windows taskbar state captured at construction time.
    pub fn original_state(&self) -> TaskbarOriginalState {
        let guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        guard.original
    }

    /// Returns `true` while the Windows taskbar is currently hidden (and not temporarily peeked).
    pub fn is_taskbar_hidden(&self) -> bool {
        let guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        guard.tray_hidden && !guard.peek_active
    }

    /// Applies taskbar auto-hide, accent policy, alignment, and search-box compactness.
    pub fn configure(
        &self,
        auto_hide: bool,
        style: TaskbarStyle,
        center_align: bool,
        compact_search: bool,
    ) -> bool {
        if self.shared.disposed.load(Ordering::Acquire) {
            return false;
        }

        let mut reg_changed = false;
        let effective_auto_hide: bool;

        {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            if self.shared.disposed.load(Ordering::Acquire) {
                return false;
            }

            effective_auto_hide = if auto_hide {
                true
            } else {
                guard.original.auto_hide
            };

            let will_modify =
                auto_hide || style != TaskbarStyle::Default || center_align || compact_search;
            if will_modify && !ensure_watchdog_spawned_locked(&mut guard) {
                drop(guard);
                self.restore_original();
                return false;
            }

            guard.desired_auto_hide = auto_hide;
            guard.peek_active = false;
            guard.peek_until_tick = 0;

            if auto_hide {
                guard.auto_hide_modified = true;
                set_auto_hide(true);
                guard.tray_hidden = true;
                hide_all_taskbars();
            } else {
                if guard.tray_hidden {
                    ensure_all_taskbars_visible();
                    guard.tray_hidden = false;
                }

                if guard.auto_hide_modified || query_auto_hide() != guard.original.auto_hide {
                    set_auto_hide(guard.original.auto_hide);
                }
                guard.auto_hide_modified = false;

                if !guard.original.auto_hide {
                    ensure_all_taskbars_visible();
                }
            }

            guard.current_style = style;
            apply_visible_accent(&mut guard);

            let desired_al = if center_align {
                1
            } else {
                guard.original.taskbar_al.unwrap_or(0)
            };
            let current_al = read_reg_dword(REGISTRY_PATH_ADVANCED, VALUE_TASKBAR_AL);
            if current_al != Some(desired_al)
                && write_reg_dword(REGISTRY_PATH_ADVANCED, VALUE_TASKBAR_AL, desired_al)
            {
                guard.taskbar_al_modified = true;
                reg_changed = true;
            }

            let desired_search = if compact_search {
                1
            } else {
                guard.original.search_mode.unwrap_or(2)
            };
            let current_search = read_reg_dword(REGISTRY_PATH_SEARCH, VALUE_SEARCHBOX_MODE);
            if current_search != Some(desired_search)
                && write_reg_dword(REGISTRY_PATH_SEARCH, VALUE_SEARCHBOX_MODE, desired_search)
            {
                guard.search_mode_modified = true;
                reg_changed = true;
            }

            if guard.needs_refresh_guard() {
                ensure_refresh_thread_locked(&self.shared, &mut guard);
            }
            self.shared.condvar.notify_all();
        }

        if reg_changed {
            broadcast_setting_change();
        }

        (self.shared.callback)(TaskbarStateEvent {
            applied: true,
            auto_hide: effective_auto_hide,
            style,
            center_align,
            compact_search,
        });
        true
    }

    pub fn tray_needs_peek(&self) -> bool {
        self.is_taskbar_hidden() || query_auto_hide()
    }

    /// Temporarily reveals the hidden taskbar for `duration_ms` (clamped `1000..=60000`, default `8000`).
    pub fn peek_taskbar(&self, duration_ms: u32) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let clamped_ms = if duration_ms == 0 {
            DEFAULT_PEEK_DURATION_MS
        } else {
            duration_ms.clamp(MIN_PEEK_DURATION_MS, MAX_PEEK_DURATION_MS)
        };

        let mut guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        ensure_watchdog_spawned_locked(&mut guard);

        // SAFETY: `GetTickCount64` is a pure monotonic tick query.
        let now = unsafe { GetTickCount64() };
        guard.peek_until_tick = now.saturating_add(u64::from(clamped_ms));
        guard.peek_active = true;

        ensure_all_taskbars_visible();
        set_auto_hide(false);
        guard.auto_hide_modified = true;
        ensure_all_taskbars_visible();

        let primary = find_primary_taskbar();
        if !primary.0.is_null() {
            // SAFETY: `primary` is validated with `IsWindow` inside `find_primary_taskbar`.
            unsafe {
                let _ = SetForegroundWindow(primary);
            }
        }

        apply_visible_accent(&mut guard);

        ensure_refresh_thread_locked(&self.shared, &mut guard);
        self.shared.condvar.notify_all();
    }

    /// Restores the Windows Taskbar and Registry keys to their original pre-app state
    /// and signals the crash watchdog to exit cleanly.
    pub fn restore_original(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let original = {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            if self.shared.disposed.load(Ordering::Acquire) {
                return;
            }

            let restore_al = guard.taskbar_al_modified;
            let restore_search = guard.search_mode_modified;
            let was_modified = guard.auto_hide_modified
                || guard.tray_hidden
                || guard.peek_active
                || guard.accent_modified
                || restore_al
                || restore_search;
            guard.desired_auto_hide = false;
            guard.peek_active = false;
            guard.peek_until_tick = 0;
            guard.tray_hidden = false;
            guard.current_style = TaskbarStyle::Default;
            guard.auto_hide_modified = false;
            guard.accent_modified = false;

            guard.taskbar_al_modified = false;
            guard.search_mode_modified = false;

            // Keep the watchdog armed until Windows state has been restored.
            let watchdog = guard.watchdog.take();
            if was_modified {
                restore_taskbar_state(guard.original, restore_al, restore_search);
            }
            drop(watchdog);

            self.shared.condvar.notify_all();
            guard.original
        };

        (self.shared.callback)(TaskbarStateEvent {
            applied: false,
            auto_hide: original.auto_hide,
            style: TaskbarStyle::Default,
            center_align: original.taskbar_al == Some(1),
            compact_search: original.search_mode == Some(1),
        });
    }

    /// Cleanly shuts down the refresh thread, restores modified taskbar state, and cancels the watchdog.
    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }

        let (
            original,
            restore_auto_hide,
            restore_tray_hidden,
            restore_accent,
            restore_al,
            restore_search,
            refresh_handle,
            watchdog,
        ) = {
            let mut guard = match self.shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };

            let restore_auto_hide = guard.auto_hide_modified;
            let restore_tray_hidden = guard.tray_hidden || guard.peek_active;
            let restore_accent = guard.accent_modified;
            let restore_al = guard.taskbar_al_modified;
            let restore_search = guard.search_mode_modified;

            guard.desired_auto_hide = false;
            guard.auto_hide_modified = false;
            guard.tray_hidden = false;
            guard.peek_active = false;
            guard.peek_until_tick = 0;
            guard.accent_modified = false;
            guard.taskbar_al_modified = false;
            guard.search_mode_modified = false;
            guard.current_style = TaskbarStyle::Default;

            let watchdog = guard.watchdog.take();
            let handle = guard.refresh_thread.take();
            self.shared.condvar.notify_all();
            (
                guard.original,
                restore_auto_hide,
                restore_tray_hidden,
                restore_accent,
                restore_al,
                restore_search,
                handle,
                watchdog,
            )
        };

        if let Some(handle) = refresh_handle {
            if handle.thread().id() != thread::current().id() {
                let _ = handle.join();
            }
        }

        if restore_auto_hide
            || restore_tray_hidden
            || restore_accent
            || restore_al
            || restore_search
        {
            ensure_all_taskbars_visible();
            if restore_auto_hide || restore_tray_hidden {
                set_auto_hide(original.auto_hide);
            }
            ensure_all_taskbars_visible();
            if restore_accent {
                apply_accent_to_all_taskbars(TaskbarStyle::Default);
            }

            let mut reg_restored = false;
            if restore_al {
                restore_reg_dword(
                    REGISTRY_PATH_ADVANCED,
                    VALUE_TASKBAR_AL,
                    original.taskbar_al,
                );
                reg_restored = true;
            }
            if restore_search {
                restore_reg_dword(
                    REGISTRY_PATH_SEARCH,
                    VALUE_SEARCHBOX_MODE,
                    original.search_mode,
                );
                reg_restored = true;
            }
            if reg_restored {
                broadcast_setting_change();
            }
        }
        drop(watchdog);
    }
}

impl Drop for TaskbarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn ensure_watchdog_spawned_locked(inner: &mut TaskbarInner) -> bool {
    if !inner.watchdog_enabled {
        return false;
    }
    if let Some(child) = inner
        .watchdog
        .as_mut()
        .and_then(|watchdog| watchdog.child.as_mut())
    {
        if matches!(child.try_wait(), Ok(None)) {
            return true;
        }
    }
    drop(inner.watchdog.take());

    let Ok(exe_path) = std::env::current_exe() else {
        return false;
    };

    let pid = std::process::id();
    let seq = WATCHDOG_SEQ.fetch_add(1, Ordering::Relaxed);
    let event_name = format!(r"Local\LiquidDesktopTaskbarWatchdog_{pid}_{seq}");

    let Some(cancel_handle) = create_cancel_event(&event_name) else {
        return false;
    };
    let Some(ready_handle) = create_cancel_event(&format!("{event_name}_ready")) else {
        signal_and_close_cancel_event(cancel_handle.0 as isize);
        return false;
    };

    let config = WatchdogConfig {
        parent_pid: pid,
        orig_autohide: inner.original.auto_hide,
        orig_al: inner.original.taskbar_al,
        orig_search: inner.original.search_mode,
        cancel_event_name: Some(event_name),
    };

    let args = build_watchdog_args(&config);
    let child = Command::new(exe_path)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn();
    let ready = child.as_ref().is_ok_and(|child| {
        let handles = [ready_handle, HANDLE(child.as_raw_handle())];
        unsafe { WaitForMultipleObjects(&handles, false, 1500) == WAIT_OBJECT_0 }
    });
    unsafe {
        let _ = CloseHandle(ready_handle);
    }

    let mut watchdog = WatchdogHandle {
        cancel_event_raw: cancel_handle.0 as isize,
        child: child.ok(),
    };
    if ready {
        inner.watchdog = Some(watchdog);
    } else if let Some(mut child) = watchdog.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    ready
}

fn ensure_refresh_thread_locked(shared: &Arc<TaskbarShared>, inner: &mut TaskbarInner) {
    if inner.refresh_thread.is_some() || shared.disposed.load(Ordering::Acquire) {
        return;
    }

    let shared_clone = Arc::clone(shared);
    if let Ok(handle) = thread::Builder::new()
        .name("liquid-taskbar-guard".to_string())
        .spawn(move || refresh_guard_loop(shared_clone))
    {
        inner.refresh_thread = Some(handle);
    }
}

fn refresh_guard_loop(shared: Arc<TaskbarShared>) {
    let mut guard = match shared.inner.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };

    while !shared.disposed.load(Ordering::Acquire) {
        if !guard.needs_refresh_guard() {
            // 0% CPU wait when taskbar modifications are idle
            guard = match shared.condvar.wait(guard) {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            continue;
        }

        let delay = if guard.peek_active {
            let remaining = guard
                .peek_until_tick
                .saturating_sub(unsafe { GetTickCount64() });
            REFRESH_INTERVAL_MS.min(remaining)
        } else {
            REFRESH_INTERVAL_MS
        };
        let wait_res = shared
            .condvar
            .wait_timeout(guard, Duration::from_millis(delay));
        guard = match wait_res {
            Ok((g, _)) => g,
            Err(e) => e.into_inner().0,
        };

        if shared.disposed.load(Ordering::Acquire) {
            break;
        }

        if guard.peek_active {
            // SAFETY: `GetTickCount64` is a monotonic tick query.
            let now = unsafe { GetTickCount64() };
            if now < guard.peek_until_tick {
                apply_visible_accent(&mut guard);
                continue;
            }

            guard.peek_active = false;
            guard.peek_until_tick = 0;

            if guard.desired_auto_hide {
                set_auto_hide(true);
                guard.auto_hide_modified = true;
                hide_all_taskbars();
                guard.tray_hidden = true;
            } else {
                set_auto_hide(guard.original.auto_hide);
                guard.auto_hide_modified = false;
                ensure_all_taskbars_visible();
                guard.tray_hidden = false;
            }
        }

        if guard.tray_hidden {
            if !query_auto_hide() {
                set_auto_hide(true);
                guard.auto_hide_modified = true;
            }

            for hwnd in get_all_taskbar_hwnds() {
                // SAFETY: `hwnd` was validated by `get_all_taskbar_hwnds`.
                unsafe {
                    if IsWindowVisible(hwnd).as_bool() {
                        let _ = ShowWindow(hwnd, SW_HIDE);
                    }
                }
            }
        }

        apply_visible_accent(&mut guard);
    }
}

fn apply_visible_accent(inner: &mut TaskbarInner) {
    if inner.tray_hidden && !inner.peek_active {
        return;
    }
    if inner.current_style != TaskbarStyle::Default || inner.accent_modified {
        apply_accent_to_all_taskbars(inner.current_style);
        inner.accent_modified = inner.current_style != TaskbarStyle::Default;
    }
}

/// Immediately restores all Windows taskbars, auto-hide state, accent policy, and Registry keys.
/// Shared by both [`TaskbarManager::restore_original`] and [`crate::watchdog::run_watchdog`].
pub fn restore_taskbar_state(
    original: TaskbarOriginalState,
    restore_taskbar_al: bool,
    restore_search_mode: bool,
) {
    ensure_all_taskbars_visible();
    set_auto_hide(original.auto_hide);
    ensure_all_taskbars_visible();
    apply_accent_to_all_taskbars(TaskbarStyle::Default);

    let mut reg_changed = false;
    if restore_taskbar_al {
        restore_reg_dword(
            REGISTRY_PATH_ADVANCED,
            VALUE_TASKBAR_AL,
            original.taskbar_al,
        );
        reg_changed = true;
    }
    if restore_search_mode {
        restore_reg_dword(
            REGISTRY_PATH_SEARCH,
            VALUE_SEARCHBOX_MODE,
            original.search_mode,
        );
        reg_changed = true;
    }

    if reg_changed {
        broadcast_setting_change();
    }
}

/// Locates the real `explorer.exe` `Shell_TrayWnd` taskbar handle, skipping any
/// in-process proxy windows with the same class name.
pub fn find_explorer_taskbar_hwnd() -> HWND {
    static EXPLORER_TASKBAR: AtomicIsize = AtomicIsize::new(0);
    let cached = HWND(EXPLORER_TASKBAR.load(Ordering::Relaxed) as *mut c_void);
    if !cached.0.is_null() && unsafe { IsWindow(cached).as_bool() } {
        return cached;
    }
    let hwnd = resolve_explorer_taskbar_hwnd();
    EXPLORER_TASKBAR.store(hwnd.0 as isize, Ordering::Relaxed);
    hwnd
}

fn resolve_explorer_taskbar_hwnd() -> HWND {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    let self_pid = std::process::id();
    let mut cur = HWND::default();
    let mut fallback = HWND::default();

    for _ in 0..32 {
        // SAFETY: FindWindowExW walks top-level windows using a static UTF-16 class name.
        cur = unsafe {
            FindWindowExW(HWND::default(), cur, w!("Shell_TrayWnd"), PCWSTR::null())
                .unwrap_or_else(|_| HWND::default())
        };
        if cur.0.is_null() {
            break;
        }
        // SAFETY: `cur` was returned by `FindWindowExW`.
        if !unsafe { IsWindow(cur).as_bool() } {
            continue;
        }
        let mut pid: u32 = 0;
        // SAFETY: `cur` is a validated HWND.
        unsafe {
            let _ = GetWindowThreadProcessId(cur, Some(&mut pid));
        }
        if pid == 0 || pid == self_pid {
            continue;
        }
        if fallback.0.is_null() {
            fallback = cur;
        }
        // SAFETY: Opening external process with limited query rights solely to read its image path.
        let is_explorer = unsafe {
            if let Ok(h_proc) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                let mut buf = [0u16; 512];
                let mut len = buf.len() as u32;
                let ok = QueryFullProcessImageNameW(
                    h_proc,
                    PROCESS_NAME_WIN32,
                    windows::core::PWSTR(buf.as_mut_ptr()),
                    &mut len,
                )
                .is_ok();
                let _ = CloseHandle(h_proc);
                if ok && len > 0 {
                    let path = String::from_utf16_lossy(&buf[..(len as usize).min(buf.len())]);
                    path.to_lowercase().ends_with(r"\explorer.exe")
                } else {
                    false
                }
            } else {
                false
            }
        };
        if is_explorer {
            return cur;
        }
    }

    fallback
}

fn find_primary_taskbar() -> HWND {
    find_explorer_taskbar_hwnd()
}

fn get_all_taskbar_hwnds() -> Vec<HWND> {
    let mut handles = Vec::with_capacity(4);
    let primary = find_primary_taskbar();
    if !primary.0.is_null() {
        handles.push(primary);
    }

    let secondary_class: Vec<u16> = "Shell_SecondaryTrayWnd\0".encode_utf16().collect();
    let mut secondary = HWND::default();
    for _ in 0..32 {
        // SAFETY: `secondary_class` is NUL-terminated UTF-16; `FindWindowExW` walks siblings.
        secondary = unsafe {
            FindWindowExW(
                HWND::default(),
                secondary,
                PCWSTR(secondary_class.as_ptr()),
                PCWSTR::null(),
            )
            .unwrap_or_else(|_| HWND::default())
        };
        if secondary.0.is_null() {
            break;
        }
        // SAFETY: `secondary` was returned by `FindWindowExW`.
        if unsafe { IsWindow(secondary).as_bool() } {
            handles.push(secondary);
        }
    }

    handles
}

fn query_auto_hide() -> bool {
    let mut abd = APPBARDATA {
        cbSize: size_of::<APPBARDATA>() as u32,
        hWnd: find_primary_taskbar(),
        ..APPBARDATA::default()
    };
    // SAFETY: `abd.cbSize` is initialized to `size_of::<APPBARDATA>()`.
    let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut abd) };
    (state & (ABS_AUTOHIDE as usize)) != 0
}

fn set_auto_hide(enable: bool) {
    let mut abd = APPBARDATA {
        cbSize: size_of::<APPBARDATA>() as u32,
        hWnd: find_primary_taskbar(),
        lParam: LPARAM(if enable { ABS_AUTOHIDE as isize } else { 0 }),
        ..APPBARDATA::default()
    };
    // SAFETY: `abd.cbSize` is initialized to `size_of::<APPBARDATA>()`.
    unsafe {
        let _ = SHAppBarMessage(ABM_SETSTATE, &mut abd);
    }
}

fn hide_all_taskbars() {
    for hwnd in get_all_taskbar_hwnds() {
        // SAFETY: `hwnd` was validated by `get_all_taskbar_hwnds`.
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
}

fn ensure_all_taskbars_visible() {
    for hwnd in get_all_taskbar_hwnds() {
        // SAFETY: `hwnd` was validated by `get_all_taskbar_hwnds`.
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            if !IsWindowVisible(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
        }
    }
}

fn build_accent_policy(style: TaskbarStyle) -> AccentPolicy {
    match style {
        TaskbarStyle::Clear => AccentPolicy {
            accent_state: ACCENT_ENABLE_TRANSPARENTGRADIENT,
            accent_flags: 2,
            gradient_color: 0x0100_0000,
            animation_id: 0,
        },
        TaskbarStyle::Acrylic => AccentPolicy {
            accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 2,
            gradient_color: 0x5512_1826,
            animation_id: 0,
        },
        TaskbarStyle::Blur => AccentPolicy {
            accent_state: ACCENT_ENABLE_BLURBEHIND,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        },
        TaskbarStyle::Default => AccentPolicy {
            accent_state: ACCENT_DISABLED,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        },
    }
}

fn resolve_set_window_composition_attribute() -> Option<SetWindowCompositionAttributeFn> {
    static SET_ATTRIBUTE: OnceLock<Option<SetWindowCompositionAttributeFn>> = OnceLock::new();
    *SET_ATTRIBUTE.get_or_init(|| {
        // SAFETY: user32.dll is loaded for the lifetime of the process. Its exported
        // procedure has the SetWindowCompositionAttributeFn signature.
        unsafe {
            let module = GetModuleHandleW(w!("user32.dll")).ok()?;
            let proc = GetProcAddress(
                module,
                PCSTR(c"SetWindowCompositionAttribute".as_ptr().cast()),
            )?;
            Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                SetWindowCompositionAttributeFn,
            >(proc))
        }
    })
}

fn apply_accent_to_all_taskbars(style: TaskbarStyle) {
    let hwnds = get_all_taskbar_hwnds();
    if hwnds.is_empty() {
        return;
    }

    let Some(set_wca) = resolve_set_window_composition_attribute() else {
        return;
    };

    let mut policy = build_accent_policy(style);
    let mut data = WindowCompositionAttributeData {
        attribute: WCA_ACCENT_POLICY,
        data: (&mut policy as *mut AccentPolicy).cast::<c_void>(),
        size_of_data: size_of::<AccentPolicy>(),
    };

    for hwnd in hwnds {
        // SAFETY: `data` points to live stack `policy` with exact `size_of::<AccentPolicy>()`,
        // and `hwnd` is validated.
        unsafe {
            let _ = set_wca(hwnd, &mut data);
        }
    }
}

fn read_reg_dword(subkey: &str, value_name: &str) -> Option<i32> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu.open_subkey_with_flags(subkey, KEY_READ).ok()?;
    let val: u32 = key.get_value(value_name).ok()?;
    Some(val as i32)
}

fn write_reg_dword(subkey: &str, value_name: &str, value: i32) -> bool {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((key, _)) = hkcu.create_subkey(subkey) else {
        return false;
    };
    key.set_value(value_name, &(value as u32)).is_ok()
}

fn restore_reg_dword(subkey: &str, value_name: &str, original: Option<i32>) {
    if let Some(val) = original {
        let _ = write_reg_dword(subkey, value_name, val);
    } else {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey_with_flags(subkey, KEY_WRITE) {
            let _ = key.delete_value(value_name);
        }
    }
}

fn broadcast_setting_change() {
    let tray_settings: Vec<u16> = "TraySettings\0".encode_utf16().collect();
    let mut result: usize = 0;
    // SAFETY: `tray_settings` is NUL-terminated UTF-16 and lives for the synchronous call.
    unsafe {
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(tray_settings.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            500,
            Some(&mut result),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accent_policy_matches_reference_constants() {
        let clear = build_accent_policy(TaskbarStyle::Clear);
        assert_eq!(clear.accent_state, ACCENT_ENABLE_TRANSPARENTGRADIENT);
        assert_eq!(clear.accent_flags, 2);
        assert_eq!(clear.gradient_color, 0x0100_0000);

        let acrylic = build_accent_policy(TaskbarStyle::Acrylic);
        assert_eq!(acrylic.accent_state, ACCENT_ENABLE_ACRYLICBLURBEHIND);
        assert_eq!(acrylic.accent_flags, 2);
        assert_eq!(acrylic.gradient_color, 0x5512_1826);

        let blur = build_accent_policy(TaskbarStyle::Blur);
        assert_eq!(blur.accent_state, ACCENT_ENABLE_BLURBEHIND);
        assert_eq!(blur.accent_flags, 0);
        assert_eq!(blur.gradient_color, 0);

        let default = build_accent_policy(TaskbarStyle::Default);
        assert_eq!(default.accent_state, ACCENT_DISABLED);
        assert_eq!(default.accent_flags, 0);
        assert_eq!(default.gradient_color, 0);
    }

    #[test]
    fn taskbar_manager_captures_original_state_without_mutating() {
        let mgr = TaskbarManager::new_with_watchdog(false, |_| {});
        assert!(!mgr.is_taskbar_hidden());
        // Dropping an unmodified TaskbarManager must be a clean no-op.
        drop(mgr);
    }

    #[test]
    fn cannot_hide_taskbar_without_a_recovery_watchdog() {
        let manager = TaskbarManager::new_with_watchdog(false, |_| {});
        assert!(!manager.configure(true, TaskbarStyle::Default, false, false));
        assert!(!manager.is_taskbar_hidden());
    }
}

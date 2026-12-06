//! Native Windows 11 System Tray monitor and action dispatcher without showing the Windows Taskbar.
//!
//! Creates a hidden message-only-style top-level `"Shell_TrayWnd"` proxy window above Explorer's
//! taskbar in Z-order, intercepts `Shell_NotifyIcon` (`WM_COPYDATA` `dwData == 1`), forwards all
//! shell `WM_COPYDATA` traffic (`SHAppBarMessage`, `Shell_NotifyIcon`, `Shell_NotifyIconGetRect`)
//! to `explorer.exe`'s real `Shell_TrayWnd`, enriches metadata from `HKCU\Control Panel\NotifyIconSettings`,
//! and dispatches left/double/right/middle clicks directly to each tray icon's owner HWND.

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use liquid_core::{TrayIconActionKind, TrayIconActionPayload, TrayIconItem};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::mem::size_of;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
use winreg::RegKey;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{BOOL, HANDLE, HWND, LPARAM, LRESULT, POINT, TRUE, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Com::{CLSIDFromString, CoTaskMemFree};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Shell::{
    SHGetKnownFolderPath, KNOWN_FOLDER_FLAG, NIF_GUID, NIF_ICON, NIF_MESSAGE, NIF_STATE, NIF_TIP,
    NIM_ADD, NIM_DELETE, NIM_MODIFY, NIM_SETVERSION, NIN_SELECT, NIS_HIDDEN,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, ChangeWindowMessageFilterEx, CreateWindowExW, DefWindowProcW,
    DestroyWindow, DispatchMessageW, EnumWindows, FindWindowW, GetCursorPos, GetForegroundWindow,
    GetMessageW, GetWindowLongPtrW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, KillTimer,
    PeekMessageW, PostMessageW, PostThreadMessageW, RegisterClassExW, RegisterWindowMessageW,
    SendMessageTimeoutW, SendNotifyMessageW, SetForegroundWindow, SetTimer, SetWindowLongPtrW,
    SetWindowPos, ShowWindowAsync, TranslateMessage, ASFW_ANY, CREATESTRUCTW, GWLP_USERDATA,
    GWL_EXSTYLE, HICON, HMENU, HWND_BROADCAST, HWND_TOPMOST, MSG, MSGFLT_ALLOW, PM_NOREMOVE,
    SMTO_ABORTIFHUNG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_RESTORE, WM_APP, WM_CONTEXTMENU,
    WM_COPYDATA, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEMOVE, WM_NCCREATE, WM_NCDESTROY, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_TIMER,
    WNDCLASSEXW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use crate::dock_tracker::{
    build_process_exe_map, derive_process_name, extract_icon_data_url, from_wide_null,
    hicon_to_png_data_url, query_process_exe_path, restore_and_foreground_window,
    shell_execute_open, to_wide_null, valid_hwnd, ComStaGuard,
};
use crate::taskbar::find_explorer_taskbar_hwnd;

const RECONCILE_INTERVAL_MS: u32 = 10_000;
const HEAVY_REFRESH_INTERVAL: Duration = Duration::from_secs(60);
const DEBOUNCE_EMIT_MS: u32 = 60;
const MAX_COPYDATA_BYTES: usize = 65_536;

const WM_TRAY_CONFIG_CHANGED: u32 = WM_APP + 10;
const WM_TRAY_REQUEST_SNAPSHOT: u32 = WM_APP + 11;

const NOTIFYICON_VERSION_4: u32 = 4;
const SHELLTRAYDATA_MAGIC: u32 = 0x3475_3423;
const NOTIFY_SETTINGS_REG_PATH: &str = r"Control Panel\NotifyIconSettings";

/// Callback invoked whenever the tracked system tray icon list changes.
pub type TrayIconsCallback = Arc<dyn Fn(Vec<TrayIconItem>) + Send + Sync>;

/// Parsed payload from a `WM_COPYDATA` (`dwData == 1`) `SHELLTRAYDATA` notification message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedShellTrayMessage {
    pub dw_message: u32,
    pub hwnd: isize,
    pub u_id: u32,
    pub u_flags: u32,
    pub u_callback_message: u32,
    pub h_icon_raw: isize,
    pub tip: Option<String>,
    pub dw_state: u32,
    pub dw_state_mask: u32,
    pub u_version: Option<u32>,
    pub guid_item: Option<[u8; 16]>,
    pub exe_hint: Option<String>,
}

/// Parses raw `SHELLTRAYDATA` bytes sent by `shell32.dll`'s `Shell_NotifyIcon`.
pub fn parse_shell_tray_data(bytes: &[u8]) -> Option<ParsedShellTrayMessage> {
    if bytes.len() < 8 + 152 {
        return None;
    }

    let dw_unknown = read_u32_le(bytes, 0)?;
    if dw_unknown != SHELLTRAYDATA_MAGIC {
        return None;
    }
    let dw_message = read_u32_le(bytes, 4)?;
    let nid = &bytes[8..];

    let raw_cb_size = read_u32_le(nid, 0)? as usize;
    let nid_len = raw_cb_size.min(nid.len());
    if nid_len < 24 {
        return None;
    }

    let hwnd = read_u32_le(nid, 4)? as usize as isize;
    let u_id = read_u32_le(nid, 8)?;
    let u_flags = read_u32_le(nid, 12)?;
    let u_callback_message = read_u32_le(nid, 16)?;
    let h_icon_raw = read_u32_le(nid, 20)? as usize as isize;

    let tip = if (u_flags & NIF_TIP.0) != 0 {
        let tip_end = if nid_len >= 280 {
            280
        } else {
            nid_len.min(152)
        };
        if tip_end > 24 {
            Some(decode_utf16_le_null(&nid[24..tip_end]))
        } else {
            None
        }
    } else {
        None
    };

    let (dw_state, dw_state_mask) = if nid_len >= 288 {
        (read_u32_le(nid, 280)?, read_u32_le(nid, 284)?)
    } else {
        (0, 0)
    };

    let u_version = if dw_message == NIM_SETVERSION.0 && nid_len >= 804 {
        read_u32_le(nid, 800)
    } else {
        None
    };

    let guid_item = if (u_flags & NIF_GUID.0) != 0 && nid_len >= 952 {
        let mut guid = [0u8; 16];
        guid.copy_from_slice(&nid[936..952]);
        if guid.iter().any(|&b| b != 0) {
            Some(guid)
        } else {
            None
        }
    } else {
        None
    };

    let exe_hint = if nid.len() > nid_len + 2 {
        let decoded = decode_utf16_le_null(&nid[nid_len..]);
        let trimmed = decoded.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    } else {
        None
    };

    Some(ParsedShellTrayMessage {
        dw_message,
        hwnd,
        u_id,
        u_flags,
        u_callback_message,
        h_icon_raw,
        tip,
        dw_state,
        dw_state_mask,
        u_version,
        guid_item,
        exe_hint,
    })
}

/// Parses a `WM_COPYDATA` (`dwData == 3`) `Shell_NotifyIconGetRect` payload:
/// `(subcommand, hwnd, u_id, guid_bytes)` where subcommand `2` queries `(left, top)` and `1` queries `(right, bottom)`.
pub fn parse_notify_icon_rect_data(bytes: &[u8]) -> Option<(u32, isize, u32, [u8; 16])> {
    if bytes.len() < 40 {
        return None;
    }
    if read_u32_le(bytes, 0)? != SHELLTRAYDATA_MAGIC {
        return None;
    }
    let sub = read_u32_le(bytes, 4)?;
    let hwnd = read_u32_le(bytes, 16)? as usize as isize;
    let u_id = read_u32_le(bytes, 20)?;
    let mut guid = [0u8; 16];
    guid.copy_from_slice(&bytes[24..40]);
    Some((sub, hwnd, u_id, guid))
}

/// Builds a deterministic unique identifier for a tray icon entry.
pub fn build_tray_icon_key(hwnd: isize, u_id: u32, guid: Option<[u8; 16]>) -> String {
    if let Some(g) = guid {
        if g.iter().any(|&b| b != 0) {
            return format!("guid:{}", format_guid_bytes(&g));
        }
    }
    format!("hwnd:{hwnd}:uid:{u_id}")
}

/// Checks whether a byte slice starts with the standard 8-byte PNG file signature.
pub fn is_png_bytes(data: &[u8]) -> bool {
    const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
    data.len() >= PNG_SIG.len() && data[..8] == PNG_SIG
}

/// Encodes raw PNG bytes into a `data:image/png;base64,...` data URL.
pub fn png_bytes_to_data_url(bytes: &[u8]) -> Option<String> {
    if !is_png_bytes(bytes) {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}

/// Formats a concise, readable display title for a background tray app.
pub fn format_tray_app_title(exe_path: &str, process_name: &str, tooltip: &str) -> String {
    let stem = Path::new(exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(process_name)
        .trim();
    let lower = stem.to_lowercase();

    match lower.as_str() {
        "unikeynt" | "unikey" => return "UniKey".to_string(),
        "zalo" => return "Zalo".to_string(),
        "discord" => return "Discord".to_string(),
        "steam" => return "Steam".to_string(),
        "spotify" => return "Spotify".to_string(),
        "onedrive" => return "OneDrive".to_string(),
        "securityhealthsystray" => return "Windows Security".to_string(),
        "tailscale-ipn" | "tailscaled" => return "Tailscale".to_string(),
        "cloudflare warp" => return "Cloudflare WARP".to_string(),
        "vgtray" => return "Riot Vanguard".to_string(),
        "riotclientservices" => return "Riot Client".to_string(),
        "liquid-desktop-studio" | "liquiddesktopstudio" => {
            return "Liquid Desktop Studio".to_string()
        }
        "antigravity" => return "Antigravity".to_string(),
        "antigravity ide" => return "Antigravity IDE".to_string(),
        "cursor" => return "Cursor".to_string(),
        "notion" => return "Notion".to_string(),
        _ => {}
    }

    if !stem.is_empty() && !stem.eq_ignore_ascii_case("app") && !stem.eq_ignore_ascii_case("update")
    {
        let mut chars = stem.chars();
        if let Some(first) = chars.next() {
            return format!("{}{}", first.to_uppercase(), chars.as_str());
        }
    }

    let first_line = tooltip
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Background App");
    first_line.to_string()
}

/// Returns `true` if `exe_path` is a safe candidate for `NotifyIconSettings` background fallback.
pub fn is_fallback_tray_candidate(exe_path: &str) -> bool {
    let norm = exe_path.trim().to_lowercase();
    if norm.is_empty() {
        return false;
    }
    let file_name = Path::new(&norm)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    !matches!(
        file_name,
        "explorer.exe"
            | "chrome.exe"
            | "msedge.exe"
            | "firefox.exe"
            | "brave.exe"
            | "taskmgr.exe"
            | "monotificationux.exe"
            | "applicationframehost.exe"
            | "shellexperiencehost.exe"
            | "searchhost.exe"
            | "startmenuexperiencehost.exe"
            | "liquid-desktop-studio.exe"
            | "liquiddesktopstudio.exe"
            | "electron.exe"
    )
}

#[derive(Debug, Clone)]
struct NotifySettingMeta {
    exe_norm: String,
    initial_tooltip: String,
    is_promoted: bool,
    icon_guid_norm: Option<String>,
    snapshot_data_url: Option<String>,
}

#[derive(Debug, Clone)]
struct TrackedNativeIcon {
    id: String,
    hwnd: isize,
    u_id: u32,
    pid: u32,
    process_name: String,
    exe_path: String,
    u_callback_message: u32,
    u_version: u32,
    guid_item: Option<[u8; 16]>,
    tooltip: String,
    hidden: bool,
    icon_data_url: Option<String>,
    order: u64,
    exe_hint: Option<String>,
    resolve_pending: bool,
}

#[derive(Debug, Default)]
struct TrayStateInner {
    icons: HashMap<String, TrackedNativeIcon>,
    key_by_hwnd_uid: HashMap<(isize, u32), String>,
    registry_meta: Vec<NotifySettingMeta>,
    fallback_items: Vec<(String, TrayIconItem)>,
    last_heavy_refresh: Option<Instant>,
    last_anchor_xy: Option<(i32, i32)>,
    last_emitted_sig: String,
    next_order: u64,
}

struct TrayShared {
    inner: Mutex<TrayStateInner>,
    known_folders: Mutex<HashMap<String, String>>,
    callback: TrayIconsCallback,
    tracking_enabled: AtomicBool,
    disposed: AtomicBool,
    pump_thread_id: AtomicU32,
    pump_thread: Mutex<Option<JoinHandle<()>>>,
    taskbar_created_msg: AtomicU32,
    proxy_hwnd_raw: AtomicU64,
}

struct TrayPumpState {
    shared: Arc<TrayShared>,
    proxy_hwnd: HWND,
    reconcile_timer_id: usize,
    emit_timer_id: usize,
    broadcast_sent: bool,
}

impl TrayPumpState {
    fn new(shared: Arc<TrayShared>) -> Self {
        Self {
            shared,
            proxy_hwnd: HWND::default(),
            reconcile_timer_id: 0,
            emit_timer_id: 0,
            broadcast_sent: false,
        }
    }

    fn arm_emit_debounce(&mut self) {
        if self.emit_timer_id != 0 {
            return;
        }
        // SAFETY: `SetTimer` installs a thread-scoped timer on the pump thread's message queue.
        let id = unsafe { SetTimer(HWND::default(), 0, DEBOUNCE_EMIT_MS, None) };
        if id != 0 {
            self.emit_timer_id = id;
        }
    }

    fn cancel_emit_debounce(&mut self) {
        if self.emit_timer_id != 0 {
            // SAFETY: Kills the thread timer created by `arm_emit_debounce`.
            unsafe {
                let _ = KillTimer(HWND::default(), self.emit_timer_id);
            }
            self.emit_timer_id = 0;
        }
    }

    fn sync_enabled(&mut self, enabled: bool) {
        if enabled {
            if self.proxy_hwnd.0.is_null() {
                self.proxy_hwnd = create_proxy_tray_window(&self.shared);
                self.shared
                    .proxy_hwnd_raw
                    .store(self.proxy_hwnd.0 as usize as u64, Ordering::Release);
            }
            if !self.proxy_hwnd.0.is_null() {
                promote_proxy_topmost(self.proxy_hwnd);
                if !self.broadcast_sent {
                    self.broadcast_sent = true;
                    let msg = self.shared.taskbar_created_msg.load(Ordering::Acquire);
                    if msg != 0 && !find_explorer_taskbar_hwnd().0.is_null() {
                        // SAFETY: Asynchronous broadcast asks running tray clients to re-register icons.
                        unsafe {
                            let _ = SendNotifyMessageW(HWND_BROADCAST, msg, WPARAM(0), LPARAM(0));
                        }
                    }
                }
            }
            if self.reconcile_timer_id == 0 {
                // SAFETY: Installs the thread-scoped icon reconciliation timer.
                let id = unsafe { SetTimer(HWND::default(), 0, RECONCILE_INTERVAL_MS, None) };
                if id != 0 {
                    self.reconcile_timer_id = id;
                }
            }
        } else {
            self.teardown();
        }
    }

    fn teardown(&mut self) {
        self.cancel_emit_debounce();
        if self.reconcile_timer_id != 0 {
            // SAFETY: Kills the reconciliation timer owned by this thread.
            unsafe {
                let _ = KillTimer(HWND::default(), self.reconcile_timer_id);
            }
            self.reconcile_timer_id = 0;
        }
        self.shared.proxy_hwnd_raw.store(0, Ordering::Release);
        if !self.proxy_hwnd.0.is_null() {
            // SAFETY: `self.proxy_hwnd` was created on this same thread by `create_proxy_tray_window`.
            unsafe {
                let _ = DestroyWindow(self.proxy_hwnd);
            }
            self.proxy_hwnd = HWND::default();
        }
        self.broadcast_sent = false;
    }
}

thread_local! {
    static ACTIVE_TRAY_PUMP: RefCell<Option<TrayPumpState>> = const { RefCell::new(None) };
}

/// Native Windows 11 System Tray icon monitor & interaction dispatcher.
pub struct SystemTrayMonitor {
    shared: Arc<TrayShared>,
}

impl SystemTrayMonitor {
    /// Creates a new `SystemTrayMonitor` with a change notification callback.
    pub fn new<F>(on_icons: F) -> Self
    where
        F: Fn(Vec<TrayIconItem>) + Send + Sync + 'static,
    {
        Self {
            shared: Arc::new(TrayShared {
                inner: Mutex::new(TrayStateInner::default()),
                known_folders: Mutex::new(HashMap::new()),
                callback: Arc::new(on_icons),
                tracking_enabled: AtomicBool::new(false),
                disposed: AtomicBool::new(false),
                pump_thread_id: AtomicU32::new(0),
                pump_thread: Mutex::new(None),
                taskbar_created_msg: AtomicU32::new(0),
                proxy_hwnd_raw: AtomicU64::new(0),
            }),
        }
    }

    /// Creates a `SystemTrayMonitor` with a no-op callback (useful for tests).
    pub fn new_noop() -> Self {
        Self::new(|_| {})
    }

    /// Enables or disables live system tray interception (0% CPU when disabled).
    pub fn set_tracking_enabled(&self, enabled: bool) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        self.shared
            .tracking_enabled
            .store(enabled, Ordering::Release);
        if enabled {
            self.ensure_pump_thread();
        }
        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_APP-range message to our dedicated tray message-pump thread.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_TRAY_CONFIG_CHANGED, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// Requests a snapshot refresh (`rebroadcast == true` re-broadcasts `TaskbarCreated`).
    pub fn request_snapshot(&self, rebroadcast: bool) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        self.ensure_pump_thread();
        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_APP-range snapshot request to our tray message-pump thread.
            unsafe {
                let _ = PostThreadMessageW(
                    tid,
                    WM_TRAY_REQUEST_SNAPSHOT,
                    WPARAM(usize::from(rebroadcast)),
                    LPARAM(0),
                );
            }
        }
    }

    /// Dispatches a mouse/activation interaction (`leftClick`, `doubleClick`, `rightClick`, `middleClick`)
    /// directly to the target tray icon without popping up the Windows taskbar.
    pub fn execute_action(&self, payload: &TrayIconActionPayload) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let target_opt = {
            let guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.icons.get(&payload.id).cloned()
        };

        let pt = resolve_action_cursor_point(payload.screen_x, payload.screen_y);
        {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.last_anchor_xy = Some((pt.x, pt.y));
        }

        if let Some(item) = target_opt {
            if item.u_callback_message != 0 {
                if let Some(hwnd) = valid_hwnd(item.hwnd) {
                    dispatch_native_tray_click(
                        hwnd,
                        item.pid,
                        item.u_id,
                        item.u_callback_message,
                        item.u_version,
                        payload.action,
                        pt,
                    );
                    return;
                }
            }
        }

        // Fallback for pre-existing background apps whose callback message wasn't observed yet.
        if let Some(exe_path) = payload.id.strip_prefix("fallback:") {
            if matches!(
                payload.action,
                TrayIconActionKind::LeftClick | TrayIconActionKind::DoubleClick
            ) {
                activate_fallback_background_app(exe_path);
            }
        }
    }

    /// Cleanly destroys the proxy `"Shell_TrayWnd"` window and exits the pump thread.
    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.shared.tracking_enabled.store(false, Ordering::Release);

        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: `WM_QUIT` terminates `GetMessageW` cleanly so `teardown()` runs on the pump thread.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }

        let handle = self
            .shared
            .pump_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(join) = handle {
            if join.thread().id() != thread::current().id() {
                let _ = join.join();
            }
        }
    }

    fn ensure_pump_thread(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        let mut guard = self
            .shared
            .pump_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.is_some() || self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let shared = Arc::clone(&self.shared);
        let (tx, rx) = mpsc::sync_channel::<u32>(1);
        if let Ok(handle) = thread::Builder::new()
            .name("liquid-tray-monitor".to_string())
            .spawn(move || tray_pump_thread(shared, tx))
        {
            *guard = Some(handle);
            drop(guard);
            if let Ok(tid) = rx.recv() {
                self.shared.pump_thread_id.store(tid, Ordering::Release);
            }
        }
    }
}

impl Drop for SystemTrayMonitor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn tray_pump_thread(shared: Arc<TrayShared>, ready_tx: mpsc::SyncSender<u32>) {
    let _com = ComStaGuard::enter();

    // SAFETY: `RegisterWindowMessageW` registers or returns the global `"TaskbarCreated"` ID.
    let taskbar_msg = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
    shared
        .taskbar_created_msg
        .store(taskbar_msg, Ordering::Release);

    // SAFETY: Force-creating the thread message queue before sending `tid` prevents `PostThreadMessageW` races.
    let tid = unsafe {
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_NOREMOVE);
        GetCurrentThreadId()
    };

    ACTIVE_TRAY_PUMP.with(|slot| {
        *slot.borrow_mut() = Some(TrayPumpState::new(Arc::clone(&shared)));
    });

    let enabled = shared.tracking_enabled.load(Ordering::Acquire);
    sync_pump_enabled(&shared, enabled);

    let _ = ready_tx.send(tid);

    // SAFETY: Standard Win32 STA message pump idling at 0% CPU in `GetMessageW`.
    unsafe {
        let mut msg = MSG::default();
        while !shared.disposed.load(Ordering::Acquire)
            && GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0
        {
            match msg.message {
                WM_TRAY_CONFIG_CHANGED => {
                    let enabled = shared.tracking_enabled.load(Ordering::Acquire);
                    sync_pump_enabled(&shared, enabled);
                }
                WM_TRAY_REQUEST_SNAPSHOT => {
                    let rebroadcast = msg.wParam.0 != 0;
                    if shared.tracking_enabled.load(Ordering::Acquire) {
                        if rebroadcast {
                            ACTIVE_TRAY_PUMP.with(|slot| {
                                if let Some(state) = slot.borrow_mut().as_mut() {
                                    if !state.proxy_hwnd.0.is_null() {
                                        promote_proxy_topmost(state.proxy_hwnd);
                                    }
                                }
                            });
                            let created_msg = shared.taskbar_created_msg.load(Ordering::Acquire);
                            if created_msg != 0 && !find_explorer_taskbar_hwnd().0.is_null() {
                                let _ = SendNotifyMessageW(
                                    HWND_BROADCAST,
                                    created_msg,
                                    WPARAM(0),
                                    LPARAM(0),
                                );
                            }
                        }
                        prune_dead_icons(&shared);
                        if rebroadcast {
                            refresh_registry_meta(&shared);
                        }
                        resolve_pending_icons(&shared);
                        emit_icons_if_changed(&shared, true);
                    }
                }
                WM_TIMER => {
                    let timer_id = msg.wParam.0;
                    let mut do_reconcile = false;
                    let mut do_emit = false;
                    ACTIVE_TRAY_PUMP.with(|slot| {
                        if let Some(state) = slot.borrow_mut().as_mut() {
                            if timer_id == state.emit_timer_id {
                                state.cancel_emit_debounce();
                                do_emit = true;
                            } else if timer_id == state.reconcile_timer_id {
                                do_reconcile = true;
                            }
                        }
                    });
                    if shared.tracking_enabled.load(Ordering::Acquire) {
                        if do_reconcile {
                            reconcile_proxy_and_icons(&shared);
                        } else if do_emit {
                            resolve_pending_icons(&shared);
                            emit_icons_if_changed(&shared, false);
                        }
                    }
                }
                _ => {}
            }

            let _ = TranslateMessage(&msg);
            let _ = DispatchMessageW(&msg);
        }
    }

    ACTIVE_TRAY_PUMP.with(|slot| {
        if let Some(mut state) = slot.borrow_mut().take() {
            state.teardown();
        }
    });
}

fn sync_pump_enabled(shared: &Arc<TrayShared>, enabled: bool) {
    ACTIVE_TRAY_PUMP.with(|slot| {
        if let Some(state) = slot.borrow_mut().as_mut() {
            state.sync_enabled(enabled);
        }
    });
    if enabled {
        refresh_registry_meta(shared);
        resolve_pending_icons(shared);
        emit_icons_if_changed(shared, true);
    }
}

fn create_proxy_tray_window(shared: &Arc<TrayShared>) -> HWND {
    // SAFETY: Standard Win32 class registration & invisible `Shell_TrayWnd` proxy window creation.
    unsafe {
        let h_inst = GetModuleHandleW(PCWSTR::null()).unwrap_or_default();
        let class_wide = to_wide_null("Shell_TrayWnd");
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(tray_proxy_wnd_proc),
            hInstance: h_inst.into(),
            lpszClassName: PCWSTR(class_wide.as_ptr()),
            ..WNDCLASSEXW::default()
        };
        let _ = RegisterClassExW(&wc);

        let raw_shared = Arc::into_raw(Arc::clone(shared));
        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            PCWSTR(class_wide.as_ptr()),
            w!(""),
            WS_POPUP,
            0,
            0,
            0,
            0,
            HWND::default(),
            HMENU::default(),
            h_inst,
            Some(raw_shared.cast::<c_void>()),
        )
        .unwrap_or_else(|_| HWND::default());

        if hwnd.0.is_null() {
            drop(Arc::from_raw(raw_shared));
            return HWND::default();
        }

        let _ = ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW, None);
        let created_msg = shared.taskbar_created_msg.load(Ordering::Acquire);
        if created_msg != 0 {
            let _ = ChangeWindowMessageFilterEx(hwnd, created_msg, MSGFLT_ALLOW, None);
        }

        hwnd
    }
}

fn promote_proxy_topmost(proxy_hwnd: HWND) {
    if proxy_hwnd.0.is_null() {
        return;
    }
    // SAFETY: `proxy_hwnd` is a valid HWND owned by this thread; `SetWindowPos` keeps it at the
    // top of the topmost Z-band without activating or making it visible.
    unsafe {
        let top = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()).unwrap_or_default();
        if top != proxy_hwnd {
            let _ = SetWindowPos(
                proxy_hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

unsafe extern "system" fn tray_proxy_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCREATE {
        if lparam.0 != 0 {
            // SAFETY: `lparam` points to `CREATESTRUCTW` during `WM_NCCREATE`.
            let cs = unsafe { &*(lparam.0 as *const CREATESTRUCTW) };
            let ptr = cs.lpCreateParams as isize;
            // SAFETY: Stores `Arc<TrayShared>` raw pointer in `GWLP_USERDATA`.
            unsafe {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, ptr);
            }
        }
        // SAFETY: Forwards `WM_NCCREATE` to `DefWindowProcW`.
        return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
    }

    // SAFETY: Reads `Arc<TrayShared>` raw pointer stored on `WM_NCCREATE`.
    let user_ptr = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const TrayShared;
    if msg == WM_NCDESTROY {
        if !user_ptr.is_null() {
            // SAFETY: Balances `Arc::into_raw` in `create_proxy_tray_window`.
            unsafe {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                drop(Arc::from_raw(user_ptr));
            }
        }
        // SAFETY: Standard window teardown.
        return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
    }

    if !user_ptr.is_null() && msg == WM_COPYDATA && lparam.0 != 0 {
        // SAFETY: `user_ptr` remains alive until `WM_NCDESTROY` and `lparam` points to a valid `COPYDATASTRUCT`.
        let shared = unsafe { &*user_ptr };
        let cds = unsafe { &*(lparam.0 as *const COPYDATASTRUCT) };
        let dw_data = cds.dwData;

        if dw_data == 1 && !cds.lpData.is_null() && cds.cbData > 0 {
            let byte_len = (cds.cbData as usize).min(MAX_COPYDATA_BYTES);
            // SAFETY: `cds.lpData` is valid for `cds.cbData` bytes for the duration of `WM_COPYDATA`.
            let bytes = unsafe { std::slice::from_raw_parts(cds.lpData.cast::<u8>(), byte_len) };
            if let Some(parsed) = parse_shell_tray_data(bytes) {
                handle_parsed_tray_message(shared, parsed);
                ACTIVE_TRAY_PUMP.with(|slot| {
                    if let Some(state) = slot.borrow_mut().as_mut() {
                        state.arm_emit_debounce();
                    }
                });
            }
        }

        // Forward synchronously to Explorer's real `Shell_TrayWnd` so native taskbar & AppBar stay intact.
        let explorer_hwnd = find_explorer_taskbar_hwnd();
        let mut forwarded_result: usize = 0;
        let forwarded_ok = if !explorer_hwnd.0.is_null() && explorer_hwnd != hwnd {
            let forward_wparam = if wparam.0 != 0 {
                wparam
            } else {
                WPARAM(hwnd.0 as usize)
            };
            // SAFETY: `explorer_hwnd` is validated and `lparam` points to `COPYDATASTRUCT` alive for this call.
            unsafe {
                SendMessageTimeoutW(
                    explorer_hwnd,
                    WM_COPYDATA,
                    forward_wparam,
                    lparam,
                    SMTO_ABORTIFHUNG,
                    500,
                    Some(&mut forwarded_result),
                )
                .0 != 0
            }
        } else {
            false
        };

        // For `Shell_NotifyIconGetRect` (`dwData == 3`), return our anchor rect if Explorer's taskbar is hidden.
        if dw_data == 3 && (!forwarded_ok || forwarded_result == 0) {
            if !cds.lpData.is_null() && cds.cbData >= 40 {
                // SAFETY: `cds.lpData` is valid for at least 40 bytes.
                let bytes = unsafe { std::slice::from_raw_parts(cds.lpData.cast::<u8>(), 40) };
                if let Some((sub, _, _, _)) = parse_notify_icon_rect_data(bytes) {
                    if let Some(packed) = resolve_fallback_icon_rect_word(shared, sub) {
                        return LRESULT(packed);
                    }
                }
            }
        }

        if forwarded_ok {
            return LRESULT(forwarded_result as isize);
        }
        if dw_data == 1 {
            return LRESULT(1);
        }
    }

    // SAFETY: Default handling for all other messages.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn resolve_fallback_icon_rect_word(shared: &TrayShared, sub: u32) -> Option<isize> {
    let (ax, ay) = {
        let guard = shared.inner.lock().ok()?;
        guard.last_anchor_xy
    }
    .unwrap_or_else(|| {
        let pt = resolve_action_cursor_point(None, None);
        (pt.x, pt.y)
    });

    let (x, y) = match sub {
        2 => (ax.saturating_sub(16), ay.saturating_sub(16)),
        1 => (ax.saturating_add(16), ay.saturating_add(16)),
        _ => return None,
    };
    let packed = ((x as i16 as u16 as usize) | ((y as i16 as u16 as usize) << 16)) as isize;
    Some(packed)
}

fn handle_parsed_tray_message(shared: &TrayShared, parsed: ParsedShellTrayMessage) {
    if parsed.hwnd == 0 {
        return;
    }

    // Check GUID lookup first, then `(hwnd, u_id)` fallback so apps mixing NIF_GUID on ADD vs MODIFY match cleanly.
    let existing_key = {
        let guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        let guid_key = parsed
            .guid_item
            .map(|g| build_tray_icon_key(parsed.hwnd, parsed.u_id, Some(g)));
        if let Some(ref k) = guid_key {
            if guard.icons.contains_key(k) {
                Some(k.clone())
            } else {
                guard
                    .key_by_hwnd_uid
                    .get(&(parsed.hwnd, parsed.u_id))
                    .cloned()
            }
        } else {
            guard
                .key_by_hwnd_uid
                .get(&(parsed.hwnd, parsed.u_id))
                .cloned()
        }
    };

    let key = existing_key
        .unwrap_or_else(|| build_tray_icon_key(parsed.hwnd, parsed.u_id, parsed.guid_item));

    if parsed.dw_message == NIM_DELETE.0 {
        let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.icons.remove(&key);
        guard.key_by_hwnd_uid.remove(&(parsed.hwnd, parsed.u_id));
        return;
    }

    if parsed.dw_message == NIM_SETVERSION.0 {
        if let Some(ver) = parsed.u_version {
            let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.icons.get_mut(&key) {
                entry.u_version = ver;
            }
        }
        return;
    }

    if parsed.dw_message != NIM_ADD.0 && parsed.dw_message != NIM_MODIFY.0 {
        return;
    }

    let extracted_icon = if (parsed.u_flags & NIF_ICON.0) != 0 && parsed.h_icon_raw != 0 {
        let hicon = HICON(parsed.h_icon_raw as *mut c_void);
        hicon_to_png_data_url(hicon)
    } else {
        None
    };

    let mut pid: u32 = 0;
    if let Some(hwnd) = valid_hwnd(parsed.hwnd) {
        // SAFETY: `hwnd` is validated by `valid_hwnd`.
        unsafe {
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
    }

    let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
    let next_order = guard.next_order;
    if !guard.icons.contains_key(&key) {
        guard.next_order = next_order.saturating_add(1);
    }

    let entry = guard
        .icons
        .entry(key.clone())
        .or_insert_with(|| TrackedNativeIcon {
            id: key.clone(),
            hwnd: parsed.hwnd,
            u_id: parsed.u_id,
            pid,
            process_name: String::new(),
            exe_path: String::new(),
            u_callback_message: 0,
            u_version: 0,
            guid_item: parsed.guid_item,
            tooltip: String::new(),
            hidden: false,
            icon_data_url: None,
            order: next_order,
            exe_hint: None,
            resolve_pending: true,
        });

    entry.hwnd = parsed.hwnd;
    entry.u_id = parsed.u_id;
    if pid != 0 && pid != entry.pid {
        entry.pid = pid;
        entry.process_name.clear();
        entry.exe_path.clear();
        entry.icon_data_url = None;
        entry.exe_hint = None;
        entry.resolve_pending = true;
    }
    if parsed.exe_hint.is_some() && entry.exe_path.is_empty() && entry.exe_hint != parsed.exe_hint {
        entry.exe_hint = parsed.exe_hint;
        entry.resolve_pending = true;
    }
    if (parsed.u_flags & NIF_MESSAGE.0) != 0 && parsed.u_callback_message != 0 {
        entry.u_callback_message = parsed.u_callback_message;
    }
    if let Some(guid) = parsed.guid_item {
        entry.guid_item = Some(guid);
    }
    if let Some(tip) = parsed.tip {
        entry.tooltip = tip;
    }
    if (parsed.u_flags & NIF_STATE.0) != 0 && (parsed.dw_state_mask & NIS_HIDDEN.0) != 0 {
        entry.hidden = (parsed.dw_state & NIS_HIDDEN.0) != 0;
    }
    if let Some(url) = extracted_icon {
        entry.icon_data_url = Some(url);
    }

    guard
        .key_by_hwnd_uid
        .insert((parsed.hwnd, parsed.u_id), key);
}

fn reconcile_proxy_and_icons(shared: &Arc<TrayShared>) {
    ACTIVE_TRAY_PUMP.with(|slot| {
        if let Some(state) = slot.borrow_mut().as_mut() {
            if !state.proxy_hwnd.0.is_null() {
                promote_proxy_topmost(state.proxy_hwnd);
            }
        }
    });
    let pruned = prune_dead_icons(shared);
    let heavy_refresh = shared
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .last_heavy_refresh
        .is_none_or(|last| last.elapsed() >= HEAVY_REFRESH_INTERVAL);
    if heavy_refresh {
        refresh_registry_meta(shared);
    }
    if pruned || heavy_refresh {
        emit_icons_if_changed(shared, false);
    }
}

fn prune_dead_icons(shared: &Arc<TrayShared>) -> bool {
    let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
    let TrayStateInner {
        icons,
        key_by_hwnd_uid,
        ..
    } = &mut *guard;
    let before = icons.len();
    icons.retain(|_, item| {
        if valid_hwnd(item.hwnd).is_some() {
            true
        } else {
            key_by_hwnd_uid.remove(&(item.hwnd, item.u_id));
            false
        }
    });
    icons.len() != before
}

fn resolve_pending_icons(shared: &TrayShared) {
    let pending = {
        let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .icons
            .values_mut()
            .filter_map(|entry| {
                std::mem::take(&mut entry.resolve_pending).then(|| {
                    (
                        entry.id.clone(),
                        entry.pid,
                        entry.order,
                        entry.exe_hint.clone(),
                        entry.icon_data_url.is_none(),
                    )
                })
            })
            .collect::<Vec<_>>()
    };
    for (id, pid, order, hint, needs_icon) in pending {
        let mut path = if pid != 0 {
            query_process_exe_path(pid, None)
        } else {
            String::new()
        };
        if path.is_empty() {
            if let Some(hint) = hint {
                path = expand_known_folder_path(shared, &hint);
            }
        }
        let icon = if needs_icon && !path.is_empty() {
            extract_icon_data_url(&path, 0, "", &path, HWND::default())
        } else {
            None
        };
        // STA shell calls can dispatch window messages, so recheck the entry after returning.
        let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard
            .icons
            .get_mut(&id)
            .filter(|entry| entry.pid == pid && entry.order == order && !entry.resolve_pending)
        {
            entry.process_name = derive_process_name(&path, None);
            entry.exe_path = path;
            if entry.icon_data_url.is_none() {
                entry.icon_data_url = icon;
            }
        }
    }
}

fn refresh_registry_meta(shared: &Arc<TrayShared>) {
    let meta = read_notify_icon_settings_registry(shared);
    let fallback = collect_fallback_items(&meta);
    let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
    guard.registry_meta = meta;
    guard.fallback_items = fallback;
    guard.last_heavy_refresh = Some(Instant::now());
}

fn emit_icons_if_changed(shared: &Arc<TrayShared>, force: bool) {
    let items = build_merged_tray_items(shared);
    let sig = compute_items_signature(&items);

    let should_emit = {
        let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        if force || guard.last_emitted_sig != sig {
            guard.last_emitted_sig = sig;
            true
        } else {
            false
        }
    };

    if should_emit {
        (shared.callback)(items);
    }
}

fn build_merged_tray_items(shared: &Arc<TrayShared>) -> Vec<TrayIconItem> {
    let guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
    let native_icons = &guard.icons;
    let registry_meta = &guard.registry_meta;

    let mut result: Vec<TrayIconItem> = Vec::with_capacity(native_icons.len() + 4);
    let mut seen_exe_norms: HashSet<String> = HashSet::new();

    for native in native_icons.values() {
        if native.hidden {
            continue;
        }
        let exe_norm = normalize_exe_path(&native.exe_path);
        if !exe_norm.is_empty() {
            seen_exe_norms.insert(exe_norm.clone());
        }

        let guid_norm = native.guid_item.map(|g| format_guid_bytes(&g));
        let meta = find_matching_meta(registry_meta, guid_norm.as_deref(), &exe_norm);
        let is_promoted = meta.is_some_and(|m| m.is_promoted);

        let tooltip = if !native.tooltip.trim().is_empty() {
            native.tooltip.trim().to_string()
        } else if let Some(m) = meta.filter(|m| !m.initial_tooltip.trim().is_empty()) {
            m.initial_tooltip.trim().to_string()
        } else {
            String::new()
        };

        let title = format_tray_app_title(&native.exe_path, &native.process_name, &tooltip);
        let effective_tooltip = if tooltip.is_empty() {
            title.clone()
        } else {
            tooltip
        };

        let icon_data_url = native
            .icon_data_url
            .clone()
            .or_else(|| meta.and_then(|m| m.snapshot_data_url.clone()));

        result.push(TrayIconItem {
            id: native.id.clone(),
            hwnd: native.hwnd.to_string(),
            u_id: native.u_id,
            pid: native.pid,
            process_name: native.process_name.clone(),
            exe_path: native.exe_path.clone(),
            title,
            tooltip: effective_tooltip,
            icon_data_url,
            is_promoted,
            is_native: true,
            order: native.order,
        });
    }

    result.extend(
        guard
            .fallback_items
            .iter()
            .filter(|(path, _)| !seen_exe_norms.contains(path))
            .map(|(_, item)| item.clone()),
    );
    result.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.title.cmp(&b.title)));
    result
}

fn collect_fallback_items(registry_meta: &[NotifySettingMeta]) -> Vec<(String, TrayIconItem)> {
    let candidates: HashMap<_, _> = registry_meta
        .iter()
        .filter(|meta| {
            meta.snapshot_data_url.is_some() && is_fallback_tray_candidate(&meta.exe_norm)
        })
        .map(|meta| (meta.exe_norm.as_str(), meta))
        .collect();
    if candidates.is_empty() {
        return Vec::new();
    }
    let candidate_names: HashSet<_> = candidates
        .keys()
        .filter_map(|path| Path::new(path).file_name()?.to_str())
        .collect();
    let visible_pids = collect_visible_app_pids();
    let self_pid = std::process::id();
    let mut processes: Vec<_> = build_process_exe_map().into_iter().collect();
    processes.sort_unstable_by_key(|(pid, _)| *pid);

    let mut result = Vec::new();
    let mut seen_paths = HashSet::new();
    for (pid, snapshot_name) in processes {
        if pid == 0
            || pid == self_pid
            || visible_pids.contains(&pid)
            || !candidate_names.contains(snapshot_name.to_lowercase().as_str())
        {
            continue;
        }
        let exe_path = query_process_exe_path(pid, Some(&snapshot_name));
        let exe_norm = normalize_exe_path(&exe_path);
        let Some(meta) = candidates.get(exe_norm.as_str()) else {
            continue;
        };
        if !seen_paths.insert(meta.exe_norm.as_str()) {
            continue;
        }
        let process_name = derive_process_name(&exe_path, Some(&snapshot_name));
        let tooltip = meta.initial_tooltip.trim().to_string();
        let title = format_tray_app_title(&exe_path, &process_name, &tooltip);
        let tooltip = if tooltip.is_empty() {
            title.clone()
        } else {
            tooltip
        };
        result.push((
            exe_norm,
            TrayIconItem {
                id: format!("fallback:{exe_path}"),
                hwnd: "0".to_string(),
                u_id: 0,
                pid,
                process_name,
                exe_path,
                title,
                tooltip,
                icon_data_url: meta.snapshot_data_url.clone(),
                is_promoted: meta.is_promoted,
                is_native: false,
                order: 1_000_000 + result.len() as u64,
            },
        ));
    }
    result
}

fn find_matching_meta<'a>(
    metas: &'a [NotifySettingMeta],
    guid_norm: Option<&str>,
    exe_norm: &str,
) -> Option<&'a NotifySettingMeta> {
    if let Some(g) = guid_norm {
        if let Some(m) = metas
            .iter()
            .find(|m| m.icon_guid_norm.as_deref() == Some(g))
        {
            return Some(m);
        }
    }
    if !exe_norm.is_empty() {
        return metas.iter().find(|m| m.exe_norm == exe_norm);
    }
    None
}

fn read_notify_icon_settings_registry(shared: &TrayShared) -> Vec<NotifySettingMeta> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(root) = hkcu.open_subkey_with_flags(NOTIFY_SETTINGS_REG_PATH, KEY_READ) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for sub_name in root.enum_keys().flatten() {
        let Ok(sub) = root.open_subkey_with_flags(&sub_name, KEY_READ) else {
            continue;
        };
        let raw_exe: String = sub.get_value("ExecutablePath").unwrap_or_default();
        let expanded_exe = expand_known_folder_path(shared, &raw_exe);
        let exe_norm = normalize_exe_path(&expanded_exe);
        let initial_tooltip: String = sub.get_value("InitialTooltip").unwrap_or_default();
        let promoted_val: u32 = sub.get_value("IsPromoted").unwrap_or(0);
        let guid_raw: String = sub.get_value("IconGuid").unwrap_or_default();
        let icon_guid_norm = normalize_guid_str(&guid_raw);

        let snapshot_data_url = sub
            .get_raw_value("IconSnapshot")
            .ok()
            .and_then(|rv| png_bytes_to_data_url(&rv.bytes));

        if exe_norm.is_empty() && icon_guid_norm.is_none() {
            continue;
        }

        out.push(NotifySettingMeta {
            exe_norm,
            initial_tooltip,
            is_promoted: promoted_val == 1,
            icon_guid_norm,
            snapshot_data_url,
        });
    }
    out
}

fn expand_known_folder_path(shared: &TrayShared, raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with('{') {
        return trimmed.to_string();
    }
    let Some(close_idx) = trimmed.find('}') else {
        return trimmed.to_string();
    };
    let guid_str = &trimmed[..=close_idx];
    let rest = trimmed[(close_idx + 1)..].trim_start_matches(['\\', '/']);
    let cache_key = guid_str.to_ascii_lowercase();
    let cached = shared
        .known_folders
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&cache_key)
        .cloned();
    let resolved_dir = if let Some(dir) = cached {
        dir
    } else {
        let guid_wide = to_wide_null(guid_str);
        // SAFETY: SHGetKnownFolderPath returns a string allocated with CoTaskMemAlloc.
        let dir = unsafe {
            let Ok(guid) = CLSIDFromString(PCWSTR(guid_wide.as_ptr())) else {
                return trimmed.to_string();
            };
            let Ok(pwstr) = SHGetKnownFolderPath(&guid, KNOWN_FOLDER_FLAG(0), HANDLE::default())
            else {
                return trimmed.to_string();
            };
            let dir = pwstr.to_string().unwrap_or_default();
            CoTaskMemFree(Some(pwstr.0.cast::<c_void>()));
            dir
        };
        let mut cache = shared
            .known_folders
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !dir.is_empty() && cache.len() < 128 {
            cache.insert(cache_key, dir.clone());
        }
        dir
    };

    if resolved_dir.is_empty() {
        trimmed.to_string()
    } else if rest.is_empty() {
        resolved_dir
    } else {
        Path::new(&resolved_dir)
            .join(rest)
            .to_string_lossy()
            .to_string()
    }
}

fn collect_visible_app_pids() -> HashSet<u32> {
    let mut pids = HashSet::with_capacity(32);
    let ptr = (&mut pids as *mut HashSet<u32>) as isize;
    // SAFETY: `EnumWindows` synchronously invokes `enum_visible_pid_proc` before returning.
    unsafe {
        let _ = EnumWindows(Some(enum_visible_pid_proc), LPARAM(ptr));
    }
    pids
}

unsafe extern "system" fn enum_visible_pid_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 || hwnd.0.is_null() {
        return TRUE;
    }
    // SAFETY: `lparam` points to `HashSet<u32>` on `collect_visible_app_pids`'s stack frame.
    let pids = unsafe { &mut *(lparam.0 as *mut HashSet<u32>) };

    // SAFETY: Read-only Win32 visibility & style checks on enumerated HWND.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return TRUE;
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as usize;
        if (ex_style & (WS_EX_TOOLWINDOW.0 as usize)) != 0
            || (ex_style & (WS_EX_NOACTIVATE.0 as usize)) != 0
        {
            return TRUE;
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
        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != 0 {
            pids.insert(pid);
        }
    }
    TRUE
}

fn dispatch_native_tray_click(
    hwnd: HWND,
    pid: u32,
    u_id: u32,
    callback_msg: u32,
    u_version: u32,
    action: TrayIconActionKind,
    pt: POINT,
) {
    // Allow target app to show popup menus / foreground windows cleanly without showing Explorer taskbar.
    // SAFETY: `hwnd` was validated by `valid_hwnd`; `AttachThreadInput` attachments are balanced.
    unsafe {
        if pid != 0 {
            let _ = AllowSetForegroundWindow(pid);
        } else {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }

        let fg = GetForegroundWindow();
        let mut dummy: u32 = 0;
        let fg_thread = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, Some(&mut dummy))
        } else {
            0
        };
        let cur_thread = GetCurrentThreadId();
        let attached = if fg_thread != 0 && fg_thread != cur_thread {
            AttachThreadInput(cur_thread, fg_thread, true).as_bool()
        } else {
            false
        };
        let _ = SetForegroundWindow(hwnd);
        if attached {
            let _ = AttachThreadInput(cur_thread, fg_thread, false);
        }
    }

    let post_event = |event_code: u32| {
        let (wparam, lparam) = if u_version >= NOTIFYICON_VERSION_4 {
            let wp =
                ((pt.x as i16 as u16 as usize) | ((pt.y as i16 as u16 as usize) << 16)) as usize;
            let lp = ((event_code as u16 as usize) | ((u_id as u16 as usize) << 16)) as isize;
            (WPARAM(wp), LPARAM(lp))
        } else {
            (WPARAM(u_id as usize), LPARAM(event_code as isize))
        };
        // SAFETY: `PostMessageW` is non-blocking so popup menus (`TrackPopupMenu`) inside the target
        // app never stall Liquid Desktop Studio's threads.
        unsafe {
            let _ = PostMessageW(hwnd, callback_msg, wparam, lparam);
        }
    };

    post_event(WM_MOUSEMOVE);
    match action {
        TrayIconActionKind::LeftClick => {
            post_event(WM_LBUTTONDOWN);
            post_event(WM_LBUTTONUP);
            if u_version >= NOTIFYICON_VERSION_4 {
                post_event(NIN_SELECT);
            }
        }
        TrayIconActionKind::DoubleClick => {
            post_event(WM_LBUTTONDBLCLK);
            post_event(WM_LBUTTONUP);
            if u_version >= NOTIFYICON_VERSION_4 {
                post_event(NIN_SELECT);
            }
        }
        TrayIconActionKind::RightClick => {
            post_event(WM_RBUTTONDOWN);
            post_event(WM_RBUTTONUP);
            if u_version >= 3 {
                post_event(WM_CONTEXTMENU);
            }
        }
        TrayIconActionKind::MiddleClick => {
            post_event(WM_MBUTTONDOWN);
            post_event(WM_MBUTTONUP);
        }
    }
}

fn activate_fallback_background_app(exe_path: &str) {
    let target_norm = normalize_exe_path(exe_path);
    if target_norm.is_empty() {
        return;
    }

    let proc_map = build_process_exe_map();
    let mut matching_pids = HashSet::new();
    for (pid, snap_name) in proc_map {
        let full = query_process_exe_path(pid, Some(&snap_name));
        if normalize_exe_path(&full) == target_norm {
            matching_pids.insert(pid);
        }
    }

    if !matching_pids.is_empty() {
        let mut found_hwnd = HWND::default();
        let mut state = (matching_pids, &mut found_hwnd);
        let ptr = (&mut state as *mut (HashSet<u32>, &mut HWND)) as isize;
        // SAFETY: `EnumWindows` synchronously checks top-level windows for the target PID.
        unsafe {
            let _ = EnumWindows(Some(enum_fallback_hwnd_proc), LPARAM(ptr));
        }
        if !found_hwnd.0.is_null() {
            // SAFETY: `GetForegroundWindow` is read-only; `found_hwnd` is a live top-level window.
            unsafe {
                let fg = GetForegroundWindow();
                if IsIconic(found_hwnd).as_bool() {
                    let _ = ShowWindowAsync(found_hwnd, SW_RESTORE);
                }
                restore_and_foreground_window(found_hwnd, fg);
            }
            return;
        }
    }

    let working_dir = Path::new(exe_path)
        .parent()
        .filter(|p| p.is_dir())
        .and_then(|p| p.to_str());
    let _ = shell_execute_open(exe_path, None, working_dir);
}

unsafe extern "system" fn enum_fallback_hwnd_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 || hwnd.0.is_null() {
        return TRUE;
    }
    // SAFETY: `lparam` points to `(HashSet<u32>, &mut HWND)` on `activate_fallback_background_app`'s stack.
    let state = unsafe { &mut *(lparam.0 as *mut (HashSet<u32>, &mut HWND)) };
    let mut pid: u32 = 0;
    // SAFETY: `hwnd` is supplied by `EnumWindows`.
    unsafe {
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if state.0.contains(&pid) && IsWindowVisible(hwnd).as_bool() {
            *state.1 = hwnd;
            return BOOL(0);
        }
    }
    TRUE
}

fn resolve_action_cursor_point(screen_x: Option<i32>, screen_y: Option<i32>) -> POINT {
    let mut pt = POINT::default();
    // SAFETY: `GetCursorPos` reads the physical screen pointer position.
    if unsafe { GetCursorPos(&mut pt) }.is_ok() {
        return pt;
    }
    POINT {
        x: screen_x.unwrap_or(0),
        y: screen_y.unwrap_or(0),
    }
}

fn compute_items_signature(items: &[TrayIconItem]) -> String {
    use std::fmt::Write;
    let mut sig = String::with_capacity(items.len() * 64);
    for item in items {
        let icon_len = item.icon_data_url.as_ref().map_or(0, String::len);
        let icon_head = item
            .icon_data_url
            .as_deref()
            .and_then(|s| s.get(s.len().saturating_sub(16)..))
            .unwrap_or("");
        let _ = write!(
            sig,
            "{}|{}|{}|{}|{}|{}|{};",
            item.id,
            item.title,
            item.tooltip,
            item.is_promoted,
            item.is_native,
            icon_len,
            icon_head
        );
    }
    sig
}

fn normalize_exe_path(path: &str) -> String {
    path.trim().to_lowercase().replace('/', "\\")
}

fn normalize_guid_str(raw: &str) -> Option<String> {
    let stripped: String = raw
        .trim()
        .trim_matches(['{', '}'])
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_hexdigit() || *c == '-')
        .collect();
    if stripped.len() == 36 {
        Some(stripped)
    } else {
        None
    }
}

fn format_guid_bytes(bytes: &[u8; 16]) -> String {
    let d1 = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let d2 = u16::from_le_bytes([bytes[4], bytes[5]]);
    let d3 = u16::from_le_bytes([bytes[6], bytes[7]]);
    format!(
        "{d1:08x}-{d2:04x}-{d3:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn decode_utf16_le_null(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    String::from_utf16_lossy(&units)
}

#[allow(dead_code)]
fn _keep_from_wide_null_used(buf: &[u16]) -> String {
    from_wide_null(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_u32_le(buf: &mut [u8], offset: usize, val: u32) {
        buf[offset..offset + 4].copy_from_slice(&val.to_le_bytes());
    }

    fn write_utf16_le(buf: &mut [u8], offset: usize, text: &str) {
        for (idx, unit) in text.encode_utf16().enumerate() {
            let pos = offset + idx * 2;
            if pos + 2 > buf.len() {
                break;
            }
            buf[pos..pos + 2].copy_from_slice(&unit.to_le_bytes());
        }
    }

    #[test]
    fn parses_windows11_v4_shelltraydata_payload_with_guid_and_exe_tail() {
        let mut buf = vec![0u8; 1484];
        write_u32_le(&mut buf, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut buf, 4, NIM_ADD.0);
        // NOTIFYICONDATA32W starts at offset 8, cbSize = 956
        write_u32_le(&mut buf, 8, 956);
        write_u32_le(&mut buf, 8 + 4, 0x0033_08DA); // hwnd
        write_u32_le(&mut buf, 8 + 8, 0x1234); // uID
        write_u32_le(
            &mut buf,
            8 + 12,
            NIF_MESSAGE.0 | NIF_ICON.0 | NIF_TIP.0 | NIF_STATE.0 | NIF_GUID.0,
        );
        write_u32_le(&mut buf, 8 + 16, 0x8001); // uCallbackMessage
        write_u32_le(&mut buf, 8 + 20, 0x0001_002B); // hIcon
        write_utf16_le(&mut buf, 8 + 24, "UniKey 4.6 RC5");
        write_u32_le(&mut buf, 8 + 280, NIS_HIDDEN.0);
        write_u32_le(&mut buf, 8 + 284, NIS_HIDDEN.0);
        write_u32_le(&mut buf, 8 + 800, 4);
        let guid_bytes: [u8; 16] = [
            0x44, 0x33, 0x22, 0x11, 0x66, 0x55, 0x88, 0x77, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE,
            0xFF, 0x00,
        ];
        buf[8 + 936..8 + 952].copy_from_slice(&guid_bytes);
        write_utf16_le(&mut buf, 8 + 956, r"C:\Program Files\UniKey\UniKeyNT.exe");

        let parsed = parse_shell_tray_data(&buf).expect("valid V4 SHELLTRAYDATA should parse");
        assert_eq!(parsed.dw_message, NIM_ADD.0);
        assert_eq!(parsed.hwnd, 0x0033_08DA);
        assert_eq!(parsed.u_id, 0x1234);
        assert_eq!(parsed.u_callback_message, 0x8001);
        assert_eq!(parsed.h_icon_raw, 0x0001_002B);
        assert_eq!(parsed.tip.as_deref(), Some("UniKey 4.6 RC5"));
        assert_eq!(parsed.dw_state, NIS_HIDDEN.0);
        assert_eq!(parsed.dw_state_mask, NIS_HIDDEN.0);
        assert_eq!(parsed.u_version, None); // Only populated on NIM_SETVERSION
        assert_eq!(parsed.guid_item, Some(guid_bytes));
        assert_eq!(
            parsed.exe_hint.as_deref(),
            Some(r"C:\Program Files\UniKey\UniKeyNT.exe")
        );
        assert_eq!(
            build_tray_icon_key(parsed.hwnd, parsed.u_id, parsed.guid_item),
            "guid:11223344-5566-7788-99aa-bbccddeeff00"
        );
    }

    #[test]
    fn parses_legacy_v1_and_setversion_and_rect_queries_safely() {
        let mut v1 = vec![0u8; 8 + 152];
        write_u32_le(&mut v1, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut v1, 4, NIM_MODIFY.0);
        write_u32_le(&mut v1, 8, 152);
        write_u32_le(&mut v1, 8 + 4, 0x42);
        write_u32_le(&mut v1, 8 + 8, 7);
        write_u32_le(&mut v1, 8 + 12, NIF_TIP.0);
        write_utf16_le(&mut v1, 8 + 24, "Legacy Tooltip");

        let p1 = parse_shell_tray_data(&v1).expect("V1 payload should parse");
        assert_eq!(p1.tip.as_deref(), Some("Legacy Tooltip"));
        assert_eq!(p1.guid_item, None);
        assert_eq!(
            build_tray_icon_key(p1.hwnd, p1.u_id, p1.guid_item),
            "hwnd:66:uid:7"
        );

        let mut set_ver = vec![0u8; 8 + 956];
        write_u32_le(&mut set_ver, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut set_ver, 4, NIM_SETVERSION.0);
        write_u32_le(&mut set_ver, 8, 956);
        write_u32_le(&mut set_ver, 8 + 4, 0x42);
        write_u32_le(&mut set_ver, 8 + 8, 7);
        write_u32_le(&mut set_ver, 8 + 800, 4);
        let pv = parse_shell_tray_data(&set_ver).expect("NIM_SETVERSION should parse");
        assert_eq!(pv.u_version, Some(4));

        // Reject invalid magic or truncated buffers cleanly
        assert!(parse_shell_tray_data(&[0u8; 12]).is_none());
        let mut bad_magic = v1.clone();
        bad_magic[0] = 0xFF;
        assert!(parse_shell_tray_data(&bad_magic).is_none());

        // Verify dwData == 3 Shell_NotifyIconGetRect parser
        let mut rect_q = vec![0u8; 40];
        write_u32_le(&mut rect_q, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut rect_q, 4, 2);
        write_u32_le(&mut rect_q, 8, 32);
        write_u32_le(&mut rect_q, 16, 0x0079_0C9C);
        write_u32_le(&mut rect_q, 20, 0x42);
        let (sub, hwnd, uid, _) = parse_notify_icon_rect_data(&rect_q).expect("rect query parses");
        assert_eq!(sub, 2);
        assert_eq!(hwnd, 0x0079_0C9C);
        assert_eq!(uid, 0x42);
    }

    #[cfg(target_pointer_width = "64")]
    #[test]
    fn tray_handles_are_zero_extended_from_the_wire() {
        let mut tray = [0u8; 8 + 152];
        write_u32_le(&mut tray, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut tray, 8, 152);
        write_u32_le(&mut tray, 8 + 4, 0xF123_4567);
        write_u32_le(&mut tray, 8 + 20, 0xFEDC_BA98);
        let parsed = parse_shell_tray_data(&tray).unwrap();
        assert_eq!(parsed.hwnd, 0xF123_4567);
        assert_eq!(parsed.h_icon_raw, 0xFEDC_BA98);

        let mut rect = [0u8; 40];
        write_u32_le(&mut rect, 0, SHELLTRAYDATA_MAGIC);
        write_u32_le(&mut rect, 16, 0xF123_4567);
        assert_eq!(parse_notify_icon_rect_data(&rect).unwrap().1, 0xF123_4567);
    }

    #[test]
    fn formats_app_titles_png_detection_and_fallback_filters() {
        assert_eq!(
            format_tray_app_title(r"C:\Program Files\UniKey\UniKeyNT.exe", "UniKeyNT", ""),
            "UniKey"
        );
        assert_eq!(
            format_tray_app_title(
                r"C:\Windows\System32\SecurityHealthSystray.exe",
                "SecurityHealthSystray",
                ""
            ),
            "Windows Security"
        );
        assert_eq!(
            format_tray_app_title(r"C:\Tools\CustomTool.exe", "CustomTool", ""),
            "CustomTool"
        );

        assert!(is_png_bytes(&[137, 80, 78, 71, 13, 10, 26, 10, 0]));
        assert!(!is_png_bytes(&[0, 1, 2, 3]));
        assert!(png_bytes_to_data_url(&[137, 80, 78, 71, 13, 10, 26, 10])
            .expect("valid png prefix")
            .starts_with("data:image/png;base64,"));

        assert!(is_fallback_tray_candidate(
            r"C:\Program Files\UniKey\UniKeyNT.exe"
        ));
        assert!(!is_fallback_tray_candidate(r"C:\Windows\explorer.exe"));
        assert!(!is_fallback_tray_candidate(
            r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        ));
        assert!(!is_fallback_tray_candidate(
            r"D:\app\liquid-desktop-studio.exe"
        ));
    }
}

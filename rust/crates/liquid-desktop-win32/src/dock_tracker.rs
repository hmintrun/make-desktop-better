//! Event-driven Win32 Dock application tracker (`SetWinEventHook` + 30ms debounce),
//! pinned Taskbar `.lnk` scanner, UWP `ApplicationFrameHost` resolver, 48x48 PNG icon
//! extractor with 512-entry LRU cache, and window focus/launch/close actions.

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use liquid_core::{
    DockAction, DockActionPayload, DockAppNotification, DockAppsSnapshot, DockPinnedItem,
    DockRunningWindow,
};
use lru::LruCache;
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, UNIX_EPOCH};

use windows::core::{w, Interface, PCWSTR};
use windows::Foundation::{AsyncStatus, Collections::IVectorView, IAsyncOperation};
use windows::Win32::Foundation::{
    CloseHandle, BOOL, FILETIME, HANDLE, HWND, LPARAM, LRESULT, RECT, TRUE, WAIT_TIMEOUT, WPARAM,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemInformation::{GetSystemDirectoryW, GetWindowsDirectoryW};
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, GetProcessTimes, OpenProcess,
    QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::Controls::{IImageList, ILD_TRANSPARENT};
use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP, VK_LWIN};
use windows::Win32::UI::Shell::{
    IShellLinkW, SHGetFileInfoW, SHGetImageList, ShellExecuteW, ShellLink, SHFILEINFOW, SHGFI_ICON,
    SHGFI_LARGEICON, SHGFI_SYSICONINDEX, SHIL_EXTRALARGE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, DestroyIcon, DispatchMessageW, EnumChildWindows, EnumWindows,
    GetClassLongPtrW, GetClassNameW, GetForegroundWindow, GetIconInfo, GetMessageW, GetWindow,
    GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, KillTimer, PeekMessageW,
    PostMessageW, PostThreadMessageW, PrivateExtractIconsW, SendMessageTimeoutW,
    SetForegroundWindow, SetTimer, ShowWindowAsync, TranslateMessage, EVENT_OBJECT_CLOAKED,
    EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE, EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_UNCLOAKED,
    EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, GCLP_HICON,
    GCLP_HICONSM, GWL_EXSTYLE, GWL_STYLE, GW_OWNER, HICON, ICONINFO, ICON_BIG, ICON_SMALL2, MSG,
    OBJID_WINDOW, PM_NOREMOVE, SMTO_ABORTIFHUNG, SW_MINIMIZE, SW_RESTORE, SW_SHOWNORMAL,
    WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_GETICON, WM_QUIT, WM_TIMER, WS_CAPTION,
    WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_THICKFRAME,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DeregisterShellHookWindow, DestroyWindow, RegisterClassW,
    RegisterShellHookWindow, RegisterWindowMessageW, HMENU, HSHELL_REDRAW, HSHELL_WINDOWACTIVATED,
    HSHELL_WINDOWDESTROYED, WNDCLASSW, WS_POPUP,
};
use windows::UI::Notifications::{
    Management::{UserNotificationListener, UserNotificationListenerAccessStatus},
    NotificationKinds, UserNotification,
};

use crate::window_pinner::{is_ignored_window_class, WindowPinner};

const DEBOUNCE_MS: u32 = 30;
const RECONCILE_MS: u32 = 5000;
const NOTIFICATION_POLL_MS: u32 = 2500;
const MAX_ICON_CACHE_ENTRIES: usize = 512;
const MAX_UWP_PID_CACHE_ENTRIES: usize = 256;
const MAX_PROCESS_CACHE_ENTRIES: usize = 128;
const PINNED_SCAN_INTERVAL: Duration = Duration::from_secs(15);

const WM_DOCK_CONFIG_CHANGED: u32 = WM_APP + 1;
const WM_DOCK_FORCE_SNAPSHOT: u32 = WM_APP + 2;
const WM_DOCK_WAKE: u32 = WM_APP + 3;
const WM_DOCK_SHELL_EVENT: u32 = WM_APP + 4;
const HSHELL_HIGHBIT: u32 = 0x8000;
const HSHELL_FLASH: u32 = HSHELL_REDRAW | HSHELL_HIGHBIT;
const HSHELL_RUDEAPPACTIVATED: u32 = HSHELL_WINDOWACTIVATED | HSHELL_HIGHBIT;
static SHELL_HOOK_MESSAGE: OnceLock<u32> = OnceLock::new();

const IGNORED_WINDOW_TITLES: &[&str] = &[
    "Program Manager",
    "Microsoft Text Input Application",
    "Windows Input Experience",
    "Windows Default Lock Screen",
];

fn is_ignored_window_title(title: &str) -> bool {
    IGNORED_WINDOW_TITLES
        .iter()
        .any(|ignored| ignored.eq_ignore_ascii_case(title))
}

/// Callback invoked whenever the dock's pinned or running apps snapshot changes.
pub type DockSnapshotCallback = Arc<dyn Fn(DockAppsSnapshot) + Send + Sync>;

/// Deterministic FNV-1a 32-bit pin ID matching `DockAppTracker.cs::MakeStableId`.
pub fn make_stable_pin_id(name: &str, target_path: &str) -> String {
    let seed = format!(
        "{}|{}",
        name.trim().to_lowercase(),
        target_path.trim().to_lowercase()
    );
    let mut hash: u32 = 2_166_136_261;
    for unit in seed.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16_777_619);
    }
    format!("pin-{hash:08x}")
}

/// Detects curated frontend `iconKey` identifiers for well-known apps when applicable.
pub fn detect_curated_icon_key(name: &str, target_path: &str, args: &str) -> Option<&'static str> {
    let n = name.trim().to_lowercase();
    let t = target_path.trim().to_lowercase();
    let a = args.trim().to_lowercase();
    let stem = Path::new(&t)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    if n.contains("antigravity ide") || stem == "antigravity ide" {
        return Some("antigravity-ide");
    }
    if n == "antigravity" || stem == "antigravity" {
        return Some("antigravity");
    }
    if stem == "code"
        || stem == "code - insiders"
        || n.contains("visual studio code")
        || n == "vs code"
    {
        return Some("code");
    }
    if stem == "chrome" || n.contains("google chrome") {
        return Some("chrome");
    }
    if stem == "msedge" || n.contains("microsoft edge") {
        return Some("msedge");
    }
    if stem == "discord" || n.contains("discord") || a.contains("discord.exe") {
        return Some("discord");
    }
    if stem == "spotify" || n.contains("spotify") {
        return Some("spotify");
    }
    if stem == "explorer" || n.contains("file explorer") {
        return Some("explorer");
    }
    if stem == "notion" || n == "notion" {
        return Some("notion");
    }
    if stem == "wt" || stem == "windowsterminal" || n.contains("windows terminal") {
        return Some("terminal");
    }
    None
}

/// Infers a readable process name for suspended/minimized UWP frames when `CoreWindow` is detached.
pub fn infer_uwp_process_name_from_title(title: &str) -> String {
    let t = title.trim();
    if t.is_empty() {
        return "ApplicationFrameWindow".to_string();
    }
    if t.eq_ignore_ascii_case("Settings") || t.eq_ignore_ascii_case("Cài đặt") {
        return "SystemSettings".to_string();
    }
    if t.eq_ignore_ascii_case("Calculator") || t.eq_ignore_ascii_case("Máy tính") {
        return "CalculatorApp".to_string();
    }
    if t.eq_ignore_ascii_case("Microsoft Store") {
        return "WinStore.App".to_string();
    }
    t.to_string()
}

/// Extracts an MSIX `PackageFamilyName!App` AUMID from a `\WindowsApps\` executable path.
pub fn try_extract_msix_aumid(windows_apps_exe_path: &str) -> Option<String> {
    if windows_apps_exe_path.is_empty() {
        return None;
    }

    let lower = windows_apps_exe_path.to_lowercase();
    let marker = r"\windowsapps\";
    let idx = lower.find(marker)?;
    let rest = &windows_apps_exe_path[(idx + marker.len())..];
    let package_full_name = match rest.find('\\') {
        Some(slash) if slash > 0 => &rest[..slash],
        _ => rest,
    };

    let first_underscore = package_full_name.find('_')?;
    let last_underscore = package_full_name.rfind('_')?;
    if first_underscore == 0
        || last_underscore <= first_underscore
        || last_underscore + 1 >= package_full_name.len()
    {
        return None;
    }

    let pkg_name = &package_full_name[..first_underscore];
    let pub_id = &package_full_name[(last_underscore + 1)..];
    Some(format!("{pkg_name}_{pub_id}!App"))
}

/// Converts 32-bit BGRA pixels into straight 32-bit RGBA pixels.
///
/// When `unpremultiply` is `true`, premultiplied color channels are safely unpremultiplied
/// by alpha with rounding and clamping to `0..=255`.
pub fn bgra_to_rgba(bgra: &[u8], unpremultiply: bool) -> Vec<u8> {
    let pixel_count = bgra.len() / 4;
    let mut rgba = Vec::with_capacity(pixel_count * 4);

    for chunk in bgra.as_chunks::<4>().0 {
        let b = chunk[0];
        let g = chunk[1];
        let r = chunk[2];
        let a = chunk[3];

        if unpremultiply && a > 0 && a < 255 {
            let af = u32::from(a);
            let half = af / 2;
            let ur = ((u32::from(r) * 255 + half) / af).min(255) as u8;
            let ug = ((u32::from(g) * 255 + half) / af).min(255) as u8;
            let ub = ((u32::from(b) * 255 + half) / af).min(255) as u8;
            rgba.extend_from_slice(&[ur, ug, ub, a]);
        } else {
            rgba.extend_from_slice(&[r, g, b, a]);
        }
    }

    rgba
}

/// Encodes straight 32-bit RGBA pixels into a PNG byte buffer.
pub fn encode_rgba_to_png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let expected_len = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)?;
    if rgba.len() != expected_len {
        return None;
    }

    let mut out = Vec::with_capacity(expected_len / 2);
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Converts 32-bit BGRA pixels into a `data:image/png;base64,...` data URL.
pub fn encode_bgra_to_png_data_url(
    width: u32,
    height: u32,
    bgra: &[u8],
    unpremultiply: bool,
) -> Option<String> {
    let rgba = bgra_to_rgba(bgra, unpremultiply);
    let png_bytes = encode_rgba_to_png(width, height, &rgba)?;
    Some(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(&png_bytes)
    ))
}

#[derive(Default)]
struct PinnedCache {
    last_scan: Option<Instant>,
    last_dir_sig: String,
    items: Arc<Vec<DockPinnedItem>>,
}

struct CachedProcess {
    handle: isize,
    creation_filetime: u64,
    exe_path: String,
    process_name: String,
}

impl CachedProcess {
    fn is_alive(&self) -> bool {
        // SAFETY: This handle is opened with SYNCHRONIZE and owned by this cache entry.
        (unsafe { WaitForSingleObject(HANDLE(self.handle as *mut c_void), 0) }) == WAIT_TIMEOUT
    }
}

impl Drop for CachedProcess {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(HANDLE(self.handle as *mut c_void)) };
    }
}

#[derive(Default)]
struct WindowAttention {
    pending: HashMap<isize, u32>,
    last_token: u32,
}

impl WindowAttention {
    fn mark(&mut self, hwnd: isize) -> bool {
        if self.pending.contains_key(&hwnd) {
            return false;
        }
        self.last_token = self.last_token.wrapping_add(1);
        self.pending.insert(hwnd, self.last_token);
        true
    }

    fn acknowledge(&mut self, tokens: &[u32]) {
        self.pending.retain(|_, token| !tokens.contains(token));
    }

    fn apply_to(&mut self, windows: &mut [DockRunningWindow]) {
        self.pending.retain(|hwnd, token| {
            let hwnd = hwnd.to_string();
            if let Some(window) = windows.iter_mut().find(|w| w.hwnd == hwnd && !w.is_active) {
                window.attention_token = Some(*token);
                true
            } else {
                false
            }
        });
    }
}

struct TrackerShared {
    pinner: Option<Arc<WindowPinner>>,
    self_pid: u32,
    callback: DockSnapshotCallback,
    tracking_enabled: AtomicBool,
    disposed: AtomicBool,
    pump_thread_id: AtomicU32,
    pump_thread: Mutex<Option<JoinHandle<()>>>,
    icon_cache: Mutex<LruCache<String, Option<String>>>,
    uwp_pid_cache: Mutex<HashMap<isize, (u32, u64)>>,
    process_cache: Mutex<LruCache<u32, CachedProcess>>,
    pinned_cache: Mutex<PinnedCache>,
    attention: Mutex<WindowAttention>,
    notifications: Mutex<Vec<DockAppNotification>>,
    last_emitted_sig: Mutex<String>,
}

type NotificationQuery = IAsyncOperation<IVectorView<UserNotification>>;

fn poll_notifications(query: &mut Option<NotificationQuery>) -> Option<Vec<DockAppNotification>> {
    let listener = UserNotificationListener::Current().ok()?;
    if listener.GetAccessStatus().ok()? != UserNotificationListenerAccessStatus::Allowed {
        if let Some(operation) = query.take() {
            let _ = operation.Cancel();
        }
        return Some(Vec::new());
    }

    if query
        .as_ref()
        .is_some_and(|operation| matches!(operation.Status(), Ok(AsyncStatus::Started)))
    {
        return None;
    }
    let finished = query
        .take()
        .and_then(|operation| operation.GetResults().ok());
    *query = listener
        .GetNotificationsAsync(NotificationKinds::Toast)
        .ok();
    let mut notifications: Vec<_> = finished?
        .into_iter()
        .filter_map(|notification| {
            let app = notification.AppInfo().ok()?;
            Some(DockAppNotification {
                id: notification.Id().ok()?,
                app_id: app.AppUserModelId().ok()?.to_string_lossy(),
                app_name: app
                    .DisplayInfo()
                    .and_then(|info| info.DisplayName())
                    .map(|name| name.to_string_lossy())
                    .unwrap_or_default(),
            })
        })
        .collect();
    notifications.sort_unstable();
    Some(notifications)
}

struct HookPumpState {
    shared: Arc<TrackerShared>,
    hooks: Vec<HWINEVENTHOOK>,
    debounce_timer_id: usize,
    reconcile_timer_id: usize,
    notification_timer_id: usize,
    notification_query: Option<NotificationQuery>,
    shell_hook_window: HWND,
}

impl HookPumpState {
    fn new(shared: Arc<TrackerShared>) -> Self {
        Self {
            shared,
            hooks: Vec::new(),
            debounce_timer_id: 0,
            reconcile_timer_id: 0,
            notification_timer_id: 0,
            notification_query: None,
            shell_hook_window: HWND::default(),
        }
    }

    fn arm_debounce(&mut self) {
        if self.debounce_timer_id != 0 {
            return;
        }
        // SAFETY: `SetTimer` with null HWND installs a thread timer on the current message pump.
        let id = unsafe { SetTimer(HWND::default(), 0, DEBOUNCE_MS, None) };
        if id != 0 {
            self.debounce_timer_id = id;
        }
    }

    fn cancel_debounce(&mut self) {
        if self.debounce_timer_id != 0 {
            // SAFETY: Kills the timer created on this thread by `arm_debounce`.
            unsafe {
                let _ = KillTimer(HWND::default(), self.debounce_timer_id);
            }
            self.debounce_timer_id = 0;
        }
    }

    fn sync_hooks_and_timers(&mut self, enabled: bool) {
        if enabled {
            if self.shell_hook_window.0.is_null() {
                self.shell_hook_window = create_shell_hook_window().unwrap_or_default();
            }
            if self.hooks.is_empty() {
                let ranges = [
                    (EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE),
                    (EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE),
                    (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
                    (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
                    (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
                ];
                for (min_ev, max_ev) in ranges {
                    // SAFETY: Out-of-context WinEvent hooks deliver callbacks on this same
                    // message-pump thread; all hooks are unhooked in `teardown`.
                    let h = unsafe {
                        SetWinEventHook(
                            min_ev,
                            max_ev,
                            None,
                            Some(dock_win_event_callback),
                            0,
                            0,
                            WINEVENT_OUTOFCONTEXT,
                        )
                    };
                    if !h.is_invalid() {
                        self.hooks.push(h);
                    }
                }
            }

            if self.reconcile_timer_id == 0 {
                // SAFETY: Installs a 5-second periodic reconciliation timer on this pump thread.
                let id = unsafe { SetTimer(HWND::default(), 0, RECONCILE_MS, None) };
                if id != 0 {
                    self.reconcile_timer_id = id;
                }
            }
            if self.notification_timer_id == 0 {
                // SAFETY: Asynchronous WinRT toast query polled gently on this message pump.
                self.notification_timer_id =
                    unsafe { SetTimer(HWND::default(), 0, NOTIFICATION_POLL_MS, None) };
                self.refresh_notifications();
            }
        } else {
            self.teardown();
        }
    }

    fn refresh_notifications(&mut self) -> bool {
        let Some(next) = poll_notifications(&mut self.notification_query) else {
            return false;
        };
        let mut previous = self
            .shared
            .notifications
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *previous == next {
            return false;
        }
        *previous = next;
        true
    }

    fn teardown(&mut self) {
        if !self.shell_hook_window.0.is_null() {
            // SAFETY: The shell hook window belongs to this message-pump thread.
            unsafe {
                let _ = DeregisterShellHookWindow(self.shell_hook_window);
                let _ = DestroyWindow(self.shell_hook_window);
            }
            self.shell_hook_window = HWND::default();
        }
        self.shared
            .attention
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending
            .clear();
        self.cancel_debounce();
        if self.notification_timer_id != 0 {
            // SAFETY: Kills the notification poll timer created on this thread.
            unsafe {
                let _ = KillTimer(HWND::default(), self.notification_timer_id);
            }
            self.notification_timer_id = 0;
        }
        if let Some(operation) = self.notification_query.take() {
            let _ = operation.Cancel();
        }
        self.shared
            .notifications
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        if self.reconcile_timer_id != 0 {
            // SAFETY: Kills the reconciliation timer created on this thread.
            unsafe {
                let _ = KillTimer(HWND::default(), self.reconcile_timer_id);
            }
            self.reconcile_timer_id = 0;
        }
        for hook in self.hooks.drain(..) {
            if !hook.is_invalid() {
                // SAFETY: Unhooks a valid WinEvent hook created on this thread.
                unsafe {
                    let _ = UnhookWinEvent(hook);
                }
            }
        }
    }
}

thread_local! {
    static ACTIVE_DOCK_PUMP: RefCell<Option<HookPumpState>> = const { RefCell::new(None) };
}

/// Event-driven Win32 Dock application tracker and launcher.
pub struct DockAppTracker {
    shared: Arc<TrackerShared>,
}

impl DockAppTracker {
    /// Creates a new `DockAppTracker` with an optional shared [`WindowPinner`] and snapshot callback.
    pub fn new<F>(pinner: Option<Arc<WindowPinner>>, on_snapshot: F) -> Self
    where
        F: Fn(DockAppsSnapshot) + Send + Sync + 'static,
    {
        let cap = NonZeroUsize::new(MAX_ICON_CACHE_ENTRIES).unwrap_or(NonZeroUsize::MIN);
        Self {
            shared: Arc::new(TrackerShared {
                pinner,
                self_pid: std::process::id(),
                callback: Arc::new(on_snapshot),
                tracking_enabled: AtomicBool::new(false),
                disposed: AtomicBool::new(false),
                pump_thread_id: AtomicU32::new(0),
                pump_thread: Mutex::new(None),
                icon_cache: Mutex::new(LruCache::new(cap)),
                uwp_pid_cache: Mutex::new(HashMap::new()),
                process_cache: Mutex::new(LruCache::new(
                    NonZeroUsize::new(MAX_PROCESS_CACHE_ENTRIES).unwrap(),
                )),
                pinned_cache: Mutex::new(PinnedCache::default()),
                attention: Mutex::new(WindowAttention::default()),
                notifications: Mutex::new(Vec::new()),
                last_emitted_sig: Mutex::new(String::new()),
            }),
        }
    }

    /// Creates a `DockAppTracker` with a no-op snapshot callback.
    pub fn new_noop(pinner: Option<Arc<WindowPinner>>) -> Self {
        Self::new(pinner, |_| {})
    }

    /// Enables or disables real-time WinEvent tracking.
    ///
    /// When disabled, all WinEvent hooks and timers are torn down so the background thread
    /// remains parked inside `GetMessageW` at 0% CPU.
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
            // SAFETY: Posting WM_APP-range notification to our own message-pump thread.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_DOCK_CONFIG_CHANGED, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// Requests an asynchronous snapshot emission via the callback.
    pub fn request_snapshot(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        self.ensure_pump_thread();
        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_APP-range snapshot trigger to our own message-pump thread.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_DOCK_FORCE_SNAPSHOT, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// Synchronously collects a complete [`DockAppsSnapshot`] (pinned `.lnk` + running windows).
    pub fn get_snapshot(&self) -> DockAppsSnapshot {
        let (pinned, running, notifications) = collect_snapshot_inputs(&self.shared);
        build_snapshot(&self.shared, &pinned, running, notifications)
    }

    /// Dispatches a high-level [`DockAction`] payload.
    pub fn execute_action(&self, action: DockAction, payload: &DockActionPayload) {
        if matches!(action, DockAction::Activate | DockAction::Focus)
            && !payload.acknowledge_attention.is_empty()
        {
            self.shared
                .attention
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .acknowledge(&payload.acknowledge_attention);
            self.wake_if_tracking();
        }
        let hwnd = payload
            .hwnd
            .as_deref()
            .and_then(|s| s.trim().parse::<isize>().ok())
            .unwrap_or(0);
        match action {
            DockAction::Activate => {
                self.activate_window_or_launch(
                    hwnd,
                    payload.exe_path.as_deref(),
                    payload.args.as_deref(),
                );
            }
            DockAction::Focus => self.focus_window(hwnd),
            DockAction::Launch => {
                if let Some(exe) = payload.exe_path.as_deref() {
                    self.launch_new(exe, payload.args.as_deref());
                }
            }
            DockAction::Close => self.close_window(hwnd),
            DockAction::OpenStart => self.open_start_menu(),
        }
    }

    /// Restores (if minimized) and brings `hwnd` to the foreground using `AttachThreadInput`.
    pub fn focus_window(&self, hwnd_raw: isize) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };
        // SAFETY: `GetForegroundWindow` is side-effect-free; `hwnd` is validated.
        let fg = unsafe { GetForegroundWindow() };
        restore_and_foreground_window(hwnd, fg);
        self.wake_if_tracking();
    }

    /// Toggles minimize if `hwnd` is currently active, restores/focuses it if live, or launches `exe_path`.
    pub fn activate_window_or_launch(
        &self,
        hwnd_raw: isize,
        exe_path: Option<&str>,
        args: Option<&str>,
    ) {
        if let Some(hwnd) = valid_hwnd(hwnd_raw) {
            // SAFETY: `hwnd` was validated with `IsWindow`.
            let (is_active_unminimized, fg) = unsafe {
                let fg = GetForegroundWindow();
                (hwnd == fg && !IsIconic(hwnd).as_bool(), fg)
            };

            if is_active_unminimized {
                // SAFETY: `hwnd` is validated; `ShowWindowAsync` safely minimizes without blocking.
                unsafe {
                    let _ = ShowWindowAsync(hwnd, SW_MINIMIZE);
                }
                self.wake_if_tracking();
                return;
            }

            restore_and_foreground_window(hwnd, fg);
            self.wake_if_tracking();
            return;
        }

        if let Some(exe) = exe_path {
            self.launch_internal(exe, args.unwrap_or(""), false);
        }
    }

    /// Launches a new window/instance of `exe_path` with smart `--new-window` / `-n` arguments.
    pub fn launch_new(&self, exe_path: &str, args: Option<&str>) {
        self.launch_internal(exe_path, args.unwrap_or(""), true);
    }

    /// Sends `WM_CLOSE` to `hwnd`.
    pub fn close_window(&self, hwnd_raw: isize) {
        let Some(hwnd) = valid_hwnd(hwnd_raw) else {
            return;
        };
        // SAFETY: `hwnd` is validated with `IsWindow`; `PostMessageW(WM_CLOSE)` is asynchronous.
        unsafe {
            let _ = PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        self.wake_if_tracking();
    }

    /// Opens the Windows Start Menu by synthesizing a `VK_LWIN` press/release.
    pub fn open_start_menu(&self) {
        // SAFETY: Synthesizing a balanced keydown/keyup of VK_LWIN is standard Win32 input.
        unsafe {
            keybd_event(VK_LWIN.0 as u8, 0, Default::default(), 0);
            keybd_event(VK_LWIN.0 as u8, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    /// Cleanly terminates the background WinEvent message-pump thread.
    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.shared.tracking_enabled.store(false, Ordering::Release);

        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_QUIT wakes `GetMessageW` to return 0 and exit cleanly.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }

        let handle = {
            let mut guard = match self.shared.pump_thread.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            guard.take()
        };

        if let Some(join_handle) = handle {
            if join_handle.thread().id() != thread::current().id() {
                let _ = join_handle.join();
            }
        }
    }

    fn ensure_pump_thread(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        let mut guard = match self.shared.pump_thread.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if guard.is_some() || self.shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let shared = Arc::clone(&self.shared);
        let (tx, rx) = mpsc::sync_channel::<u32>(1);
        if let Ok(handle) = thread::Builder::new()
            .name("liquid-dock-tracker".to_string())
            .spawn(move || dock_pump_thread(shared, tx))
        {
            *guard = Some(handle);
            drop(guard);
            if let Ok(tid) = rx.recv() {
                self.shared.pump_thread_id.store(tid, Ordering::Release);
            }
        }
    }

    fn wake_if_tracking(&self) {
        if !self.shared.tracking_enabled.load(Ordering::Acquire) {
            return;
        }
        let tid = self.shared.pump_thread_id.load(Ordering::Acquire);
        if tid != 0 {
            // SAFETY: Posting WM_APP-range wake signal to our own message-pump thread.
            unsafe {
                let _ = PostThreadMessageW(tid, WM_DOCK_WAKE, WPARAM(0), LPARAM(0));
            }
        }
    }

    fn launch_internal(&self, exe_path: &str, args: &str, force_new_window: bool) {
        let trimmed = exe_path.trim();
        if trimmed.is_empty() {
            return;
        }

        let expanded = if trimmed.contains('%') {
            expand_env_vars(trimmed)
        } else {
            trimmed.to_string()
        };
        let mut effective_args = args.trim().to_string();

        let path_obj = Path::new(&expanded);
        let file_name = path_obj.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let file_stem = path_obj.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let is_lnk = expanded.to_lowercase().ends_with(".lnk");

        let is_windows_terminal = expanded.eq_ignore_ascii_case("wt")
            || expanded.eq_ignore_ascii_case("wt.exe")
            || expanded.eq_ignore_ascii_case("windowsterminal")
            || expanded.eq_ignore_ascii_case("windowsterminal.exe")
            || file_name.eq_ignore_ascii_case("WindowsTerminal.exe")
            || file_name.eq_ignore_ascii_case("wt.exe")
            || (is_lnk
                && (file_stem.eq_ignore_ascii_case("Windows Terminal")
                    || file_stem.eq_ignore_ascii_case("Terminal")));

        if is_windows_terminal {
            let user_profile = std::env::var("USERPROFILE")
                .ok()
                .filter(|p| Path::new(p).is_dir());
            if !shell_execute_open(
                "wt.exe",
                (!effective_args.is_empty()).then_some(effective_args.as_str()),
                user_profile.as_deref(),
            ) {
                let _ = shell_execute_open(
                    "explorer.exe",
                    Some(r"shell:AppsFolder\Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"),
                    None,
                );
            }
            self.wake_if_tracking();
            return;
        }

        let is_system_settings = expanded.to_lowercase().starts_with("ms-settings:")
            || expanded.eq_ignore_ascii_case("systemsettings")
            || expanded.eq_ignore_ascii_case("systemsettings.exe")
            || file_name.eq_ignore_ascii_case("SystemSettings.exe")
            || (is_lnk
                && (file_stem.eq_ignore_ascii_case("Settings")
                    || file_stem.eq_ignore_ascii_case("Cài đặt")));

        if is_system_settings {
            let uri = if expanded.to_lowercase().starts_with("ms-settings:") {
                expanded.as_str()
            } else {
                "ms-settings:"
            };
            let _ = shell_execute_open(uri, None, None);
            self.wake_if_tracking();
            return;
        }

        let is_explorer = expanded.eq_ignore_ascii_case("explorer")
            || expanded.eq_ignore_ascii_case("explorer.exe")
            || file_name.eq_ignore_ascii_case("explorer.exe");

        if is_explorer {
            let exp_args = if effective_args.is_empty() {
                "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"
            } else {
                effective_args.as_str()
            };
            let _ = shell_execute_open("explorer.exe", Some(exp_args), None);
            self.wake_if_tracking();
            return;
        }

        if force_new_window && effective_args.is_empty() {
            if file_stem.eq_ignore_ascii_case("chrome")
                || file_stem.eq_ignore_ascii_case("msedge")
                || file_stem.eq_ignore_ascii_case("brave")
            {
                effective_args = "--new-window".to_string();
            } else if file_stem.eq_ignore_ascii_case("code")
                || file_stem.eq_ignore_ascii_case("code - insiders")
                || file_stem.eq_ignore_ascii_case("codium")
            {
                effective_args = "-n".to_string();
            }
        }

        let is_windows_apps_path = expanded.to_lowercase().contains(r"\windowsapps\");
        let mut launch_file_name = expanded.clone();
        if !launch_file_name.contains('\\')
            && !launch_file_name.contains('/')
            && !launch_file_name.contains(':')
            && Path::new(&launch_file_name).extension().is_none()
        {
            launch_file_name.push_str(".exe");
        }

        let working_dir = if !is_windows_apps_path {
            Path::new(&expanded)
                .parent()
                .filter(|p| p.is_dir())
                .and_then(|p| p.to_str())
                .map(str::to_string)
        } else {
            None
        };

        let launched = shell_execute_open(
            &launch_file_name,
            (!effective_args.is_empty()).then_some(effective_args.as_str()),
            working_dir.as_deref(),
        );

        if !launched && is_windows_apps_path {
            if let Some(aumid) = try_extract_msix_aumid(&expanded) {
                let app_arg = format!(r"shell:AppsFolder\{aumid}");
                let _ = shell_execute_open("explorer.exe", Some(&app_arg), None);
            }
        }

        self.wake_if_tracking();
    }
}

impl Drop for DockAppTracker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub(crate) struct ComStaGuard {
    uninit: bool,
}

impl ComStaGuard {
    pub(crate) fn enter() -> Self {
        // SAFETY: Initializing STA COM for the current thread; if already initialized in
        // another mode (RPC_E_CHANGED_MODE), `hr.is_ok()` is false and we must not uninitialize.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self { uninit: hr.is_ok() }
    }
}

impl Drop for ComStaGuard {
    fn drop(&mut self) {
        if self.uninit {
            // SAFETY: Paired 1:1 with a successful `CoInitializeEx` on the same thread.
            unsafe {
                CoUninitialize();
            }
        }
    }
}

fn dock_pump_thread(shared: Arc<TrackerShared>, ready_tx: mpsc::SyncSender<u32>) {
    let _com = ComStaGuard::enter();

    // SAFETY: Force-creating the thread message queue before sending `tid` prevents
    // `PostThreadMessageW` races.
    let tid = unsafe {
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_NOREMOVE);
        GetCurrentThreadId()
    };

    ACTIVE_DOCK_PUMP.with(|slot| {
        *slot.borrow_mut() = Some(HookPumpState::new(Arc::clone(&shared)));
    });

    if shared.tracking_enabled.load(Ordering::Acquire) {
        ACTIVE_DOCK_PUMP.with(|slot| {
            if let Some(state) = slot.borrow_mut().as_mut() {
                state.sync_hooks_and_timers(true);
            }
        });
        emit_snapshot_if_needed(&shared, true);
    }

    let _ = ready_tx.send(tid);

    // SAFETY: Standard Win32 STA message pump blocking at 0% CPU in `GetMessageW` when idle.
    unsafe {
        let mut msg = MSG::default();
        while !shared.disposed.load(Ordering::Acquire)
            && GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0
        {
            match msg.message {
                WM_DOCK_CONFIG_CHANGED => {
                    let enabled = shared.tracking_enabled.load(Ordering::Acquire);
                    ACTIVE_DOCK_PUMP.with(|slot| {
                        if let Some(state) = slot.borrow_mut().as_mut() {
                            state.sync_hooks_and_timers(enabled);
                        }
                    });
                    if enabled {
                        emit_snapshot_if_needed(&shared, true);
                    }
                }
                WM_DOCK_FORCE_SNAPSHOT => {
                    emit_snapshot_if_needed(&shared, true);
                }
                WM_DOCK_WAKE => {
                    if shared.tracking_enabled.load(Ordering::Acquire) {
                        ACTIVE_DOCK_PUMP.with(|slot| {
                            if let Some(state) = slot.borrow_mut().as_mut() {
                                state.arm_debounce();
                            }
                        });
                    }
                }
                WM_DOCK_SHELL_EVENT => {
                    let hwnd = HWND(msg.lParam.0 as *mut c_void);
                    if shared.tracking_enabled.load(Ordering::Acquire)
                        && update_window_attention(&shared, msg.wParam.0 as u32, hwnd)
                    {
                        ACTIVE_DOCK_PUMP.with(|slot| {
                            if let Some(state) = slot.borrow_mut().as_mut() {
                                state.arm_debounce();
                            }
                        });
                    }
                }
                WM_TIMER => {
                    let timer_id = msg.wParam.0;
                    let mut should_scan = false;
                    ACTIVE_DOCK_PUMP.with(|slot| {
                        if let Some(state) = slot.borrow_mut().as_mut() {
                            if timer_id == state.debounce_timer_id {
                                state.cancel_debounce();
                                should_scan = true;
                            } else if timer_id == state.reconcile_timer_id {
                                should_scan = true;
                            } else if timer_id == state.notification_timer_id {
                                should_scan = state.refresh_notifications();
                            }
                        }
                    });
                    if should_scan && shared.tracking_enabled.load(Ordering::Acquire) {
                        emit_snapshot_if_needed(&shared, false);
                    }
                }
                _ => {}
            }

            let _ = TranslateMessage(&msg);
            let _ = DispatchMessageW(&msg);
        }
    }

    ACTIVE_DOCK_PUMP.with(|slot| {
        if let Some(mut state) = slot.borrow_mut().take() {
            state.teardown();
        }
    });
}

fn create_shell_hook_window() -> Option<HWND> {
    // SAFETY: Register an invisible top-level window on the tracker's existing pump.
    unsafe {
        if *SHELL_HOOK_MESSAGE.get_or_init(|| RegisterWindowMessageW(w!("SHELLHOOK"))) == 0 {
            return None;
        }
        let instance = GetModuleHandleW(PCWSTR::null()).ok()?;
        let class_name = w!("LiquidStudioDockAttention");
        let class = WNDCLASSW {
            lpfnWndProc: Some(dock_shell_window_proc),
            hInstance: instance.into(),
            lpszClassName: class_name,
            ..WNDCLASSW::default()
        };
        let _ = RegisterClassW(&class);
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name,
            w!(""),
            WS_POPUP,
            0,
            0,
            0,
            0,
            HWND::default(),
            HMENU::default(),
            instance,
            None,
        )
        .ok()?;
        if RegisterShellHookWindow(hwnd).as_bool() {
            Some(hwnd)
        } else {
            let _ = DestroyWindow(hwnd);
            None
        }
    }
}

unsafe extern "system" fn dock_shell_window_proc(
    hwnd: HWND,
    message: u32,
    code: WPARAM,
    target: LPARAM,
) -> LRESULT {
    if SHELL_HOOK_MESSAGE.get() == Some(&message) {
        if matches!(
            code.0 as u32,
            HSHELL_FLASH
                | HSHELL_WINDOWACTIVATED
                | HSHELL_RUDEAPPACTIVATED
                | HSHELL_WINDOWDESTROYED
        ) {
            // Queue the work to avoid re-entering tracker state from a window procedure.
            let _ = PostThreadMessageW(GetCurrentThreadId(), WM_DOCK_SHELL_EVENT, code, target);
        }
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, message, code, target)
}

fn update_window_attention(shared: &TrackerShared, code: u32, hwnd: HWND) -> bool {
    let mut attention = shared.attention.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: These queries accept any HWND sent by the shell, including a stale handle.
    if code == HSHELL_FLASH {
        if unsafe { hwnd != GetForegroundWindow() && IsWindowVisible(hwnd).as_bool() } {
            return attention.mark(hwnd.0 as isize);
        }
        return false;
    }
    attention.pending.remove(&(hwnd.0 as isize)).is_some()
}

unsafe extern "system" fn dock_win_event_callback(
    _hook: HWINEVENTHOOK,
    event_type: u32,
    _hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    // Filter OBJECT events strictly to top-level window objects (idObject == OBJID_WINDOW, idChild == 0)
    if event_type >= EVENT_OBJECT_CREATE && (id_object != OBJID_WINDOW.0 || id_child != 0) {
        return;
    }

    ACTIVE_DOCK_PUMP.with(|slot| {
        let Ok(mut pump) = slot.try_borrow_mut() else {
            let _ = unsafe {
                PostThreadMessageW(GetCurrentThreadId(), WM_DOCK_WAKE, WPARAM(0), LPARAM(0))
            };
            return;
        };
        if let Some(state) = pump.as_mut() {
            if !state.shared.disposed.load(Ordering::Acquire)
                && state.shared.tracking_enabled.load(Ordering::Acquire)
            {
                state.arm_debounce();
            }
        }
    });
}

fn emit_snapshot_if_needed(shared: &Arc<TrackerShared>, force_emit: bool) {
    if shared.disposed.load(Ordering::Acquire) {
        return;
    }
    let (pinned, running, notifications) = collect_snapshot_inputs(shared);
    let sig = snapshot_signature(&pinned, &running, &notifications);
    let should_emit = {
        let mut last = match shared.last_emitted_sig.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if force_emit || *last != sig {
            *last = sig;
            true
        } else {
            false
        }
    };
    if should_emit {
        (shared.callback)(build_snapshot(shared, &pinned, running, notifications));
    }
}

fn collect_snapshot_inputs(
    shared: &Arc<TrackerShared>,
) -> (
    Arc<Vec<DockPinnedItem>>,
    Vec<DockRunningWindow>,
    Vec<DockAppNotification>,
) {
    let pinned = scan_pinned_shortcuts(shared);
    let mut running = scan_running_windows(shared);
    shared
        .attention
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .apply_to(&mut running);
    let notifications = shared
        .notifications
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    (pinned, running, notifications)
}

fn build_snapshot(
    shared: &Arc<TrackerShared>,
    pinned: &[DockPinnedItem],
    mut running: Vec<DockRunningWindow>,
    notifications: Vec<DockAppNotification>,
) -> DockAppsSnapshot {
    for window in &mut running {
        let raw = window.hwnd.parse::<isize>().unwrap_or(0);
        let hwnd = HWND(raw as *mut c_void);
        let exe = &window.exe_path;
        let icon_key = if exe.is_empty() {
            format!("hwnd:{raw}")
        } else {
            exe.to_lowercase()
        };
        window.icon_data_url = get_or_extract_icon(shared, &icon_key, exe, 0, "", exe, hwnd);
    }
    DockAppsSnapshot {
        pinned: pinned.to_vec(),
        running,
        notifications,
    }
}

fn snapshot_signature(
    pinned: &[DockPinnedItem],
    running: &[DockRunningWindow],
    notifications: &[DockAppNotification],
) -> String {
    let mut sig = String::with_capacity(1024);
    sig.push_str("P:");
    for item in pinned {
        sig.push_str(&item.id);
        sig.push('|');
        sig.push_str(&item.name);
        sig.push('|');
        sig.push_str(&item.target_path);
        sig.push('|');
        if let Some(ref a) = item.args {
            sig.push_str(a);
        }
        sig.push(';');
    }
    sig.push_str("R:");
    for win in running {
        sig.push_str(&win.hwnd);
        sig.push('|');
        sig.push_str(&win.pid.to_string());
        sig.push('|');
        sig.push_str(&win.process_name);
        sig.push('|');
        sig.push_str(&win.title);
        sig.push('|');
        sig.push(if win.is_active { '1' } else { '0' });
        sig.push('|');
        sig.push(if win.is_minimized { '1' } else { '0' });
        if let Some(token) = win.attention_token {
            sig.push('|');
            sig.push_str(&token.to_string());
        }
        sig.push(';');
    }
    sig.push_str("N:");
    for notification in notifications {
        sig.push_str(&notification.id.to_string());
        sig.push('|');
        sig.push_str(&notification.app_id);
        sig.push('|');
        sig.push_str(&notification.app_name);
        sig.push(';');
    }

    sig
}

fn scan_pinned_shortcuts(shared: &Arc<TrackerShared>) -> Arc<Vec<DockPinnedItem>> {
    {
        let mut cache = shared
            .pinned_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if cache
            .last_scan
            .is_some_and(|last| last.elapsed() < PINNED_SCAN_INTERVAL)
        {
            return Arc::clone(&cache.items);
        }
        cache.last_scan = Some(Instant::now());
    }
    let files = list_pinned_shortcuts();
    let mut dir_sig = String::with_capacity(512);
    for path in &files {
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            let mtime = fs::metadata(path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0u128, |d| d.as_nanos());
            dir_sig.push_str(name);
            dir_sig.push('|');
            dir_sig.push_str(&mtime.to_string());
            dir_sig.push(';');
        }
    }

    {
        let cache = match shared.pinned_cache.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if cache.last_dir_sig == dir_sig {
            return Arc::clone(&cache.items);
        }
    }

    let _com = ComStaGuard::enter();
    let mut items = Vec::with_capacity(files.len());
    for lnk_path in &files {
        if let Some(parsed) = parse_shortcut_file(shared, lnk_path) {
            items.push(parsed);
        }
    }

    let items = Arc::new(items);
    let mut cache = shared
        .pinned_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    cache.last_dir_sig = dir_sig;
    cache.items = Arc::clone(&items);
    items
}

fn list_pinned_shortcuts() -> Vec<PathBuf> {
    let Ok(app_data) = std::env::var("APPDATA") else {
        return Vec::new();
    };
    if app_data.trim().is_empty() {
        return Vec::new();
    }

    let pinned_dir = PathBuf::from(app_data)
        .join("Microsoft")
        .join("Internet Explorer")
        .join("Quick Launch")
        .join("User Pinned")
        .join("TaskBar");

    if !pinned_dir.is_dir() {
        return Vec::new();
    }

    let Ok(entries) = fs::read_dir(&pinned_dir) else {
        return Vec::new();
    };

    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
        })
        .collect();

    files.sort_by_key(|p| p.to_string_lossy().to_lowercase());

    files
}

fn parse_shortcut_file(shared: &Arc<TrackerShared>, lnk_path: &Path) -> Option<DockPinnedItem> {
    let display_name = lnk_path.file_stem()?.to_str()?.trim().to_string();
    if display_name.is_empty() {
        return None;
    }
    let lnk_str = lnk_path.to_str()?;
    let lnk_wide = to_wide_null(lnk_str);

    // SAFETY: COM is initialized via `ComStaGuard`; `IShellLinkW` and `IPersistFile` are
    // standard Shell COM interfaces with proper RAII release via `windows::core::Interface`.
    let (raw_target, raw_args, raw_icon_path, icon_index) = unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        persist.Load(PCWSTR(lnk_wide.as_ptr()), STGM_READ).ok()?;

        let mut path_buf = [0u16; 1024];
        let _ = link.GetPath(&mut path_buf, std::ptr::null_mut(), 0);
        let raw_target = from_wide_null(&path_buf).trim().to_string();

        let mut args_buf = [0u16; 1024];
        let _ = link.GetArguments(&mut args_buf);
        let raw_args = from_wide_null(&args_buf).trim().to_string();

        let mut icon_buf = [0u16; 1024];
        let mut icon_idx: i32 = 0;
        let _ = link.GetIconLocation(&mut icon_buf, &mut icon_idx);
        let raw_icon_path = from_wide_null(&icon_buf).trim().to_string();

        (raw_target, raw_args, raw_icon_path, icon_idx)
    };

    let mut target_path = if raw_target.is_empty() {
        String::new()
    } else {
        expand_env_vars(&raw_target)
    };

    let icon_path = if raw_icon_path.is_empty() {
        String::new()
    } else {
        expand_env_vars(&raw_icon_path)
    };

    if target_path.is_empty() {
        if display_name.to_lowercase().contains("file explorer") {
            let win_dir = get_windows_directory().unwrap_or_else(|| r"C:\Windows".to_string());
            target_path = PathBuf::from(win_dir)
                .join("explorer.exe")
                .to_string_lossy()
                .to_string();
        } else {
            target_path = lnk_str.to_string();
        }
    } else {
        let bytes = target_path.as_bytes();
        let looks_like_drive = bytes.len() >= 3 && bytes[1] == b':';
        if looks_like_drive && !Path::new(&target_path).exists() {
            return None;
        }
    }

    let (fallback_icon_key, icon_data_url) =
        resolve_pinned_icon(shared, lnk_str, &target_path, &icon_path, icon_index);

    let icon_key = detect_curated_icon_key(&display_name, &target_path, &raw_args)
        .map(str::to_string)
        .or(Some(fallback_icon_key));

    let id = make_stable_pin_id(&display_name, &target_path);

    Some(DockPinnedItem {
        id,
        name: display_name,
        target_path,
        args: (!raw_args.is_empty()).then_some(raw_args),
        icon_key,
        icon_data_url,
    })
}

fn resolve_pinned_icon(
    shared: &Arc<TrackerShared>,
    lnk_path: &str,
    target_path: &str,
    icon_path: &str,
    icon_index: i32,
) -> (String, Option<String>) {
    if !icon_path.is_empty() && Path::new(icon_path).is_file() {
        let key = format!("{icon_path}#{icon_index}").to_lowercase();
        let data = get_or_extract_icon(
            shared,
            &key,
            icon_path,
            icon_index,
            lnk_path,
            target_path,
            HWND::default(),
        );
        return (key, data);
    }

    if !target_path.is_empty() && Path::new(target_path).is_file() {
        if let Some(ext) = Path::new(target_path).extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("ico") {
                let key = target_path.to_lowercase();
                let data = get_or_extract_icon(
                    shared,
                    &key,
                    target_path,
                    0,
                    lnk_path,
                    target_path,
                    HWND::default(),
                );
                return (key, data);
            }
        }
    }

    let key = lnk_path.to_lowercase();
    let data = get_or_extract_icon(shared, &key, "", 0, lnk_path, target_path, HWND::default());
    (key, data)
}

pub(crate) fn build_process_exe_map() -> HashMap<u32, String> {
    let mut map = HashMap::with_capacity(128);
    // SAFETY: `CreateToolhelp32Snapshot` returns a kernel snapshot handle closed before return.
    let snap = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(h) if !h.is_invalid() => h,
        _ => return map,
    };

    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..PROCESSENTRY32W::default()
    };

    // SAFETY: `snap` is a valid Toolhelp snapshot and `entry.dwSize` is initialized.
    unsafe {
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                if entry.th32ProcessID != 0 {
                    let exe = from_wide_null(&entry.szExeFile);
                    if !exe.is_empty() {
                        map.insert(entry.th32ProcessID, exe);
                    }
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }

    map
}

fn has_visible_owner(mut owner: HWND) -> bool {
    for _ in 0..8 {
        if owner.0.is_null() {
            break;
        }
        // SAFETY: Read-only Win32 visibility and DWM cloaked queries on owner chain.
        unsafe {
            if IsWindowVisible(owner).as_bool() {
                let mut cloaked: u32 = 0;
                let is_cloaked = DwmGetWindowAttribute(
                    owner,
                    DWMWA_CLOAKED,
                    (&mut cloaked as *mut u32).cast::<c_void>(),
                    size_of::<u32>() as u32,
                )
                .is_ok()
                    && cloaked != 0;
                if !is_cloaked {
                    return true;
                }
            }
            owner = GetWindow(owner, GW_OWNER).unwrap_or_else(|_| HWND::default());
        }
    }
    false
}

struct RunningScanState<'a> {
    shared: &'a Arc<TrackerShared>,
    process_exe_map: Option<HashMap<u32, String>>,
    fg_hwnd: HWND,
    own_pid: u32,
    windows: Vec<DockRunningWindow>,
}

fn scan_running_windows(shared: &Arc<TrackerShared>) -> Vec<DockRunningWindow> {
    // SAFETY: `GetForegroundWindow` is a side-effect-free Win32 query.
    let fg_hwnd = unsafe { GetForegroundWindow() };
    let own_pid = shared.pinner.as_ref().map_or(0, |p| p.own_pid());

    let mut state = RunningScanState {
        shared,
        process_exe_map: None,
        fg_hwnd,
        own_pid,
        windows: Vec::with_capacity(24),
    };

    let ptr = (&mut state as *mut RunningScanState<'_>) as isize;
    // SAFETY: `EnumWindows` executes `enum_running_proc` synchronously on the current thread.
    unsafe {
        let _ = EnumWindows(Some(enum_running_proc), LPARAM(ptr));
    }

    state.windows
}

unsafe extern "system" fn enum_running_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 || hwnd.0.is_null() {
        return TRUE;
    }

    // SAFETY: `lparam` points to `RunningScanState` on `scan_running_windows`'s stack frame.
    let state = unsafe { &mut *(lparam.0 as *mut RunningScanState<'_>) };
    let hwnd_raw = hwnd.0 as isize;

    if state
        .shared
        .pinner
        .as_ref()
        .is_some_and(|p| p.is_own_hwnd(hwnd_raw))
    {
        return TRUE;
    }

    // SAFETY: Standard Win32 top-level window inspection calls on an enumerated HWND.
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

        let owner = GetWindow(hwnd, GW_OWNER).unwrap_or_else(|_| HWND::default());
        if (ex_style & (WS_EX_APPWINDOW.0 as usize)) == 0 && !owner.0.is_null() {
            if has_visible_owner(owner) {
                return TRUE;
            }
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as usize;
            let has_top_level_framing = (style & (WS_CAPTION.0 as usize))
                == (WS_CAPTION.0 as usize)
                || (style & (WS_THICKFRAME.0 as usize)) != 0;
            if !has_top_level_framing {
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

        let is_minimized = IsIconic(hwnd).as_bool();
        if !is_minimized {
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_ok()
                && ((rect.right - rect.left) <= 1 || (rect.bottom - rect.top) <= 1)
            {
                return TRUE;
            }
        }

        let mut class_buf = [0u16; 128];
        let class_len = GetClassNameW(hwnd, &mut class_buf);
        let class_name = if class_len > 0 {
            String::from_utf16_lossy(&class_buf[..(class_len as usize).min(class_buf.len())])
        } else {
            String::new()
        };
        if is_ignored_window_class(&class_name) {
            return TRUE;
        }

        let title_len = GetWindowTextLengthW(hwnd);
        if title_len <= 0 {
            return TRUE;
        }

        let mut title_buf = vec![0u16; (title_len as usize).saturating_add(2)];
        let copied = GetWindowTextW(hwnd, &mut title_buf);
        let title = if copied > 0 {
            String::from_utf16_lossy(&title_buf[..(copied as usize).min(title_buf.len())])
                .trim()
                .to_string()
        } else {
            String::new()
        };
        if title.is_empty() || is_ignored_window_title(&title) {
            return TRUE;
        }

        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == state.shared.self_pid || (state.own_pid != 0 && pid == state.own_pid)
        {
            return TRUE;
        }

        let mut effective_pid = pid;
        let is_app_frame = class_name.eq_ignore_ascii_case("ApplicationFrameWindow");
        if is_app_frame {
            if let Some(uwp_pid) = find_child_process_id(hwnd, pid) {
                effective_pid = uwp_pid;
            } else if let Some(cached) = try_get_cached_uwp_pid(state.shared, hwnd_raw) {
                effective_pid = cached;
            }
        }

        let (exe_path, process_name) = if is_app_frame && effective_pid == pid {
            (String::new(), infer_uwp_process_name_from_title(&title))
        } else if let Some((created, path, name)) =
            cached_process_identity(state.shared, effective_pid)
        {
            if is_app_frame {
                record_uwp_pid(state.shared, hwnd_raw, effective_pid, created);
            }
            (path, name)
        } else {
            let snapshot = state
                .process_exe_map
                .get_or_insert_with(build_process_exe_map);
            let snapshot_exe = snapshot.get(&effective_pid).map(String::as_str);
            let exe = query_process_exe_path(effective_pid, snapshot_exe);
            let name = derive_process_name(&exe, snapshot_exe);
            (exe, name)
        };

        state.windows.push(DockRunningWindow {
            hwnd: hwnd_raw.to_string(),
            pid: effective_pid,
            attention_token: None,
            process_name,
            exe_path,
            title,
            is_active: hwnd == state.fg_hwnd,
            is_minimized,
            icon_data_url: None,
        });
    }

    TRUE
}

struct ChildPidSearch {
    parent_pid: u32,
    found_pid: u32,
}

fn find_child_process_id(parent_hwnd: HWND, parent_pid: u32) -> Option<u32> {
    let mut search = ChildPidSearch {
        parent_pid,
        found_pid: 0,
    };
    let ptr = (&mut search as *mut ChildPidSearch) as isize;
    // SAFETY: `EnumChildWindows` synchronously invokes `enum_child_pid_proc` before returning.
    unsafe {
        let _ = EnumChildWindows(parent_hwnd, Some(enum_child_pid_proc), LPARAM(ptr));
    }
    (search.found_pid != 0).then_some(search.found_pid)
}

unsafe extern "system" fn enum_child_pid_proc(child_hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 {
        return BOOL(0);
    }
    // SAFETY: `lparam` points to `ChildPidSearch` on `find_child_process_id`'s stack frame.
    let search = unsafe { &mut *(lparam.0 as *mut ChildPidSearch) };
    let mut child_pid: u32 = 0;
    // SAFETY: `child_hwnd` is provided by `EnumChildWindows`.
    unsafe {
        let _ = GetWindowThreadProcessId(child_hwnd, Some(&mut child_pid));
    }
    if child_pid != 0 && child_pid != search.parent_pid {
        search.found_pid = child_pid;
        return BOOL(0);
    }
    TRUE
}

fn record_uwp_pid(shared: &Arc<TrackerShared>, hwnd_raw: isize, uwp_pid: u32, created: u64) {
    if hwnd_raw == 0 || uwp_pid == 0 {
        return;
    }
    let mut cache = match shared.uwp_pid_cache.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    if cache.len() >= MAX_UWP_PID_CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(hwnd_raw, (uwp_pid, created));
}

fn try_get_cached_uwp_pid(shared: &Arc<TrackerShared>, hwnd_raw: isize) -> Option<u32> {
    let mut uwp = shared
        .uwp_pid_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let &(pid, created) = uwp.get(&hwnd_raw)?;
    let mut cache = shared
        .process_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if cache
        .get(&pid)
        .is_some_and(|entry| entry.creation_filetime == created && entry.is_alive())
    {
        Some(pid)
    } else {
        uwp.remove(&hwnd_raw);
        None
    }
}

fn cached_process_identity(shared: &TrackerShared, pid: u32) -> Option<(u64, String, String)> {
    let mut cache = shared
        .process_cache
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = cache.get(&pid).filter(|entry| entry.is_alive()) {
        return Some((
            entry.creation_filetime,
            entry.exe_path.clone(),
            entry.process_name.clone(),
        ));
    }
    cache.pop(&pid);

    // SAFETY: Read-only process queries. The entry owns its process handle.
    let entry = unsafe {
        let process = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
        .ok()?;
        let mut entry = CachedProcess {
            handle: process.0 as isize,
            creation_filetime: 0,
            exe_path: String::new(),
            process_name: String::new(),
        };
        let mut created = FILETIME::default();
        let mut exit = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user).ok()?;
        entry.creation_filetime =
            (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        entry.exe_path = read_process_path(process)?;
        entry.process_name = derive_process_name(&entry.exe_path, None);
        entry
    };
    let result = (
        entry.creation_filetime,
        entry.exe_path.clone(),
        entry.process_name.clone(),
    );
    cache.put(pid, entry);
    Some(result)
}

fn read_process_path(handle: HANDLE) -> Option<String> {
    let mut buf = [0u16; 1024];
    let mut size = buf.len() as u32;
    // SAFETY: The caller owns an open process handle and the buffer is writable for size units.
    unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
    }
    .ok()?;
    (size > 0).then(|| String::from_utf16_lossy(&buf[..(size as usize).min(buf.len())]))
}

pub(crate) fn query_process_exe_path(pid: u32, snapshot_exe_file: Option<&str>) -> String {
    // SAFETY: The process handle is closed after the read-only path query.
    if let Ok(process) = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
        let path = read_process_path(process);
        let _ = unsafe { CloseHandle(process) };
        if let Some(path) = path {
            return path;
        }
    }

    if let Some(snap_exe) = snapshot_exe_file {
        if !snap_exe.is_empty() {
            if snap_exe.eq_ignore_ascii_case("WindowsTerminal.exe") {
                return "wt.exe".to_string();
            }
            if let Some(sys_dir) = get_system_directory() {
                let sys_cand = PathBuf::from(&sys_dir).join(snap_exe);
                if sys_cand.is_file() {
                    return sys_cand.to_string_lossy().to_string();
                }
                let ps_cand = PathBuf::from(&sys_dir)
                    .join("WindowsPowerShell")
                    .join("v1.0")
                    .join(snap_exe);
                if ps_cand.is_file() {
                    return ps_cand.to_string_lossy().to_string();
                }
            }
            if let Some(win_dir) = get_windows_directory() {
                let win_cand = PathBuf::from(&win_dir).join(snap_exe);
                if win_cand.is_file() {
                    return win_cand.to_string_lossy().to_string();
                }
            }
        }
    }

    String::new()
}

pub(crate) fn derive_process_name(exe_path: &str, snapshot_exe_file: Option<&str>) -> String {
    if let Some(snap) = snapshot_exe_file {
        if let Some(stem) = Path::new(snap).file_stem().and_then(|s| s.to_str()) {
            if !stem.is_empty() {
                return stem.to_string();
            }
        }
    }
    if !exe_path.is_empty() {
        if let Some(stem) = Path::new(exe_path).file_stem().and_then(|s| s.to_str()) {
            if !stem.is_empty() {
                return stem.to_string();
            }
        }
    }
    String::new()
}

fn get_or_extract_icon(
    shared: &Arc<TrackerShared>,
    cache_key: &str,
    direct_icon_path: &str,
    icon_index: i32,
    lnk_path: &str,
    fallback_path: &str,
    window_hwnd: HWND,
) -> Option<String> {
    if cache_key.is_empty() {
        return None;
    }

    {
        let mut cache = match shared.icon_cache.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if let Some(hit) = cache.get(cache_key) {
            return hit.clone();
        }
    }

    let extracted = extract_icon_data_url(
        direct_icon_path,
        icon_index,
        lnk_path,
        fallback_path,
        window_hwnd,
    );

    {
        let mut cache = match shared.icon_cache.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        cache.put(cache_key.to_string(), extracted.clone());
    }

    extracted
}

pub(crate) fn extract_icon_data_url(
    direct_icon_path: &str,
    icon_index: i32,
    lnk_path: &str,
    fallback_path: &str,
    window_hwnd: HWND,
) -> Option<String> {
    // 1. Primary: crisp 48x48 icon directly from PE/ICO via PrivateExtractIconsW
    if !direct_icon_path.is_empty() && Path::new(direct_icon_path).is_file() {
        if let Some(url) = extract_via_private_extract_icons(direct_icon_path, icon_index, 48) {
            return Some(url);
        }
    }

    // 2. Shell 48x48 SHIL_EXTRALARGE image list, then SHGFI_ICON | SHGFI_LARGEICON
    let shell_path = if !lnk_path.is_empty() && Path::new(lnk_path).is_file() {
        lnk_path
    } else if !fallback_path.is_empty() && Path::new(fallback_path).is_file() {
        fallback_path
    } else {
        direct_icon_path
    };

    if !shell_path.is_empty() && Path::new(shell_path).is_file() {
        if let Some(url) = extract_via_shell_extra_large(shell_path) {
            return Some(url);
        }
        if let Some(url) = extract_via_shgetfileinfo_large(shell_path) {
            return Some(url);
        }
    }

    // 3. Running window handle fallback (WM_GETICON / GCLP_HICON)
    if !window_hwnd.0.is_null() {
        // SAFETY: `IsWindow` safely validates `window_hwnd`.
        if unsafe { IsWindow(window_hwnd).as_bool() } {
            if let Some(url) = extract_from_window_handle(window_hwnd) {
                return Some(url);
            }
        }
    }

    None
}

struct OwnedHIcon(HICON);

impl Drop for OwnedHIcon {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            // SAFETY: `OwnedHIcon` exclusively owns an extracted HICON.
            unsafe {
                let _ = DestroyIcon(self.0);
            }
        }
    }
}

fn extract_via_private_extract_icons(
    file_path: &str,
    icon_index: i32,
    size: i32,
) -> Option<String> {
    let wide = to_wide_null(file_path);
    if wide.len() > 260 {
        return None;
    }
    let mut path_buf = [0u16; 260];
    path_buf[..wide.len()].copy_from_slice(&wide);

    let mut icons = [HICON::default(); 1];
    let mut ids = [0u32; 1];

    // SAFETY: `path_buf` is a NUL-terminated fixed 260-code-unit UTF-16 buffer; output arrays have length 1.
    let count = unsafe {
        PrivateExtractIconsW(
            &path_buf,
            icon_index,
            size,
            size,
            Some(&mut icons),
            Some(ids.as_mut_ptr()),
            0,
        )
    };
    if count > 0 && !icons[0].0.is_null() {
        let owned = OwnedHIcon(icons[0]);
        hicon_to_png_data_url(owned.0)
    } else {
        None
    }
}

fn extract_via_shell_extra_large(file_path: &str) -> Option<String> {
    let wide = to_wide_null(file_path);
    let mut shfi = SHFILEINFOW::default();

    // SAFETY: `wide` is NUL-terminated UTF-16; `shfi` size matches `size_of::<SHFILEINFOW>()`.
    let res = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            size_of::<SHFILEINFOW>() as u32,
            SHGFI_SYSICONINDEX,
        )
    };
    if res == 0 {
        return None;
    }

    // SAFETY: `SHGetImageList` returns a COM `IImageList` reference; `GetIcon` returns an
    // owned HICON that is wrapped in `OwnedHIcon` for deterministic `DestroyIcon`.
    unsafe {
        let image_list: IImageList = SHGetImageList(SHIL_EXTRALARGE as i32).ok()?;
        let hicon = image_list.GetIcon(shfi.iIcon, ILD_TRANSPARENT.0).ok()?;
        if hicon.0.is_null() {
            return None;
        }
        let owned = OwnedHIcon(hicon);
        hicon_to_png_data_url(owned.0)
    }
}

fn extract_via_shgetfileinfo_large(file_path: &str) -> Option<String> {
    let wide = to_wide_null(file_path);
    let mut shfi = SHFILEINFOW::default();

    // SAFETY: `wide` is NUL-terminated UTF-16; owned `shfi.hIcon` is destroyed by `OwnedHIcon`.
    let res = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if res != 0 && !shfi.hIcon.0.is_null() {
        let owned = OwnedHIcon(shfi.hIcon);
        hicon_to_png_data_url(owned.0)
    } else {
        None
    }
}

fn extract_from_window_handle(hwnd: HWND) -> Option<String> {
    // SAFETY: `hwnd` is validated; window-owned HICONs returned by WM_GETICON / GCLP_HICON
    // MUST NOT be destroyed with `DestroyIcon`.
    unsafe {
        let mut hicon = HICON::default();
        let mut result: usize = 0;

        if SendMessageTimeoutW(
            hwnd,
            WM_GETICON,
            WPARAM(ICON_BIG as usize),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            100,
            Some(&mut result),
        )
        .0 != 0
            && result != 0
        {
            hicon = HICON(result as *mut c_void);
        }

        if hicon.0.is_null()
            && SendMessageTimeoutW(
                hwnd,
                WM_GETICON,
                WPARAM(ICON_SMALL2 as usize),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                100,
                Some(&mut result),
            )
            .0 != 0
            && result != 0
        {
            hicon = HICON(result as *mut c_void);
        }

        if hicon.0.is_null() {
            let ptr = GetClassLongPtrW(hwnd, GCLP_HICON);
            if ptr != 0 {
                hicon = HICON(ptr as *mut c_void);
            }
        }
        if hicon.0.is_null() {
            let ptr = GetClassLongPtrW(hwnd, GCLP_HICONSM);
            if ptr != 0 {
                hicon = HICON(ptr as *mut c_void);
            }
        }

        if !hicon.0.is_null() {
            hicon_to_png_data_url(hicon)
        } else {
            None
        }
    }
}

struct OwnedIconBitmaps(ICONINFO);

impl Drop for OwnedIconBitmaps {
    fn drop(&mut self) {
        // SAFETY: `GetIconInfo` creates copies of `hbmColor` and `hbmMask` that the caller owns.
        unsafe {
            if !self.0.hbmColor.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(self.0.hbmColor.0));
            }
            if !self.0.hbmMask.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(self.0.hbmMask.0));
            }
        }
    }
}

struct OwnedDc(HDC);

impl Drop for OwnedDc {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            // SAFETY: `OwnedDc` exclusively owns the memory DC created via `CreateCompatibleDC`.
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }
}

fn read_bitmap_bgra(hdc: HDC, hbm: HBITMAP, width: i32, height: i32) -> Option<Vec<u8>> {
    if width <= 0 || height <= 0 || hbm.0.is_null() {
        return None;
    }
    let byte_len = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)?;
    let mut bgra = vec![0u8; byte_len];

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // Top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..BITMAPINFOHEADER::default()
        },
        ..BITMAPINFO::default()
    };

    // SAFETY: `bgra` has exact length `width * height * 4` matching `bmi` (32-bit top-down BGRA).
    let scanlines = unsafe {
        GetDIBits(
            hdc,
            hbm,
            0,
            height as u32,
            Some(bgra.as_mut_ptr().cast::<c_void>()),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if scanlines == 0 {
        None
    } else {
        Some(bgra)
    }
}

pub(crate) fn hicon_to_png_data_url(hicon: HICON) -> Option<String> {
    if hicon.0.is_null() {
        return None;
    }

    let mut raw_info = ICONINFO::default();
    // SAFETY: `hicon` is non-null; `GetIconInfo` populates newly created color/mask bitmaps.
    if unsafe { GetIconInfo(hicon, &mut raw_info) }.is_err() {
        return None;
    }
    let info = OwnedIconBitmaps(raw_info);

    // SAFETY: Creating a compatible memory DC with null screen DC is standard Win32 GDI.
    let dc = OwnedDc(unsafe { CreateCompatibleDC(HDC::default()) });
    if dc.0 .0.is_null() {
        return None;
    }

    let has_color = !info.0.hbmColor.0.is_null();
    let measure_bm = if has_color {
        info.0.hbmColor
    } else {
        info.0.hbmMask
    };
    if measure_bm.0.is_null() {
        return None;
    }

    let mut bmp = BITMAP::default();
    // SAFETY: `measure_bm` is a live HBITMAP owned by `info`; `bmp` has exact `BITMAP` size.
    let got = unsafe {
        GetObjectW(
            HGDIOBJ(measure_bm.0),
            size_of::<BITMAP>() as i32,
            Some((&mut bmp as *mut BITMAP).cast::<c_void>()),
        )
    };
    if got == 0 || bmp.bmWidth <= 0 || bmp.bmHeight <= 0 {
        return None;
    }

    let width = bmp.bmWidth;
    let height = if has_color {
        bmp.bmHeight
    } else {
        bmp.bmHeight / 2
    };
    if width <= 0 || height <= 0 {
        return None;
    }

    let mut bgra = if has_color {
        read_bitmap_bgra(dc.0, info.0.hbmColor, width, height)?
    } else {
        // Monochrome icon: hbmMask is 2*height (AND mask in top half, XOR image in bottom half)
        let full = read_bitmap_bgra(dc.0, info.0.hbmMask, width, height * 2)?;
        let half_bytes = (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(4)?;
        let and_mask = &full[..half_bytes];
        let xor_pixels = &full[half_bytes..];
        let mut out = vec![0u8; half_bytes];
        for i in (0..half_bytes).step_by(4) {
            out[i] = xor_pixels[i];
            out[i + 1] = xor_pixels[i + 1];
            out[i + 2] = xor_pixels[i + 2];
            out[i + 3] = if and_mask[i] == 0 { 255 } else { 0 };
        }
        out
    };

    // Legacy 32-bit icons can have an all-zero alpha channel and rely on `hbmMask` for opacity.
    if has_color && !info.0.hbmMask.0.is_null() {
        let all_alpha_zero = bgra.as_chunks::<4>().0.iter().all(|px| px[3] == 0);
        if all_alpha_zero {
            if let Some(mask_bgra) = read_bitmap_bgra(dc.0, info.0.hbmMask, width, height) {
                for (px, mask_px) in bgra
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .zip(mask_bgra.as_chunks::<4>().0.iter())
                {
                    px[3] = if mask_px[0] == 0 { 255 } else { 0 };
                }
            }
        }
    }

    encode_bgra_to_png_data_url(width as u32, height as u32, &bgra, false)
}

pub(crate) fn restore_and_foreground_window(hwnd: HWND, current_fg: HWND) {
    // SAFETY: `hwnd` is validated with `IsWindow`; `AttachThreadInput` attachments are balanced
    // before return.
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
        }

        let mut dummy_pid: u32 = 0;
        let fg_thread = if !current_fg.0.is_null() {
            GetWindowThreadProcessId(current_fg, Some(&mut dummy_pid))
        } else {
            0
        };
        let target_thread = GetWindowThreadProcessId(hwnd, Some(&mut dummy_pid));
        let current_thread = GetCurrentThreadId();

        let attached_fg = if fg_thread != 0 && fg_thread != current_thread {
            AttachThreadInput(current_thread, fg_thread, true).as_bool()
        } else {
            false
        };
        let attached_target = if target_thread != 0
            && target_thread != current_thread
            && target_thread != fg_thread
        {
            AttachThreadInput(current_thread, target_thread, true).as_bool()
        } else {
            false
        };

        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);

        if attached_target {
            let _ = AttachThreadInput(current_thread, target_thread, false);
        }
        if attached_fg {
            let _ = AttachThreadInput(current_thread, fg_thread, false);
        }
    }
}

pub(crate) fn shell_execute_open(file: &str, args: Option<&str>, dir: Option<&str>) -> bool {
    let verb_wide = to_wide_null("open");
    let file_wide = to_wide_null(file);
    let args_wide = args.map(to_wide_null);
    let dir_wide = dir.map(to_wide_null);

    let args_ptr = args_wide
        .as_ref()
        .map_or(PCWSTR::null(), |v| PCWSTR(v.as_ptr()));
    let dir_ptr = dir_wide
        .as_ref()
        .map_or(PCWSTR::null(), |v| PCWSTR(v.as_ptr()));

    // SAFETY: All non-null pointers point to NUL-terminated UTF-16 buffers alive for this call.
    let res = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(verb_wide.as_ptr()),
            PCWSTR(file_wide.as_ptr()),
            args_ptr,
            dir_ptr,
            SW_SHOWNORMAL,
        )
    };
    (res.0 as isize) > 32
}

pub(crate) fn valid_hwnd(raw: isize) -> Option<HWND> {
    if raw == 0 {
        return None;
    }
    let hwnd = HWND(raw as *mut c_void);
    // SAFETY: `IsWindow` safely validates an arbitrary HWND.
    if unsafe { IsWindow(hwnd).as_bool() } {
        Some(hwnd)
    } else {
        None
    }
}

fn expand_env_vars(input: &str) -> String {
    let wide = to_wide_null(input);
    let mut buf = vec![0u16; 1024];
    // SAFETY: `wide` is NUL-terminated UTF-16; `buf` is a writable output buffer.
    let needed = unsafe { ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), Some(&mut buf)) };
    if needed == 0 {
        return input.to_string();
    }
    if (needed as usize) > buf.len() {
        buf.resize(needed as usize + 1, 0);
        // SAFETY: Resized buffer holds at least `needed` UTF-16 code units.
        let n2 = unsafe { ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), Some(&mut buf)) };
        if n2 == 0 {
            return input.to_string();
        }
    }
    from_wide_null(&buf)
}

fn get_system_directory() -> Option<String> {
    let mut buf = [0u16; 260];
    // SAFETY: `buf` is a valid fixed-size output buffer.
    let len = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if len == 0 || len >= buf.len() {
        None
    } else {
        Some(String::from_utf16_lossy(&buf[..len]))
    }
}

fn get_windows_directory() -> Option<String> {
    let mut buf = [0u16; 260];
    // SAFETY: `buf` is a valid fixed-size output buffer.
    let len = unsafe { GetWindowsDirectoryW(Some(&mut buf)) } as usize;
    if len == 0 || len >= buf.len() {
        None
    } else {
        Some(String::from_utf16_lossy(&buf[..len]))
    }
}

pub(crate) fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn from_wide_null(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

// Keep HANDLE import used only if needed on Windows builds
#[allow(dead_code)]
fn _assert_handle_type(_: HANDLE) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_pin_id_matches_fnv1a_format() {
        let id = make_stable_pin_id("Google Chrome", r"C:\Program Files\Chrome\chrome.exe");
        assert!(id.starts_with("pin-"));
        assert_eq!(id.len(), 12);
        // Case-insensitive and trimmed equivalence
        let id2 = make_stable_pin_id("  google chrome ", r"c:\program files\chrome\chrome.exe  ");
        assert_eq!(id, id2);
    }

    #[test]
    fn curated_icon_keys_detect_known_apps() {
        assert_eq!(
            detect_curated_icon_key("Visual Studio Code", r"C:\Code\Code.exe", ""),
            Some("code")
        );
        assert_eq!(
            detect_curated_icon_key(
                "Discord",
                r"C:\Discord\Update.exe",
                "--processStart Discord.exe"
            ),
            Some("discord")
        );
        assert_eq!(
            detect_curated_icon_key("Windows Terminal", "wt.exe", ""),
            Some("terminal")
        );
        assert_eq!(
            detect_curated_icon_key("Unknown Tool", r"C:\Tools\foo.exe", ""),
            None
        );
    }

    #[test]
    fn msix_aumid_extraction_works() {
        let path = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.20.11271.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
        assert_eq!(
            try_extract_msix_aumid(path).as_deref(),
            Some("Microsoft.WindowsTerminal_8wekyb3d8bbwe!App")
        );
        assert_eq!(try_extract_msix_aumid(r"C:\Windows\notepad.exe"), None);
    }

    #[test]
    fn bgra_to_rgba_and_png_encoding_round_trips() {
        // 2x2 BGRA image: [B, G, R, A]
        let bgra = vec![
            0xFF, 0x00, 0x10, 0xFF, // pixel (0,0): R=0x10, G=0x00, B=0xFF, A=0xFF
            0x20, 0x40, 0x60, 0x80, // pixel (1,0): premultiplied test
            0x00, 0xFF, 0x00, 0xFF, // pixel (0,1): green
            0x00, 0x00, 0x00, 0x00, // pixel (1,1): transparent
        ];

        let straight = bgra_to_rgba(&bgra, false);
        assert_eq!(&straight[0..4], &[0x10, 0x00, 0xFF, 0xFF]);
        assert_eq!(&straight[4..8], &[0x60, 0x40, 0x20, 0x80]);

        let unpremul = bgra_to_rgba(&bgra, true);
        // 0x60 * 255 / 0x80 ≈ 191, 0x40 * 255 / 0x80 ≈ 128, 0x20 * 255 / 0x80 ≈ 64
        assert_eq!(unpremul[4], 191);
        assert_eq!(unpremul[5], 128);
        assert_eq!(unpremul[6], 64);
        assert_eq!(unpremul[7], 0x80);

        let data_url =
            encode_bgra_to_png_data_url(2, 2, &bgra, false).expect("PNG encoding should succeed");
        assert!(data_url.starts_with("data:image/png;base64,"));

        let b64 = &data_url["data:image/png;base64,".len()..];
        let png_bytes = BASE64_STANDARD.decode(b64).expect("valid base64");
        // Verify PNG magic signature
        assert_eq!(&png_bytes[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);

        // Decode back with `png` crate to verify dimensions & pixel values
        let decoder = png::Decoder::new(png_bytes.as_slice());
        let mut reader = decoder.read_info().expect("valid PNG header");
        let mut decoded = vec![0u8; reader.output_buffer_size()];
        let info = reader.next_frame(&mut decoded).expect("valid PNG frame");
        assert_eq!(info.width, 2);
        assert_eq!(info.height, 2);
        assert_eq!(&decoded[0..4], &[0x10, 0x00, 0xFF, 0xFF]);
    }

    #[test]
    fn live_windows_dock_snapshot_smoke_test() {
        let tracker = DockAppTracker::new_noop(None);
        let snap = tracker.get_snapshot();
        // Verify all returned items have non-empty required metadata & valid data URLs when present
        for pin in &snap.pinned {
            assert!(!pin.id.is_empty());
            assert!(!pin.name.is_empty());
            assert!(!pin.target_path.is_empty());
            if let Some(ref url) = pin.icon_data_url {
                assert!(url.starts_with("data:image/png;base64,"));
            }
        }
        for win in &snap.running {
            assert!(!win.hwnd.is_empty());
            assert!(!win.title.is_empty());
            assert!(win.pid > 0);
            if let Some(ref url) = win.icon_data_url {
                assert!(url.starts_with("data:image/png;base64,"));
            }
        }
    }
}

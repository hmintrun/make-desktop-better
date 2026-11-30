//! Crash-safe self-spawning `--taskbar-watchdog` child process.
//!
//! When [`crate::taskbar::TaskbarManager`] modifies the Windows taskbar, it spawns
//! the current executable with `--taskbar-watchdog --parent-pid <pid> ...`.
//! The watchdog opens the parent process with `SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION`,
//! verifies `GetProcessTimes` to prevent PID-reuse false triggers, and blocks at 0% CPU on
//! `WaitForMultipleObjects`. If the parent crashes or is terminated abruptly without
//! signaling the graceful-cancel event, the watchdog immediately restores all taskbars,
//! auto-hide state, accent policy, and Registry settings.

use std::ffi::c_void;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenEventW, OpenProcess, SetEvent, WaitForMultipleObjects,
    EVENT_MODIFY_STATE, INFINITE, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    SYNCHRONIZATION_SYNCHRONIZE,
};

use crate::taskbar::{restore_taskbar_state, TaskbarOriginalState};

/// CLI flag that switches the binary into zero-UI taskbar watchdog mode.
pub const WATCHDOG_FLAG: &str = "--taskbar-watchdog";

/// Parsed configuration for a `--taskbar-watchdog` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchdogConfig {
    pub parent_pid: u32,
    pub orig_autohide: bool,
    pub orig_al: Option<i32>,
    pub orig_search: Option<i32>,
    pub cancel_event_name: Option<String>,
}

impl WatchdogConfig {
    pub fn to_original_state(&self) -> TaskbarOriginalState {
        TaskbarOriginalState {
            auto_hide: self.orig_autohide,
            taskbar_al: self.orig_al,
            search_mode: self.orig_search,
        }
    }
}

/// Serializes a [`WatchdogConfig`] into CLI arguments suitable for spawning the watchdog.
pub fn build_watchdog_args(config: &WatchdogConfig) -> Vec<String> {
    let mut args = vec![
        WATCHDOG_FLAG.to_string(),
        "--parent-pid".to_string(),
        config.parent_pid.to_string(),
        "--orig-autohide".to_string(),
        if config.orig_autohide { "1" } else { "0" }.to_string(),
        "--orig-al".to_string(),
        config
            .orig_al
            .map_or_else(|| "none".to_string(), |v| v.to_string()),
        "--orig-search".to_string(),
        config
            .orig_search
            .map_or_else(|| "none".to_string(), |v| v.to_string()),
    ];

    if let Some(ref event_name) = config.cancel_event_name {
        if !event_name.is_empty() {
            args.push("--cancel-event".to_string());
            args.push(event_name.clone());
        }
    }

    args
}

/// Parses `--taskbar-watchdog` CLI arguments.
///
/// Returns:
/// - `None` if `--taskbar-watchdog` is not present (normal application launch).
/// - `Some(Ok(config))` if `--taskbar-watchdog` is present and valid.
/// - `Some(Err(msg))` if `--taskbar-watchdog` is present with malformed flags.
pub fn parse_watchdog_args<I, S>(args: I) -> Option<Result<WatchdogConfig, String>>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    if !items.iter().any(|a| a == WATCHDOG_FLAG) {
        return None;
    }

    let mut parent_pid: Option<u32> = None;
    let mut orig_autohide: bool = false;
    let mut orig_al: Option<i32> = None;
    let mut orig_search: Option<i32> = None;
    let mut cancel_event_name: Option<String> = None;

    let mut idx = 0usize;
    while idx < items.len() {
        let arg = items[idx].as_str();
        match arg {
            WATCHDOG_FLAG => {
                idx += 1;
            }
            "--parent-pid" => {
                let Some(val) = items.get(idx + 1) else {
                    return Some(Err("missing value for --parent-pid".to_string()));
                };
                match val.parse::<u32>() {
                    Ok(pid) if pid > 0 => parent_pid = Some(pid),
                    _ => return Some(Err(format!("invalid --parent-pid: {val}"))),
                }
                idx += 2;
            }
            "--orig-autohide" => {
                let Some(val) = items.get(idx + 1) else {
                    return Some(Err("missing value for --orig-autohide".to_string()));
                };
                match val.as_str() {
                    "0" | "false" => orig_autohide = false,
                    "1" | "true" => orig_autohide = true,
                    _ => return Some(Err(format!("invalid --orig-autohide: {val}"))),
                }
                idx += 2;
            }
            "--orig-al" => {
                let Some(val) = items.get(idx + 1) else {
                    return Some(Err("missing value for --orig-al".to_string()));
                };
                match parse_optional_i32(val) {
                    Ok(parsed) => orig_al = parsed,
                    Err(e) => return Some(Err(format!("invalid --orig-al: {e}"))),
                }
                idx += 2;
            }
            "--orig-search" => {
                let Some(val) = items.get(idx + 1) else {
                    return Some(Err("missing value for --orig-search".to_string()));
                };
                match parse_optional_i32(val) {
                    Ok(parsed) => orig_search = parsed,
                    Err(e) => return Some(Err(format!("invalid --orig-search: {e}"))),
                }
                idx += 2;
            }
            "--cancel-event" => {
                let Some(val) = items.get(idx + 1) else {
                    return Some(Err("missing value for --cancel-event".to_string()));
                };
                if !val.trim().is_empty() {
                    cancel_event_name = Some(val.clone());
                }
                idx += 2;
            }
            _ => {
                idx += 1;
            }
        }
    }

    let Some(pid) = parent_pid else {
        return Some(Err("missing required --parent-pid".to_string()));
    };

    Some(Ok(WatchdogConfig {
        parent_pid: pid,
        orig_autohide,
        orig_al,
        orig_search,
        cancel_event_name,
    }))
}

fn parse_optional_i32(raw: &str) -> Result<Option<i32>, String> {
    if raw.eq_ignore_ascii_case("none") {
        Ok(None)
    } else {
        raw.parse::<i32>().map(Some).map_err(|_| raw.to_string())
    }
}

/// Checks `std::env::args()` at process startup.
///
/// If `--taskbar-watchdog` is present, runs the watchdog synchronously and returns
/// `Some(exit_code)` so `main()` can exit immediately without initializing Tauri/WebView2.
/// Otherwise returns `None`.
pub fn maybe_run_watchdog_cli() -> Option<i32> {
    match parse_watchdog_args(std::env::args().skip(1))? {
        Ok(config) => Some(run_watchdog(&config)),
        Err(_) => Some(2),
    }
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            // SAFETY: `OwnedHandle` exclusively owns this Win32 kernel handle.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

/// Waits on the parent process and optional graceful-cancel event.
///
/// Returns `true` if the parent exited unexpectedly (triggering restoration), or `false`
/// if canceled cleanly or if the parent PID was recycled.
fn wait_for_parent_or_cancel(parent_pid: u32, cancel_event_name: &str) -> bool {
    let wide_cancel: Vec<u16> = cancel_event_name.encode_utf16().chain([0]).collect();
    let wide_ready: Vec<u16> = format!("{cancel_event_name}_ready")
        .encode_utf16()
        .chain([0])
        .collect();
    // The parent waits for this acknowledgement before touching shell state.
    let Ok(cancel_handle) = (unsafe {
        OpenEventW(
            SYNCHRONIZATION_SYNCHRONIZE,
            false,
            PCWSTR(wide_cancel.as_ptr()),
        )
    }) else {
        return false;
    };
    let cancel_handle = OwnedHandle(cancel_handle);
    let Ok(ready_handle) =
        (unsafe { OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(wide_ready.as_ptr())) })
    else {
        return false;
    };
    let ready_handle = OwnedHandle(ready_handle);

    // SAFETY: Opening the parent process with SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    // is a read-only wait/query operation.
    let parent_handle = match unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            parent_pid,
        )
    } {
        Ok(h) if !h.is_invalid() && !h.0.is_null() => OwnedHandle(h),
        _ => return false,
    };

    // Guard against PID reuse: verify parent was created no later than self.
    let mut parent_created = FILETIME::default();
    let mut parent_exit = FILETIME::default();
    let mut parent_kernel = FILETIME::default();
    let mut parent_user = FILETIME::default();

    let mut self_created = FILETIME::default();
    let mut self_exit = FILETIME::default();
    let mut self_kernel = FILETIME::default();
    let mut self_user = FILETIME::default();

    // SAFETY: Both handles are valid process handles and all out-pointers are valid stack structs.
    let times_ok = unsafe {
        GetProcessTimes(
            parent_handle.0,
            &mut parent_created,
            &mut parent_exit,
            &mut parent_kernel,
            &mut parent_user,
        )
        .is_ok()
            && GetProcessTimes(
                GetCurrentProcess(),
                &mut self_created,
                &mut self_exit,
                &mut self_kernel,
                &mut self_user,
            )
            .is_ok()
    };

    if !times_ok || filetime_to_u64(parent_created) > filetime_to_u64(self_created) {
        return false;
    }

    if unsafe { SetEvent(ready_handle.0) }.is_err() {
        return false;
    }
    // Cancellation wins when both handles are signaled.
    let handles = [cancel_handle.0, parent_handle.0];
    let signaled = unsafe { WaitForMultipleObjects(&handles, false, INFINITE) };
    signaled.0 == WAIT_OBJECT_0.0 + 1
}

/// Runs the blocking crash-safe watchdog loop and restores the taskbar if the parent crashes.
pub fn run_watchdog(config: &WatchdogConfig) -> i32 {
    let Some(cancel_name) = config.cancel_event_name.as_deref() else {
        return 2;
    };
    let should_restore = wait_for_parent_or_cancel(config.parent_pid, cancel_name);
    if should_restore {
        restore_taskbar_state(config.to_original_state(), true, true);
    }
    0
}

/// Helper to create a unique named manual-reset Win32 event for canceling a watchdog cleanly.
pub(crate) fn create_cancel_event(name: &str) -> Option<HANDLE> {
    use windows::Win32::System::Threading::CreateEventW;

    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is NUL-terminated UTF-16; manual-reset event starts non-signaled.
    unsafe { CreateEventW(None, true, false, PCWSTR(wide.as_ptr())).ok() }
        .filter(|h| !h.is_invalid() && !h.0.is_null())
}

/// Signals and closes a cancel event handle created by [`create_cancel_event`].
pub(crate) fn signal_and_close_cancel_event(handle_raw: isize) {
    use windows::Win32::System::Threading::SetEvent;

    if handle_raw == 0 {
        return;
    }
    let handle = HANDLE(handle_raw as *mut c_void);
    // SAFETY: `handle` was created by `CreateEventW` and owned exclusively by `TaskbarManager`.
    unsafe {
        let _ = SetEvent(handle);
        let _ = CloseHandle(handle);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::{Duration, Instant};

    #[test]
    fn watchdog_cli_returns_none_without_flag() {
        assert!(parse_watchdog_args(["--normal", "--foo", "bar"]).is_none());
        assert!(parse_watchdog_args(Vec::<&str>::new()).is_none());
    }

    #[test]
    fn watchdog_cli_round_trips_all_flags() {
        let cfg = WatchdogConfig {
            parent_pid: 4242,
            orig_autohide: true,
            orig_al: Some(1),
            orig_search: None,
            cancel_event_name: Some("Local\\LiquidTestWatchdog".to_string()),
        };

        let args = build_watchdog_args(&cfg);
        let parsed = parse_watchdog_args(&args)
            .expect("watchdog flag present")
            .expect("valid watchdog args");
        assert_eq!(parsed, cfg);
    }

    #[test]
    fn watchdog_cli_rejects_missing_or_invalid_parent_pid() {
        assert!(parse_watchdog_args([WATCHDOG_FLAG, "--orig-autohide", "1"])
            .expect("flag present")
            .is_err());
        assert!(parse_watchdog_args([WATCHDOG_FLAG, "--parent-pid", "0"])
            .expect("flag present")
            .is_err());
        assert!(parse_watchdog_args([WATCHDOG_FLAG, "--parent-pid", "abc"])
            .expect("flag present")
            .is_err());
        assert!(parse_watchdog_args([
            WATCHDOG_FLAG,
            "--parent-pid",
            "123",
            "--orig-autohide",
            "2"
        ])
        .expect("flag present")
        .is_err());
        assert!(parse_watchdog_args([
            WATCHDOG_FLAG,
            "--parent-pid",
            "123",
            "--orig-al",
            "notanint"
        ])
        .expect("flag present")
        .is_err());
    }

    #[test]
    fn graceful_cancel_event_wakes_watchdog_without_restoring() {
        let pid = std::process::id();
        let event_name = format!("Local\\LiquidWatchdogUnitTest_{pid}");
        let handle = create_cancel_event(&event_name).expect("CreateEventW should succeed");
        let handle_raw = handle.0 as isize;

        let ready = OwnedHandle(create_cancel_event(&format!("{event_name}_ready")).unwrap());
        let waiter = thread::spawn(move || wait_for_parent_or_cancel(pid, &event_name));
        use windows::Win32::System::Threading::WaitForSingleObject;
        assert_eq!(unsafe { WaitForSingleObject(ready.0, 2000) }, WAIT_OBJECT_0);
        let t0 = Instant::now();
        signal_and_close_cancel_event(handle_raw);

        let should_restore = waiter.join().expect("waiter thread should not panic");
        assert!(
            !should_restore,
            "graceful cancel signal must NOT trigger taskbar restoration"
        );
        assert!(
            t0.elapsed() < Duration::from_secs(2),
            "watchdog should wake promptly on cancel signal"
        );
    }
}

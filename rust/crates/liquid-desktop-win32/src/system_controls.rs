//! Native Win32 SystemControls: Wi-Fi (`wlanapi.dll`), Ethernet (`GetAdaptersAddresses`),
//! Bluetooth (`BluetoothApis.dll`), CoreAudio output device friendly name (`IMMDevice`),
//! ultra-fast `\\.\LCD` `DeviceIoControl` brightness (with hidden PowerShell CIM/WMI fallback),
//! shell control actions, and a 0%-CPU-when-disabled background status poller.

use liquid_core::{SystemControlAction, SystemStatusState};
use std::collections::HashSet;
use std::ffi::c_void;
use std::mem::size_of;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use windows::core::{PCWSTR, VARIANT};
use windows::Win32::Devices::Bluetooth::{
    BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindFirstRadio,
    BluetoothFindNextDevice, BluetoothFindNextRadio, BluetoothFindRadioClose,
    BluetoothIsConnectable, BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS,
    BLUETOOTH_FIND_RADIO_PARAMS,
};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, BOOL, ERROR_BUFFER_OVERFLOW, HANDLE, HWND, TRUE};
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, waveOutGetDevCapsW, IMMDeviceEnumerator, MMDeviceEnumerator,
    WAVEOUTCAPSW, WAVE_MAPPER,
};
use windows::Win32::NetworkManagement::IpHelper::{
    GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, IF_TYPE_ETHERNET_3MBIT,
    IF_TYPE_ETHERNET_CSMACD, IF_TYPE_FASTETHER, IF_TYPE_FASTETHER_FX, IF_TYPE_GIGABITETHERNET,
    IP_ADAPTER_ADDRESSES_LH,
};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::NetworkManagement::WiFi::{
    dot11_radio_state_off, dot11_radio_state_on, wlan_interface_state_connected,
    wlan_intf_opcode_current_connection, wlan_intf_opcode_radio_state, WlanCloseHandle,
    WlanEnumInterfaces, WlanFreeMemory, WlanOpenHandle, WlanQueryInterface,
    WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST, WLAN_RADIO_STATE,
};
use windows::Win32::Networking::WinSock::{
    AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationInvokePattern, TreeScope_Descendants,
    UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId, UIA_InvokePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, KEYEVENTF_KEYUP, VK_A, VK_LWIN, VK_N,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

use crate::taskbar::TaskbarManager;

const POLL_INTERVAL_MS: u64 = 2500;
const WLAN_API_VERSION_2: u32 = 2;
const IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS: u32 = 0x0023_0498;
const IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS: u32 = 0x0023_049C;

/// Callback invoked whenever [`SystemStatusState`] changes (or on forced snapshot).
pub type SystemStatusCallback = Arc<dyn Fn(SystemStatusState) + Send + Sync>;

/// Clamps brightness percentage to `0..=100`.
pub const fn clamp_brightness(value: i32) -> i32 {
    if value < 0 {
        0
    } else if value > 100 {
        100
    } else {
        value
    }
}

/// Decodes a raw `DOT11_SSID` byte slice into a clean UTF-8/ASCII SSID name.
pub fn decode_ssid_bytes(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }

    if let Ok(utf8) = std::str::from_utf8(bytes) {
        let trimmed = utf8.trim_matches(|c| c == '\0' || c == ' ');
        if !trimmed.is_empty() && !trimmed.contains('\u{FFFD}') {
            return Some(trimmed.to_string());
        }
    }

    let ascii: String = bytes
        .iter()
        .copied()
        .take_while(|&b| b != 0)
        .map(|b| if b.is_ascii() { b as char } else { '?' })
        .collect();
    let trimmed = ascii.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Returns `true` if the adapter name/description looks like a virtual or loopback Ethernet NIC.
pub fn is_virtual_ethernet_adapter(name_and_desc: &str) -> bool {
    let lower = name_and_desc.to_lowercase();
    lower.contains("vethernet")
        || lower.contains("hyper-v")
        || lower.contains("wsl")
        || lower.contains("virtualbox")
        || lower.contains("vmware")
        || lower.contains("loopback")
        || lower.contains("bluetooth")
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct DisplayBrightness {
    display_policy: u8,
    ac_brightness: u8,
    dc_brightness: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BrightnessBackend {
    Unknown,
    Lcd,
    Wmi,
    Unsupported,
}

struct BrightnessState {
    backend: BrightnessBackend,
    cached_level: i32,
}

struct PollerState {
    polling_enabled: bool,
    snapshot_requested: bool,
    last_emitted: Option<SystemStatusState>,
    poll_thread: Option<JoinHandle<()>>,
}

struct SystemControlsShared {
    poller: Mutex<PollerState>,
    condvar: Condvar,
    callback: SystemStatusCallback,
    pending_brightness: AtomicI32,
    disposed: AtomicBool,
    brightness: Mutex<BrightnessState>,
    bluetooth_hw_present: Mutex<Option<bool>>,
}

/// Native Windows System Controls (Wi-Fi, Ethernet, Bluetooth, CoreAudio, Brightness, Quick Actions).
pub struct SystemControls {
    shared: Arc<SystemControlsShared>,
}

impl SystemControls {
    /// Creates a new `SystemControls` with a status change callback.
    pub fn new<F>(on_status: F) -> Self
    where
        F: Fn(SystemStatusState) + Send + Sync + 'static,
    {
        Self {
            shared: Arc::new(SystemControlsShared {
                poller: Mutex::new(PollerState {
                    polling_enabled: false,
                    snapshot_requested: false,
                    last_emitted: None,
                    poll_thread: None,
                }),
                condvar: Condvar::new(),
                callback: Arc::new(on_status),
                pending_brightness: AtomicI32::new(-1),
                disposed: AtomicBool::new(false),
                brightness: Mutex::new(BrightnessState {
                    backend: BrightnessBackend::Unknown,
                    cached_level: 100,
                }),
                bluetooth_hw_present: Mutex::new(None),
            }),
        }
    }

    /// Creates a `SystemControls` instance with a no-op callback.
    pub fn new_noop() -> Self {
        Self::new(|_| {})
    }

    /// Enables or disables the 2500ms background status poller (0% CPU when disabled).
    pub fn set_polling_enabled(&self, enabled: bool) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        let mut guard = match self.shared.poller.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        guard.polling_enabled = enabled;
        if enabled {
            ensure_poll_thread_locked(&self.shared, &mut guard);
            guard.snapshot_requested = true;
        }
        self.shared.condvar.notify_all();
    }

    /// Triggers an immediate asynchronous status snapshot emission.
    pub fn request_snapshot(&self) {
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        let mut guard = match self.shared.poller.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if self.shared.disposed.load(Ordering::Acquire) {
            return;
        }
        ensure_poll_thread_locked(&self.shared, &mut guard);
        guard.snapshot_requested = true;
        self.shared.condvar.notify_all();
    }

    /// Synchronously collects the full [`SystemStatusState`] snapshot.
    pub fn get_snapshot(&self) -> SystemStatusState {
        collect_system_status(&self.shared)
    }

    /// Executes a shell control action and returns whether it was handled.
    pub fn execute_control(
        &self,
        action: SystemControlAction,
        value: Option<i32>,
        taskbar: Option<&TaskbarManager>,
    ) -> bool {
        if self.shared.disposed.load(Ordering::Acquire) {
            return false;
        }

        match action {
            SystemControlAction::SetBrightness => {
                let clamped = clamp_brightness(value.unwrap_or(100));
                let mut guard = match self.shared.poller.lock() {
                    Ok(g) => g,
                    Err(e) => e.into_inner(),
                };
                if self.shared.disposed.load(Ordering::Acquire) {
                    return false;
                }
                self.shared
                    .pending_brightness
                    .store(clamped, Ordering::Release);
                ensure_poll_thread_locked(&self.shared, &mut guard);
                guard.snapshot_requested = true;
                self.shared.condvar.notify_all();
            }
            SystemControlAction::OpenSettings => {
                let _ = try_start_uri("ms-settings:");
            }
            SystemControlAction::OpenQuickSettings => {
                if let Some(tb) = taskbar {
                    if tb.is_taskbar_hidden() {
                        tb.peek_taskbar(8000);
                        thread::sleep(Duration::from_millis(60));
                    }
                }
                send_win_shortcut(VK_A.0 as u8);
            }
            SystemControlAction::OpenNotifications => {
                if let Some(tb) = taskbar {
                    if tb.is_taskbar_hidden() {
                        tb.peek_taskbar(8000);
                        thread::sleep(Duration::from_millis(60));
                    }
                }
                send_win_shortcut(VK_N.0 as u8);
            }
            SystemControlAction::OpenWifi => {
                if taskbar.is_some_and(TaskbarManager::is_taskbar_hidden)
                    || !try_start_uri("ms-availablenetworks:")
                {
                    let _ = try_start_uri("ms-settings:network-wifi");
                }
            }
            SystemControlAction::OpenBluetooth => {
                let _ = try_start_uri("ms-settings:bluetooth");
            }
            SystemControlAction::OpenSound => {
                let _ = try_start_uri("ms-settings:sound");
            }
            SystemControlAction::OpenTrayOverflow => {
                if let Some(tb) = taskbar.filter(|tb| tb.tray_needs_peek()) {
                    tb.peek_taskbar(8000);
                }
                return invoke_hidden_icons_button();
            }
            SystemControlAction::PeekTaskbar => {
                if let Some(tb) = taskbar {
                    let ms = value.filter(|&v| v > 0).unwrap_or(8000) as u32;
                    tb.peek_taskbar(ms);
                }
            }
        }
        true
    }

    /// Cleanly terminates the background polling thread.
    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }
        let handle = {
            let mut guard = match self.shared.poller.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            guard.polling_enabled = false;
            self.shared.condvar.notify_all();
            guard.poll_thread.take()
        };

        if let Some(join_handle) = handle {
            if join_handle.thread().id() != thread::current().id() {
                let _ = join_handle.join();
            }
        }
    }
}

impl Drop for SystemControls {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn ensure_poll_thread_locked(shared: &Arc<SystemControlsShared>, state: &mut PollerState) {
    if state.poll_thread.is_some() || shared.disposed.load(Ordering::Acquire) {
        return;
    }
    let shared_clone = Arc::clone(shared);
    if let Ok(handle) = thread::Builder::new()
        .name("liquid-system-controls".to_string())
        .spawn(move || poll_worker_loop(shared_clone))
    {
        state.poll_thread = Some(handle);
    }
}

fn poll_worker_loop(shared: Arc<SystemControlsShared>) {
    let _com = ComMtaGuard::enter();

    loop {
        if shared.disposed.load(Ordering::Acquire) {
            break;
        }

        let target_brightness = shared.pending_brightness.swap(-1, Ordering::AcqRel);
        let (polling_enabled, mut force_emit) = {
            let mut guard = match shared.poller.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            let req = guard.snapshot_requested;
            guard.snapshot_requested = false;
            (guard.polling_enabled, req)
        };

        if target_brightness >= 0 {
            apply_brightness(&shared, target_brightness);
            force_emit = true;
        }

        if polling_enabled || force_emit {
            let snap = collect_system_status(&shared);
            let should_emit = {
                let mut guard = match shared.poller.lock() {
                    Ok(g) => g,
                    Err(e) => e.into_inner(),
                };
                if force_emit || guard.last_emitted.as_ref() != Some(&snap) {
                    guard.last_emitted = Some(snap.clone());
                    true
                } else {
                    false
                }
            };
            if should_emit {
                (shared.callback)(snap);
            }
        }

        if shared.disposed.load(Ordering::Acquire) {
            break;
        }

        let guard = match shared.poller.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if shared.disposed.load(Ordering::Acquire) {
            break;
        }
        if shared.pending_brightness.load(Ordering::Acquire) >= 0 || guard.snapshot_requested {
            continue;
        }

        if guard.polling_enabled {
            drop(
                shared
                    .condvar
                    .wait_timeout(guard, Duration::from_millis(POLL_INTERVAL_MS)),
            );
        } else {
            // 0% CPU wait when polling is disabled
            drop(shared.condvar.wait(guard));
        }
    }
}

fn collect_system_status(shared: &Arc<SystemControlsShared>) -> SystemStatusState {
    let (wifi_enabled, wifi_connected, wifi_ssid, wifi_signal) = query_wifi_status();
    let ethernet_connected = query_ethernet_connected();
    let (bluetooth_supported, bluetooth_enabled, bluetooth_connected_count, bluetooth_device_name) =
        query_bluetooth_status(shared);
    let audio_device_name = query_audio_device_name();
    let (brightness_supported, brightness) = query_brightness(shared);

    SystemStatusState {
        wifi_enabled,
        wifi_connected,
        wifi_ssid,
        wifi_signal,
        ethernet_connected,
        bluetooth_supported,
        bluetooth_enabled,
        bluetooth_connected_count,
        bluetooth_device_name,
        audio_device_name,
        brightness,
        brightness_supported,
    }
}

// =============================================================================
// Wi-Fi (`wlanapi.dll`)
// =============================================================================

struct WlanClientHandle(HANDLE);

impl Drop for WlanClientHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            // SAFETY: `self.0` was opened by `WlanOpenHandle`.
            unsafe {
                let _ = WlanCloseHandle(self.0, None);
            }
        }
    }
}

struct WlanMemoryGuard(*mut c_void);

impl Drop for WlanMemoryGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was allocated by `WlanEnumInterfaces` or `WlanQueryInterface`.
            unsafe {
                WlanFreeMemory(self.0);
            }
        }
    }
}

fn query_wifi_status() -> (bool, bool, Option<String>, i32) {
    let mut negotiated_version: u32 = 0;
    let mut client_handle = HANDLE::default();
    // SAFETY: Opening a native Wi-Fi client handle with standard out-pointers.
    let open_res = unsafe {
        WlanOpenHandle(
            WLAN_API_VERSION_2,
            None,
            &mut negotiated_version,
            &mut client_handle,
        )
    };
    if open_res != 0 || client_handle.0.is_null() {
        return (false, false, None, 0);
    }
    let client = WlanClientHandle(client_handle);

    let mut iface_list_ptr: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
    // SAFETY: `client.0` is a live WLAN handle; `iface_list_ptr` is freed via `WlanMemoryGuard`.
    let enum_res = unsafe { WlanEnumInterfaces(client.0, None, &mut iface_list_ptr) };
    if enum_res != 0 || iface_list_ptr.is_null() {
        return (false, false, None, 0);
    }
    let _list_guard = WlanMemoryGuard(iface_list_ptr.cast::<c_void>());

    // SAFETY: `iface_list_ptr` is non-null and valid for `dwNumberOfItems` contiguous entries.
    let interfaces = unsafe {
        let count = (*iface_list_ptr).dwNumberOfItems as usize;
        if count == 0 {
            return (false, false, None, 0);
        }
        std::slice::from_raw_parts((*iface_list_ptr).InterfaceInfo.as_ptr(), count)
    };

    let mut wifi_enabled = false;
    let mut wifi_connected = false;
    let mut wifi_ssid: Option<String> = None;
    let mut wifi_signal: i32 = 0;

    for info in interfaces {
        let iface_guid = info.InterfaceGuid;
        if is_wlan_interface_radio_on(client.0, &iface_guid, info.isState.0) {
            wifi_enabled = true;
        }

        if info.isState == wlan_interface_state_connected {
            wifi_enabled = true;
            wifi_connected = true;

            let mut data_size: u32 = 0;
            let mut conn_ptr: *mut c_void = std::ptr::null_mut();
            // SAFETY: Querying current connection attributes on a valid interface GUID.
            let query_res = unsafe {
                WlanQueryInterface(
                    client.0,
                    &iface_guid,
                    wlan_intf_opcode_current_connection,
                    None,
                    &mut data_size,
                    &mut conn_ptr,
                    None,
                )
            };
            if query_res == 0 && !conn_ptr.is_null() {
                let _conn_guard = WlanMemoryGuard(conn_ptr);
                if (data_size as usize) >= size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                    // SAFETY: `data_size` verified >= `size_of::<WLAN_CONNECTION_ATTRIBUTES>()`.
                    let conn = unsafe { &*(conn_ptr.cast::<WLAN_CONNECTION_ATTRIBUTES>()) };
                    wifi_signal =
                        (conn.wlanAssociationAttributes.wlanSignalQuality as i32).clamp(0, 100);

                    let ssid_len = (conn.wlanAssociationAttributes.dot11Ssid.uSSIDLength as usize)
                        .min(conn.wlanAssociationAttributes.dot11Ssid.ucSSID.len());
                    let decoded = decode_ssid_bytes(
                        &conn.wlanAssociationAttributes.dot11Ssid.ucSSID[..ssid_len],
                    );
                    if let Some(ssid) = decoded {
                        wifi_ssid = Some(ssid);
                    } else {
                        let profile = from_wide_null(&conn.strProfileName);
                        let trimmed = profile.trim();
                        if !trimmed.is_empty() {
                            wifi_ssid = Some(trimmed.to_string());
                        }
                    }
                }
            }
            break;
        }
    }

    (wifi_enabled, wifi_connected, wifi_ssid, wifi_signal)
}

fn is_wlan_interface_radio_on(
    client_handle: HANDLE,
    iface_guid: &windows::core::GUID,
    interface_state: i32,
) -> bool {
    if interface_state == wlan_interface_state_connected.0 {
        return true;
    }

    let mut data_size: u32 = 0;
    let mut radio_ptr: *mut c_void = std::ptr::null_mut();
    // SAFETY: Querying radio state opcode on a valid WLAN handle and GUID.
    let res = unsafe {
        WlanQueryInterface(
            client_handle,
            iface_guid,
            wlan_intf_opcode_radio_state,
            None,
            &mut data_size,
            &mut radio_ptr,
            None,
        )
    };
    if res == 0 && !radio_ptr.is_null() {
        let _guard = WlanMemoryGuard(radio_ptr);
        if (data_size as usize) >= 16 {
            // SAFETY: `WLAN_RADIO_STATE` header starts with `dwNumberOfPhys` followed by
            // `WLAN_PHY_RADIO_STATE` entries; we clamp by both `data_size` and array len.
            let radio = unsafe { &*(radio_ptr.cast::<WLAN_RADIO_STATE>()) };
            let max_by_size = ((data_size as usize).saturating_sub(4)) / 12;
            let count = (radio.dwNumberOfPhys as usize)
                .min(max_by_size)
                .min(radio.PhyRadioState.len());
            if count > 0 {
                for phy in &radio.PhyRadioState[..count] {
                    let sw = phy.dot11SoftwareRadioState;
                    let hw = phy.dot11HardwareRadioState;
                    if sw != dot11_radio_state_off
                        && hw != dot11_radio_state_off
                        && (sw == dot11_radio_state_on || hw == dot11_radio_state_on)
                    {
                        return true;
                    }
                }
                return false;
            }
        }
    }

    interface_state != 0
}

// =============================================================================
// Ethernet (`GetAdaptersAddresses`)
// =============================================================================

fn query_ethernet_connected() -> bool {
    let mut buf_len: u32 = 16 * 1024;
    let mut buf = vec![0u8; buf_len as usize];

    for _ in 0..3 {
        // SAFETY: `buf` is aligned/sized to `buf_len` bytes for `GetAdaptersAddresses`.
        let status = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC.0 as u32,
                GAA_FLAG_INCLUDE_GATEWAYS,
                None,
                Some(buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>()),
                &mut buf_len,
            )
        };
        if status == 0 {
            break;
        }
        if status == ERROR_BUFFER_OVERFLOW.0 && buf_len > 0 {
            buf.resize(buf_len as usize, 0);
            continue;
        }
        return false;
    }

    if buf.is_empty() {
        return false;
    }

    let mut cur = buf.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while !cur.is_null() {
        // SAFETY: Linked list pointers returned by `GetAdaptersAddresses` reside inside `buf`.
        let adapter = unsafe { &*cur };
        cur = adapter.Next;

        if adapter.OperStatus != IfOperStatusUp {
            continue;
        }

        let is_eth = matches!(
            adapter.IfType,
            IF_TYPE_ETHERNET_CSMACD
                | IF_TYPE_ETHERNET_3MBIT
                | IF_TYPE_FASTETHER
                | IF_TYPE_FASTETHER_FX
                | IF_TYPE_GIGABITETHERNET
        );
        if !is_eth {
            continue;
        }

        // SAFETY: `FriendlyName` and `Description` are NUL-terminated UTF-16 strings inside `buf`.
        let friendly = unsafe { adapter.FriendlyName.to_string().unwrap_or_default() };
        // SAFETY: Same buffer lifetime as above.
        let desc = unsafe { adapter.Description.to_string().unwrap_or_default() };
        let combined = format!("{friendly} {desc}");
        if is_virtual_ethernet_adapter(&combined) {
            continue;
        }

        let mut gw = adapter.FirstGatewayAddress;
        while !gw.is_null() {
            // SAFETY: Gateway list nodes reside inside `buf`.
            let gw_ref = unsafe { &*gw };
            gw = gw_ref.Next;

            let sa = gw_ref.Address.lpSockaddr;
            if sa.is_null() {
                continue;
            }
            // SAFETY: `sa` points to a valid `SOCKADDR` inside `buf`; we inspect `sa_family`
            // before casting to `SOCKADDR_IN` or `SOCKADDR_IN6`.
            let non_zero_gw = unsafe {
                let family = (*sa).sa_family;
                if family == AF_INET {
                    let sin = &*(sa.cast::<SOCKADDR_IN>());
                    sin.sin_addr.S_un.S_addr != 0
                } else if family == AF_INET6 {
                    let sin6 = &*(sa.cast::<SOCKADDR_IN6>());
                    sin6.sin6_addr.u.Byte.iter().any(|&b| b != 0)
                } else {
                    false
                }
            };
            if non_zero_gw {
                return true;
            }
        }
    }

    false
}

// =============================================================================
// Bluetooth (`BluetoothApis.dll`)
// =============================================================================

struct OwnedKernelHandle(HANDLE);

impl Drop for OwnedKernelHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            // SAFETY: Exclusively owned Win32 radio handle.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn query_bluetooth_status(shared: &Arc<SystemControlsShared>) -> (bool, bool, u32, Option<String>) {
    let bluetooth_supported;
    let mut bluetooth_enabled = false;
    let mut connected_count: u32 = 0;
    let mut device_name: Option<String> = None;

    let mut radio_handles: Vec<OwnedKernelHandle> = Vec::new();
    let radio_params = BLUETOOTH_FIND_RADIO_PARAMS {
        dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
    };

    let mut first_radio = HANDLE::default();
    // SAFETY: `radio_params.dwSize` is initialized; returned radio handles are wrapped in
    // `OwnedKernelHandle` and `h_find` is closed with `BluetoothFindRadioClose`.
    let maybe_find = unsafe { BluetoothFindFirstRadio(&radio_params, &mut first_radio).ok() };

    if let Some(h_find) = maybe_find {
        bluetooth_supported = true;
        if let Ok(mut hw) = shared.bluetooth_hw_present.lock() {
            *hw = Some(true);
        }

        let mut current = first_radio;
        loop {
            if !current.0.is_null() && !current.is_invalid() {
                // SAFETY: `current` is a live Bluetooth radio handle.
                let connectable = unsafe { BluetoothIsConnectable(current).as_bool() };
                // An enumerated Windows radio handle indicates the Bluetooth radio is powered on.
                bluetooth_enabled = connectable || true;
                radio_handles.push(OwnedKernelHandle(current));
            }

            let mut next_radio = HANDLE::default();
            // SAFETY: `h_find` is a valid radio enumeration handle.
            if unsafe { BluetoothFindNextRadio(h_find, &mut next_radio) }.is_err() {
                break;
            }
            current = next_radio;
        }

        // SAFETY: Closes `h_find` returned by `BluetoothFindFirstRadio`.
        unsafe {
            let _ = BluetoothFindRadioClose(h_find);
        }
    } else {
        bluetooth_supported = check_bluetooth_hardware_present_cached(shared);
        bluetooth_enabled = false;
    }

    if !radio_handles.is_empty() {
        let mut seen_addresses: HashSet<u64> = HashSet::new();

        for radio in &radio_handles {
            let search = BLUETOOTH_DEVICE_SEARCH_PARAMS {
                dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
                fReturnAuthenticated: BOOL(0),
                fReturnRemembered: BOOL(0),
                fReturnUnknown: BOOL(0),
                fReturnConnected: TRUE,
                fIssueInquiry: BOOL(0),
                cTimeoutMultiplier: 0,
                hRadio: radio.0,
            };
            let mut dev_info = BLUETOOTH_DEVICE_INFO {
                dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                ..BLUETOOTH_DEVICE_INFO::default()
            };

            // SAFETY: Both structs have exact `dwSize`; `h_find_dev` is closed before continuing.
            if let Ok(h_find_dev) = unsafe { BluetoothFindFirstDevice(&search, &mut dev_info) } {
                loop {
                    // SAFETY: Accessing `Address.ullLong` union field initialized by Bluetooth API.
                    let addr = unsafe { dev_info.Address.Anonymous.ullLong };
                    if dev_info.fConnected.as_bool() && seen_addresses.insert(addr) {
                        connected_count = connected_count.saturating_add(1);
                        if device_name.is_none() {
                            let name = from_wide_null(&dev_info.szName);
                            let trimmed = name.trim();
                            if !trimmed.is_empty() {
                                device_name = Some(trimmed.to_string());
                            }
                        }
                    }

                    dev_info = BLUETOOTH_DEVICE_INFO {
                        dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                        ..BLUETOOTH_DEVICE_INFO::default()
                    };
                    // SAFETY: `h_find_dev` is valid; `dev_info.dwSize` is initialized.
                    if unsafe { BluetoothFindNextDevice(h_find_dev, &mut dev_info) }.is_err() {
                        break;
                    }
                }
                // SAFETY: Closes device enumeration handle.
                unsafe {
                    let _ = BluetoothFindDeviceClose(h_find_dev);
                }
            }
        }
    }

    (
        bluetooth_supported,
        bluetooth_enabled,
        connected_count,
        device_name,
    )
}

fn check_bluetooth_hardware_present_cached(shared: &Arc<SystemControlsShared>) -> bool {
    if let Ok(guard) = shared.bluetooth_hw_present.lock() {
        if let Some(cached) = *guard {
            return cached;
        }
    }

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut present = hklm
        .open_subkey_with_flags(
            r"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Radio Support",
            KEY_READ,
        )
        .is_ok();

    if !present {
        if let Ok(key) = hklm.open_subkey_with_flags(
            r"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters",
            KEY_READ,
        ) {
            if key.get_raw_value("BluetoothServiceInitialized").is_ok() {
                present = true;
            }
        }
    }

    if let Ok(mut guard) = shared.bluetooth_hw_present.lock() {
        *guard = Some(present);
    }

    present
}

// =============================================================================
// CoreAudio Output Device Friendly Name (`IMMDevice` + `waveOutGetDevCapsW` fallback)
// =============================================================================

struct ComMtaGuard {
    uninit: bool,
}

impl ComMtaGuard {
    fn enter() -> Self {
        // SAFETY: Initializes MTA COM on the current thread; only uninitializes if S_OK/S_FALSE.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self { uninit: hr.is_ok() }
    }
}

impl Drop for ComMtaGuard {
    fn drop(&mut self) {
        if self.uninit {
            // SAFETY: Paired 1:1 with successful `CoInitializeEx` on this thread.
            unsafe {
                CoUninitialize();
            }
        }
    }
}

fn invoke_hidden_icons_button() -> bool {
    let _com = ComMtaGuard::enter();
    let invoke = || -> windows::core::Result<bool> {
        // SAFETY: COM is initialized on the worker thread and only Explorer's taskbar is queried.
        unsafe {
            let taskbar = crate::taskbar::find_explorer_taskbar_hwnd();
            if taskbar.0.is_null() {
                return Ok(false);
            }
            let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL)?;
            let root = automation.ElementFromHandle(taskbar)?;
            // The chevron shares its ID with system status icons and its class with app icons.
            let id = automation.CreatePropertyCondition(
                UIA_AutomationIdPropertyId,
                &VARIANT::from("SystemTrayIcon"),
            )?;
            let class = automation.CreatePropertyCondition(
                UIA_ClassNamePropertyId,
                &VARIANT::from("SystemTray.NormalButton"),
            )?;
            let condition = automation.CreateAndCondition(&id, &class)?;
            for attempt in 0..3 {
                if attempt > 0 {
                    thread::sleep(Duration::from_millis(100));
                }
                let matches = root.FindAll(TreeScope_Descendants, &condition)?;
                if matches.Length()? != 1 {
                    continue;
                }
                let button = matches.GetElement(0)?;
                if button.CurrentIsOffscreen()?.as_bool() {
                    continue;
                }
                let pattern: IUIAutomationInvokePattern =
                    button.GetCurrentPatternAs(UIA_InvokePatternId)?;
                pattern.Invoke()?;
                return Ok(true);
            }
            Ok(false)
        }
    };
    invoke().unwrap_or(false)
}

fn query_audio_device_name() -> Option<String> {
    let _com = ComMtaGuard::enter();

    // SAFETY: Standard CoreAudio COM queries with RAII interfaces and `PROPVARIANT` drop.
    let core_audio_name = unsafe {
        let enumerator: Option<IMMDeviceEnumerator> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok();
        enumerator.and_then(|e| {
            let device = e.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            let store = device.OpenPropertyStore(STGM_READ).ok()?;
            let pv = store.GetValue(&PKEY_Device_FriendlyName).ok()?;
            let raw = pv.as_raw();
            if raw.Anonymous.Anonymous.vt == VT_LPWSTR.0 {
                let pwstr = raw.Anonymous.Anonymous.Anonymous.pwszVal;
                if !pwstr.is_null() {
                    let s = PCWSTR(pwstr).to_string().ok()?;
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
            None
        })
    };

    if core_audio_name.is_some() {
        return core_audio_name;
    }

    let mut caps = WAVEOUTCAPSW::default();
    // SAFETY: `WAVE_MAPPER` queries the default waveform-audio output device into `caps`.
    let res = unsafe {
        waveOutGetDevCapsW(
            WAVE_MAPPER as usize,
            &mut caps,
            size_of::<WAVEOUTCAPSW>() as u32,
        )
    };
    if res == 0 {
        let pname = caps.szPname;
        let name = from_wide_null(&pname);
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    None
}

// =============================================================================
// Fast Native Brightness (`\\.\LCD` `DeviceIoControl` + WMI/CIM fallback)
// =============================================================================

fn open_lcd_device(write: bool) -> Option<OwnedKernelHandle> {
    let path_wide: Vec<u16> = r"\\.\LCD\0".encode_utf16().collect();
    let access = if write {
        FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0
    } else {
        FILE_GENERIC_READ.0
    };
    // SAFETY: Opening the standard Windows LCD display backlight kernel device handle.
    let handle = unsafe {
        CreateFileW(
            PCWSTR(path_wide.as_ptr()),
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            HANDLE::default(),
        )
        .ok()?
    };
    if handle.is_invalid() || handle.0.is_null() {
        None
    } else {
        Some(OwnedKernelHandle(handle))
    }
}

fn query_brightness_lcd() -> Option<i32> {
    let handle = open_lcd_device(false).or_else(|| open_lcd_device(true))?;
    let mut db = DisplayBrightness::default();
    let mut bytes_returned: u32 = 0;

    // SAFETY: `handle` is a valid `\\.\LCD` handle and `db` has exact `DISPLAY_BRIGHTNESS` layout.
    let ok = unsafe {
        DeviceIoControl(
            handle.0,
            IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS,
            None,
            0,
            Some((&mut db as *mut DisplayBrightness).cast::<c_void>()),
            size_of::<DisplayBrightness>() as u32,
            Some(&mut bytes_returned),
            None,
        )
        .is_ok()
    };

    if !ok || (bytes_returned as usize) < size_of::<DisplayBrightness>() {
        return None;
    }

    let raw = if db.display_policy == 2 {
        i32::from(db.dc_brightness)
    } else {
        i32::from(db.ac_brightness)
    };
    Some(clamp_brightness(raw))
}

fn set_brightness_lcd(level: i32) -> bool {
    let Some(handle) = open_lcd_device(true) else {
        return false;
    };
    let clamped = clamp_brightness(level) as u8;
    let db = DisplayBrightness {
        display_policy: 3, // DISPLAYPOLICY_BOTH (AC + DC)
        ac_brightness: clamped,
        dc_brightness: clamped,
    };
    let mut bytes_returned: u32 = 0;

    // SAFETY: `handle` is a valid writable `\\.\LCD` handle and `db` matches `DISPLAY_BRIGHTNESS`.
    unsafe {
        DeviceIoControl(
            handle.0,
            IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS,
            Some((&db as *const DisplayBrightness).cast::<c_void>()),
            size_of::<DisplayBrightness>() as u32,
            None,
            0,
            Some(&mut bytes_returned),
            None,
        )
        .is_ok()
    }
}

fn query_brightness_wmi_fallback() -> Option<i32> {
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty CurrentBrightness)",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let parsed = text.trim().parse::<i32>().ok()?;
    Some(clamp_brightness(parsed))
}

fn set_brightness_wmi_fallback(level: i32) -> bool {
    let clamped = clamp_brightness(level);
    let script = format!(
        "$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1; if ($m) {{ Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{{ Timeout = [uint32]1; Brightness = [byte]{clamped} }} | Out-Null }}"
    );
    Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &script,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .status()
        .is_ok_and(|s| s.success())
}

fn query_brightness(shared: &Arc<SystemControlsShared>) -> (bool, i32) {
    let mut state = match shared.brightness.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };

    match state.backend {
        BrightnessBackend::Unsupported => (false, state.cached_level),
        BrightnessBackend::Lcd => {
            if let Some(level) = query_brightness_lcd() {
                state.cached_level = level;
                (true, level)
            } else if let Some(level) = query_brightness_wmi_fallback() {
                state.backend = BrightnessBackend::Wmi;
                state.cached_level = level;
                (true, level)
            } else {
                (false, state.cached_level)
            }
        }
        BrightnessBackend::Wmi => {
            if let Some(level) = query_brightness_wmi_fallback() {
                state.cached_level = level;
                (true, level)
            } else {
                state.backend = BrightnessBackend::Unsupported;
                (false, state.cached_level)
            }
        }
        BrightnessBackend::Unknown => {
            // Fast path first: `< 0.5ms` kernel `\\.\LCD` IOCTL
            if let Some(level) = query_brightness_lcd() {
                state.backend = BrightnessBackend::Lcd;
                state.cached_level = level;
                return (true, level);
            }
            // Fallback only if `\\.\LCD` is unavailable on this OEM driver
            if let Some(level) = query_brightness_wmi_fallback() {
                state.backend = BrightnessBackend::Wmi;
                state.cached_level = level;
                return (true, level);
            }
            state.backend = BrightnessBackend::Unsupported;
            (false, state.cached_level)
        }
    }
}

fn apply_brightness(shared: &Arc<SystemControlsShared>, level: i32) {
    let clamped = clamp_brightness(level);
    let mut state = match shared.brightness.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };

    if state.backend == BrightnessBackend::Unsupported {
        return;
    }

    if (state.backend == BrightnessBackend::Lcd || state.backend == BrightnessBackend::Unknown)
        && set_brightness_lcd(clamped)
    {
        state.backend = BrightnessBackend::Lcd;
        state.cached_level = clamped;
        return;
    }

    if set_brightness_wmi_fallback(clamped) {
        state.backend = BrightnessBackend::Wmi;
        state.cached_level = clamped;
    } else if state.backend == BrightnessBackend::Unknown {
        state.backend = BrightnessBackend::Unsupported;
    }
}

// =============================================================================
// Shell Shortcuts & URIs
// =============================================================================

fn send_win_shortcut(virtual_key: u8) {
    // SAFETY: Balanced synthetic Win+key press/release sequence.
    unsafe {
        keybd_event(VK_LWIN.0 as u8, 0, Default::default(), 0);
        keybd_event(virtual_key, 0, Default::default(), 0);
        keybd_event(virtual_key, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_LWIN.0 as u8, 0, KEYEVENTF_KEYUP, 0);
    }
}

fn try_start_uri(uri: &str) -> bool {
    let verb_wide: Vec<u16> = "open\0".encode_utf16().collect();
    let uri_wide: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: Both buffers are NUL-terminated UTF-16 alive for the synchronous call.
    let res = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(verb_wide.as_ptr()),
            PCWSTR(uri_wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    (res.0 as isize) > 32
}

fn from_wide_null(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brightness_clamps_to_zero_through_hundred() {
        assert_eq!(clamp_brightness(-50), 0);
        assert_eq!(clamp_brightness(0), 0);
        assert_eq!(clamp_brightness(42), 42);
        assert_eq!(clamp_brightness(100), 100);
        assert_eq!(clamp_brightness(250), 100);
    }

    #[test]
    fn ssid_decoder_handles_utf8_and_padding() {
        assert_eq!(
            decode_ssid_bytes(b"HCMUS-WiFi\0\0").as_deref(),
            Some("HCMUS-WiFi")
        );
        assert_eq!(
            decode_ssid_bytes("Cà Phê 5G".as_bytes()).as_deref(),
            Some("Cà Phê 5G")
        );
        assert_eq!(decode_ssid_bytes(b"\0\0   "), None);
        assert_eq!(decode_ssid_bytes(b""), None);
    }

    #[test]
    fn virtual_ethernet_filter_matches_expected_adapters() {
        assert!(is_virtual_ethernet_adapter("vEthernet (WSL)"));
        assert!(is_virtual_ethernet_adapter(
            "VMware Virtual Ethernet Adapter"
        ));
        assert!(is_virtual_ethernet_adapter("Hyper-V Virtual Ethernet"));
        assert!(!is_virtual_ethernet_adapter(
            "Realtek PCIe GbE Family Controller"
        ));
    }

    #[test]
    fn live_windows_system_status_smoke_test() {
        let controls = SystemControls::new_noop();
        let snap = controls.get_snapshot();
        assert!((0..=100).contains(&snap.wifi_signal));
        assert!((0..=100).contains(&snap.brightness));
        if snap.wifi_connected {
            assert!(snap.wifi_enabled);
        }
    }
}

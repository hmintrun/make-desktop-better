use crate::{clamp_finite, now_unix_ms, safe_round};
use liquid_core::{ProcessInfo, TelemetryState};
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::{
    FILETIME, NTSTATUS, STATUS_INFO_LENGTH_MISMATCH, STATUS_SUCCESS, UNICODE_STRING,
};
#[cfg(windows)]
use windows::Win32::NetworkManagement::IpHelper::{
    FreeMibTable, GetIfTable2, MIB_IF_ROW2, MIB_IF_TABLE2,
};
#[cfg(windows)]
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
#[cfg(windows)]
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhGetFormattedCounterValue, PdhOpenQueryW, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA,
    PDH_FMT_COUNTERVALUE, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_MORE_DATA,
};
#[cfg(windows)]
use windows::Win32::System::Power::{
    CallNtPowerInformation, GetSystemPowerStatus, ProcessorInformation, SYSTEM_POWER_STATUS,
};
#[cfg(windows)]
use windows::Win32::System::SystemInformation::{
    GetLogicalProcessorInformation, GlobalMemoryStatusEx, RelationProcessorCore, MEMORYSTATUSEX,
    SYSTEM_LOGICAL_PROCESSOR_INFORMATION,
};
#[cfg(windows)]
use windows::Win32::System::Threading::GetSystemTimes;
#[cfg(windows)]
use winreg::enums::HKEY_LOCAL_MACHINE;
#[cfg(windows)]
use winreg::RegKey;

const BYTES_PER_GB: f64 = 1024.0 * 1024.0 * 1024.0;
const BYTES_PER_MB: f64 = 1024.0 * 1024.0;
const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
const IF_TYPE_TUNNEL: u32 = 131;
const SYSTEM_PROCESS_INFORMATION_CLASS: u32 = 5;
const MAX_PROC_BUFFER_BYTES: usize = 64 * 1024 * 1024;
const DEFAULT_TOP_PROCESSES: usize = 8;

#[repr(C)]
#[derive(Debug, Default, Clone, Copy)]
struct ProcessorPowerInformation {
    number: u32,
    max_mhz: u32,
    current_mhz: u32,
    mhz_limit: u32,
    max_idle_state: u32,
    current_idle_state: u32,
}

#[cfg(windows)]
#[repr(C)]
struct NtSystemProcessInformation {
    next_entry_offset: u32,
    number_of_threads: u32,
    working_set_private_size: i64,
    hard_fault_count: u32,
    number_of_threads_high_watermark: u32,
    cycle_time: u64,
    create_time: i64,
    user_time: i64,
    kernel_time: i64,
    image_name: UNICODE_STRING,
    base_priority: i32,
    unique_process_id: usize,
    inherited_from_unique_process_id: usize,
    handle_count: u32,
    session_id: u32,
    unique_process_key: usize,
    peak_virtual_size: usize,
    virtual_size: usize,
    page_fault_count: u32,
    peak_working_set_size: usize,
    working_set_size: usize,
}

#[cfg(windows)]
#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(
        system_information_class: u32,
        system_information: *mut c_void,
        system_information_length: u32,
        return_length: *mut u32,
    ) -> NTSTATUS;
}

#[derive(Debug, Clone)]
struct RawProcessSample<Name> {
    pub pid: u32,
    pub name: Name,
    pub cpu_time_100ns: u64,
    pub working_set_bytes: u64,
}

#[derive(Debug, Clone, Copy)]
struct NicCounterSample {
    in_octets: u64,
    out_octets: u64,
}

#[cfg(windows)]
struct PdhQueryHandle(isize);

#[cfg(windows)]
impl Drop for PdhQueryHandle {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: `self.0` was obtained from `PdhOpenQueryW` and is closed exactly once on drop.
            let _ = unsafe { PdhCloseQuery(self.0) };
        }
    }
}

#[cfg(windows)]
#[derive(Clone, Copy)]
struct PdhCounterHandle(isize);

#[cfg(windows)]
struct CpuPdhQuery {
    query: PdhQueryHandle,
    actual_freq: Option<PdhCounterHandle>,
    perf_pct: Option<PdhCounterHandle>,
}

#[cfg(windows)]
struct GpuPdhQuery {
    query: PdhQueryHandle,
    engine_util: Option<PdhCounterHandle>,
    mem_dedicated: Option<PdhCounterHandle>,
    mem_shared: Option<PdhCounterHandle>,
    array_buf: Vec<u64>,
}

#[cfg(windows)]
struct MibTableGuard(*mut MIB_IF_TABLE2);

#[cfg(windows)]
impl Drop for MibTableGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was allocated by `GetIfTable2` and must be freed via `FreeMibTable`.
            unsafe {
                FreeMibTable(self.0.cast::<c_void>());
            }
        }
    }
}

pub struct TelemetryCollector {
    cpu_name: String,
    cpu_cores: u32,
    cpu_threads: u32,
    reg_mhz: u32,
    nominal_mhz: u32,
    gpu_name: String,

    prev_system_times: Option<(u64, u64, u64)>,
    prev_nic_samples: HashMap<u64, NicCounterSample>,
    prev_nic_time: Option<Instant>,

    prev_proc_samples: HashMap<u32, u64>,
    prev_proc_time: Option<Instant>,
    proc_query_buf: Vec<u64>,

    #[cfg(windows)]
    cpu_pdh: Option<CpuPdhQuery>,
    #[cfg(windows)]
    gpu_pdh: Option<GpuPdhQuery>,
}

impl Default for TelemetryCollector {
    fn default() -> Self {
        Self::new()
    }
}

impl TelemetryCollector {
    pub fn new() -> Self {
        let cpu_threads = std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(1)
            .max(1);
        let cpu_name = read_cpu_name();
        let cpu_cores = read_physical_core_count(cpu_threads);
        let reg_mhz = read_registry_mhz();
        let nominal_mhz = read_nominal_max_mhz(cpu_threads, reg_mhz);
        let gpu_name = read_primary_gpu_name();

        Self {
            cpu_name,
            cpu_cores,
            cpu_threads,
            reg_mhz,
            nominal_mhz,
            gpu_name,
            prev_system_times: None,
            prev_nic_samples: HashMap::new(),
            prev_nic_time: None,
            prev_proc_samples: HashMap::new(),
            prev_proc_time: None,
            proc_query_buf: Vec::new(),
            #[cfg(windows)]
            cpu_pdh: None,
            #[cfg(windows)]
            gpu_pdh: None,
        }
    }

    pub fn prime(&mut self) {
        self.prev_system_times = read_system_times();
        #[cfg(windows)]
        {
            if self.cpu_pdh.is_none() {
                self.cpu_pdh = init_cpu_pdh();
            }
            if let Some(ref pdh) = self.cpu_pdh {
                // SAFETY: `pdh.query.0` is a valid open PDH query handle.
                let _ = unsafe { PdhCollectQueryData(pdh.query.0) };
            }

            if self.gpu_pdh.is_none() {
                self.gpu_pdh = init_gpu_pdh();
            }
            if let Some(ref pdh) = self.gpu_pdh {
                // SAFETY: `pdh.query.0` is a valid open PDH query handle.
                let _ = unsafe { PdhCollectQueryData(pdh.query.0) };
            }
        }

        let _ = self.sample_network();
    }

    pub fn collect(&mut self) -> TelemetryState {
        let cpu_percent = self.sample_cpu_percent();
        let cpu_clock_ghz = self.read_cpu_clock_ghz();
        let (ram_used_gb, ram_total_gb, ram_percent) = read_memory_stats();
        let (gpu_percent, gpu_decode_percent, gpu_mem_used_gb) = self.sample_gpu();
        let (net_name, net_rx_bps, net_tx_bps) = self.sample_network();
        let (battery_percent, battery_charging, battery_ac_online, battery_life_sec) =
            read_battery_status();

        TelemetryState {
            cpu_name: self.cpu_name.clone(),
            cpu_cores: self.cpu_cores,
            cpu_threads: self.cpu_threads,
            cpu_percent: safe_round(cpu_percent, 1),
            cpu_clock_ghz: safe_round(cpu_clock_ghz, 2),
            ram_used_gb: safe_round(ram_used_gb, 1),
            ram_total_gb: safe_round(ram_total_gb, 1),
            ram_percent: safe_round(ram_percent, 1),
            gpu_name: self.gpu_name.clone(),
            gpu_percent: safe_round(gpu_percent, 1),
            gpu_decode_percent: safe_round(gpu_decode_percent, 1),
            gpu_mem_used_gb: safe_round(gpu_mem_used_gb, 2),
            net_name,
            net_rx_bps: safe_round(net_rx_bps, 0),
            net_tx_bps: safe_round(net_tx_bps, 0),
            battery_percent: safe_round(battery_percent, 0),
            battery_charging,
            battery_ac_online,
            battery_life_sec,
            timestamp: now_unix_ms(),
        }
    }

    pub fn get_top_processes(&mut self, count: usize) -> Vec<ProcessInfo> {
        if count == 0 {
            return Vec::new();
        }
        if self.prev_proc_time.is_none() {
            self.prime_process_samples();
            thread::sleep(Duration::from_millis(180));
        }

        let now = Instant::now();
        let elapsed_ms = self
            .prev_proc_time
            .map(|t| now.saturating_duration_since(t).as_secs_f64() * 1000.0)
            .unwrap_or(0.0);

        let current_snapshot = Self::query_process_snapshot(&mut self.proc_query_buf);
        let result = compute_top_processes_from_snapshots(
            &self.prev_proc_samples,
            &current_snapshot,
            elapsed_ms,
            self.cpu_threads,
            count,
            |name| normalize_process_name(&String::from_utf16_lossy(name)),
        );

        self.prev_proc_samples.clear();
        for proc_sample in &current_snapshot {
            self.prev_proc_samples
                .insert(proc_sample.pid, proc_sample.cpu_time_100ns);
        }
        self.prev_proc_time = Some(now);

        result
    }

    fn prime_process_samples(&mut self) {
        let snapshot = Self::query_process_snapshot(&mut self.proc_query_buf);
        self.prev_proc_samples.clear();
        for proc_sample in snapshot {
            self.prev_proc_samples
                .insert(proc_sample.pid, proc_sample.cpu_time_100ns);
        }
        self.prev_proc_time = Some(Instant::now());
    }

    fn sample_cpu_percent(&mut self) -> f64 {
        let Some(curr) = read_system_times() else {
            return 0.0;
        };
        let pct = match self.prev_system_times {
            Some(prev) => compute_cpu_percent_from_times(prev, curr),
            None => 0.0,
        };
        self.prev_system_times = Some(curr);
        pct
    }

    fn read_cpu_clock_ghz(&mut self) -> f64 {
        #[cfg(windows)]
        {
            if self.cpu_pdh.is_none() {
                self.cpu_pdh = init_cpu_pdh();
                if let Some(ref pdh) = self.cpu_pdh {
                    // SAFETY: `pdh.query.0` is a valid open PDH query handle.
                    let _ = unsafe { PdhCollectQueryData(pdh.query.0) };
                }
            }
            if let Some(ref pdh) = self.cpu_pdh {
                // SAFETY: `pdh.query.0` is a valid open PDH query handle.
                if unsafe { PdhCollectQueryData(pdh.query.0) } == 0 {
                    if let Some(counter) = pdh.actual_freq {
                        if let Some(actual_mhz) = read_pdh_double(counter.0) {
                            if actual_mhz > 100.0 && actual_mhz < 10_000.0 {
                                return actual_mhz / 1000.0;
                            }
                        }
                    }
                    if let Some(counter) = pdh.perf_pct {
                        if self.nominal_mhz > 0 {
                            if let Some(perf_pct) = read_pdh_double(counter.0) {
                                if perf_pct > 0.0 {
                                    let base_mhz = if perf_pct > 150.0 {
                                        f64::from(self.nominal_mhz)
                                    } else {
                                        f64::from(self.reg_mhz)
                                    };
                                    let est_mhz = base_mhz * (perf_pct / 100.0);
                                    if est_mhz > 100.0 && est_mhz < 10_000.0 {
                                        return est_mhz / 1000.0;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if self.reg_mhz > 0 {
            f64::from(self.reg_mhz) / 1000.0
        } else {
            0.0
        }
    }

    fn sample_gpu(&mut self) -> (f64, f64, f64) {
        #[cfg(windows)]
        {
            if self.gpu_pdh.is_none() {
                self.gpu_pdh = init_gpu_pdh();
                if let Some(ref pdh) = self.gpu_pdh {
                    // SAFETY: `pdh.query.0` is a valid open PDH query handle.
                    let _ = unsafe { PdhCollectQueryData(pdh.query.0) };
                }
            }

            let Some(ref mut pdh) = self.gpu_pdh else {
                return (0.0, 0.0, 0.0);
            };

            // SAFETY: `pdh.query.0` is a valid open PDH query handle.
            if unsafe { PdhCollectQueryData(pdh.query.0) } != 0 {
                return (0.0, 0.0, 0.0);
            }

            let mut gpu_3d = 0.0;
            let mut gpu_decode = 0.0;
            if let Some(counter) = pdh.engine_util {
                visit_pdh_double_array(counter.0, &mut pdh.array_buf, |name, val| {
                    if contains_wide_ascii(name, b"engtype_3d") {
                        gpu_3d += val;
                    } else if contains_wide_ascii(name, b"engtype_videodecode") {
                        gpu_decode += val;
                    }
                });
            }

            let mut total_mem_bytes = 0.0;
            if let Some(counter) = pdh.mem_shared {
                visit_pdh_double_array(counter.0, &mut pdh.array_buf, |_name, val| {
                    total_mem_bytes += val;
                });
            }
            if let Some(counter) = pdh.mem_dedicated {
                visit_pdh_double_array(counter.0, &mut pdh.array_buf, |_name, val| {
                    total_mem_bytes += val;
                });
            }

            (
                clamp_finite(gpu_3d, 0.0, 100.0),
                clamp_finite(gpu_decode, 0.0, 100.0),
                (total_mem_bytes / BYTES_PER_GB).max(0.0),
            )
        }
        #[cfg(not(windows))]
        {
            (0.0, 0.0, 0.0)
        }
    }

    fn sample_network(&mut self) -> (String, f64, f64) {
        #[cfg(windows)]
        {
            let mut table_ptr: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
            // SAFETY: `table_ptr` is a valid out-pointer; on success it is freed by `MibTableGuard`.
            let err = unsafe { GetIfTable2(&mut table_ptr) };
            if err.0 != 0 || table_ptr.is_null() {
                return ("Network".to_string(), 0.0, 0.0);
            }
            let _guard = MibTableGuard(table_ptr);

            let now = Instant::now();
            let elapsed_sec = self
                .prev_nic_time
                .map(|t| now.saturating_duration_since(t).as_secs_f64())
                .unwrap_or(0.0);

            // SAFETY: `table_ptr` is non-null and points to a valid `MIB_IF_TABLE2` allocated by
            // `GetIfTable2`. Its flexible array `Table` contains `NumEntries` initialized rows.
            let rows: &[MIB_IF_ROW2] = unsafe {
                let count = (*table_ptr).NumEntries as usize;
                let first = std::ptr::addr_of!((*table_ptr).Table) as *const MIB_IF_ROW2;
                std::slice::from_raw_parts(first, count)
            };

            let mut next_samples = HashMap::with_capacity(rows.len());
            let mut total_rx = 0.0;
            let mut total_tx = 0.0;
            let mut candidates: Vec<NicCandidate> = Vec::with_capacity(rows.len());

            for row in rows {
                let flags = row.InterfaceAndOperStatusFlags._bitfield;
                let is_hardware = (flags & 0x01) != 0;
                let is_filter = (flags & 0x02) != 0;
                let not_media_connected = (flags & 0x10) != 0;
                if is_filter || row.Type == IF_TYPE_SOFTWARE_LOOPBACK {
                    continue;
                }

                let desc = decode_utf16_nul_terminated(&row.Description);
                let alias = decode_utf16_nul_terminated(&row.Alias);
                let name = if !desc.is_empty() {
                    desc
                } else if !alias.is_empty() {
                    alias
                } else {
                    "Network".to_string()
                };

                if is_excluded_nic(&name) {
                    continue;
                }

                let is_tunnel = row.Type == IF_TYPE_TUNNEL;
                let is_up = row.OperStatus == IfOperStatusUp && !not_media_connected && !is_tunnel;

                let mut combined_bps = 0.0;
                if is_up && is_hardware {
                    // SAFETY: `InterfaceLuid` is a C union whose `Value` field is a `u64` covering
                    // the entire 64-bit LUID representation.
                    let luid = unsafe { row.InterfaceLuid.Value };
                    let curr = NicCounterSample {
                        in_octets: row.InOctets,
                        out_octets: row.OutOctets,
                    };
                    next_samples.insert(luid, curr);

                    if elapsed_sec > 0.05 {
                        if let Some(prev) = self.prev_nic_samples.get(&luid) {
                            let rx =
                                curr.in_octets.saturating_sub(prev.in_octets) as f64 / elapsed_sec;
                            let tx = curr.out_octets.saturating_sub(prev.out_octets) as f64
                                / elapsed_sec;
                            let rx = if rx.is_finite() && rx > 0.0 { rx } else { 0.0 };
                            let tx = if tx.is_finite() && tx > 0.0 { tx } else { 0.0 };
                            total_rx += rx;
                            total_tx += tx;
                            combined_bps = rx + tx;
                        }
                    }
                }

                candidates.push(NicCandidate {
                    name,
                    is_hardware,
                    is_up,
                    combined_bps,
                });
            }

            self.prev_nic_samples = next_samples;
            self.prev_nic_time = Some(now);

            let chosen = select_preferred_nic_name(&candidates);
            (sanitize_nic_name(&chosen), total_rx, total_tx)
        }
        #[cfg(not(windows))]
        {
            ("Network".to_string(), 0.0, 0.0)
        }
    }

    fn query_process_snapshot(buf: &mut Vec<u64>) -> Vec<RawProcessSample<&[u16]>> {
        #[cfg(windows)]
        {
            if buf.is_empty() {
                buf.resize(256 * 1024 / size_of::<u64>(), 0);
            }

            let valid_len = loop {
                let buf_len = buf.len() * size_of::<u64>();
                let mut return_len = 0;
                // SAFETY: The u64 backing store is aligned and writable for buf_len bytes.
                let status = unsafe {
                    NtQuerySystemInformation(
                        SYSTEM_PROCESS_INFORMATION_CLASS,
                        buf.as_mut_ptr().cast::<c_void>(),
                        buf_len as u32,
                        &mut return_len,
                    )
                };

                if status == STATUS_SUCCESS {
                    break (return_len as usize).min(buf_len);
                }
                if status != STATUS_INFO_LENGTH_MISMATCH {
                    return Vec::new();
                }
                let needed = (return_len as usize)
                    .max(buf_len * 2)
                    .saturating_add(64 * 1024);
                if needed > MAX_PROC_BUFFER_BYTES {
                    return Vec::new();
                }
                buf.resize(needed.div_ceil(size_of::<u64>()), 0);
            };
            // SAFETY: The kernel filled at most valid_len bytes of the initialized allocation.
            let bytes = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), valid_len) };

            let mut results = Vec::with_capacity(256);
            let mut offset = 0usize;
            let entry_size = size_of::<NtSystemProcessInformation>();

            while offset.saturating_add(entry_size) <= valid_len {
                // SAFETY: We verified `offset + size_of::<NtSystemProcessInformation>() <= valid_len`,
                // and `read_unaligned` safely handles any buffer alignment.
                let info = unsafe {
                    bytes
                        .as_ptr()
                        .add(offset)
                        .cast::<NtSystemProcessInformation>()
                        .read_unaligned()
                };

                let pid = info.unique_process_id as u32;
                if pid > 0 {
                    let name = process_name_slice(bytes, &info.image_name).unwrap_or_default();
                    let cpu_100ns = (info.user_time.max(0) as u64)
                        .saturating_add(info.kernel_time.max(0) as u64);
                    results.push(RawProcessSample {
                        pid,
                        name,
                        cpu_time_100ns: cpu_100ns,
                        working_set_bytes: info.working_set_size as u64,
                    });
                }

                if info.next_entry_offset == 0 {
                    break;
                }
                let next = offset.saturating_add(info.next_entry_offset as usize);
                if next < offset + entry_size {
                    break;
                }
                offset = next;
            }

            results
        }
        #[cfg(not(windows))]
        {
            let _ = buf;
            Vec::new()
        }
    }
}

pub(crate) fn compute_cpu_percent_from_times(prev: (u64, u64, u64), curr: (u64, u64, u64)) -> f64 {
    let idle_delta = curr.0.saturating_sub(prev.0);
    let kernel_delta = curr.1.saturating_sub(prev.1);
    let user_delta = curr.2.saturating_sub(prev.2);
    let total_delta = kernel_delta.saturating_add(user_delta);
    if total_delta == 0 {
        return 0.0;
    }
    let busy_delta = total_delta.saturating_sub(idle_delta);
    clamp_finite((busy_delta as f64 / total_delta as f64) * 100.0, 0.0, 100.0)
}

fn compute_top_processes_from_snapshots<Name>(
    prev_samples: &HashMap<u32, u64>,
    current: &[RawProcessSample<Name>],
    elapsed_ms: f64,
    cpu_threads: u32,
    count: usize,
    decode_name: impl Fn(&Name) -> String,
) -> Vec<ProcessInfo> {
    let threads = f64::from(cpu_threads.max(1));
    let mut items = Vec::with_capacity(current.len());

    for proc_item in current {
        let mut cpu_pct = 0.0;
        if elapsed_ms > 20.0 {
            if let Some(&prev_100ns) = prev_samples.get(&proc_item.pid) {
                let delta_100ns = proc_item.cpu_time_100ns.saturating_sub(prev_100ns);
                if delta_100ns > 0 {
                    let delta_cpu_ms = delta_100ns as f64 / 10_000.0;
                    cpu_pct =
                        clamp_finite((delta_cpu_ms / (elapsed_ms * threads)) * 100.0, 0.0, 100.0);
                }
            }
        }

        items.push((
            proc_item,
            safe_round(cpu_pct, 1),
            safe_round(proc_item.working_set_bytes as f64 / BYTES_PER_MB, 1),
        ));
    }

    let compare = |a: &(&RawProcessSample<Name>, f64, f64),
                   b: &(&RawProcessSample<Name>, f64, f64)| {
        b.1.total_cmp(&a.1)
            .then_with(|| b.2.total_cmp(&a.2))
            .then_with(|| a.0.pid.cmp(&b.0.pid))
    };
    if count < items.len() {
        items.select_nth_unstable_by(count, compare);
        items.truncate(count);
    }
    items.sort_unstable_by(compare);
    items
        .into_iter()
        .map(|(sample, cpu_percent, ram_mb)| ProcessInfo {
            pid: sample.pid,
            name: decode_name(&sample.name),
            cpu_percent,
            ram_mb,
        })
        .collect()
}

#[derive(Debug, Clone)]
pub(crate) struct NicCandidate {
    pub name: String,
    pub is_hardware: bool,
    pub is_up: bool,
    pub combined_bps: f64,
}

pub(crate) fn sanitize_nic_name(name: &str) -> String {
    name.replace('[', "(").replace(']', ")")
}

pub(crate) fn is_excluded_nic(name: &str) -> bool {
    if name.trim().is_empty() {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    lower.contains("loopback")
        || lower.contains("isatap")
        || lower.contains("teredo")
        || lower.contains("wan miniport")
        || lower.contains("virtual")
        || lower.contains("wi-fi direct")
        || lower.contains("pseudo-interface")
        || lower.contains("kernel debug")
}

pub(crate) fn is_secondary_nic(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("bluetooth device (personal area network)")
}

pub(crate) fn select_preferred_nic_name(candidates: &[NicCandidate]) -> String {
    // 1. Busiest active physical primary NIC carrying traffic
    let mut best_hw_primary: Option<(&str, f64)> = None;
    let mut best_hw_secondary: Option<(&str, f64)> = None;
    let mut first_up_hw_primary: Option<&str> = None;
    let mut first_up_hw_secondary: Option<&str> = None;
    let mut first_up_any: Option<&str> = None;
    let mut first_hw_any: Option<&str> = None;
    let mut first_any: Option<&str> = None;

    for c in candidates {
        if is_excluded_nic(&c.name) {
            continue;
        }
        let secondary = is_secondary_nic(&c.name);

        if first_any.is_none() {
            first_any = Some(c.name.as_str());
        }
        if c.is_hardware && !secondary && first_hw_any.is_none() {
            first_hw_any = Some(c.name.as_str());
        }

        if !c.is_up {
            continue;
        }

        if first_up_any.is_none() {
            first_up_any = Some(c.name.as_str());
        }

        if c.is_hardware {
            if !secondary {
                if first_up_hw_primary.is_none() {
                    first_up_hw_primary = Some(c.name.as_str());
                }
                if c.combined_bps > 0.0
                    && best_hw_primary.is_none_or(|(_, bps)| c.combined_bps > bps)
                {
                    best_hw_primary = Some((c.name.as_str(), c.combined_bps));
                }
            } else {
                if first_up_hw_secondary.is_none() {
                    first_up_hw_secondary = Some(c.name.as_str());
                }
                if c.combined_bps > 0.0
                    && best_hw_secondary.is_none_or(|(_, bps)| c.combined_bps > bps)
                {
                    best_hw_secondary = Some((c.name.as_str(), c.combined_bps));
                }
            }
        }
    }

    best_hw_primary
        .map(|(n, _)| n)
        .or(first_up_hw_primary)
        .or_else(|| best_hw_secondary.map(|(n, _)| n))
        .or(first_up_hw_secondary)
        .or(first_up_any)
        .or(first_hw_any)
        .or(first_any)
        .unwrap_or("Network")
        .to_string()
}

pub(crate) fn normalize_process_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() > 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case(".exe") {
        trimmed[..trimmed.len() - 4].to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(windows)]
fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((u64::from(ft.dwHighDateTime)) << 32) | u64::from(ft.dwLowDateTime)
}

#[cfg(windows)]
fn read_system_times() -> Option<(u64, u64, u64)> {
    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    // SAFETY: `idle`, `kernel`, and `user` are valid writable out-pointers to `FILETIME`.
    let ok = unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) };
    if ok.is_ok() {
        Some((
            filetime_to_u64(idle),
            filetime_to_u64(kernel),
            filetime_to_u64(user),
        ))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn read_system_times() -> Option<(u64, u64, u64)> {
    None
}

#[cfg(windows)]
fn read_memory_stats() -> (f64, f64, f64) {
    let mut mem = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `mem` has `dwLength` initialized to `size_of::<MEMORYSTATUSEX>()` as required by Win32.
    if unsafe { GlobalMemoryStatusEx(&mut mem) }.is_ok() && mem.ullTotalPhys > 0 {
        let total = mem.ullTotalPhys as f64 / BYTES_PER_GB;
        let avail = mem.ullAvailPhys as f64 / BYTES_PER_GB;
        let used = (total - avail).max(0.0);
        let pct = clamp_finite((used / total) * 100.0, 0.0, 100.0);
        (used, total, pct)
    } else {
        (0.0, 0.0, 0.0)
    }
}

#[cfg(not(windows))]
fn read_memory_stats() -> (f64, f64, f64) {
    (0.0, 0.0, 0.0)
}

#[cfg(windows)]
fn read_battery_status() -> (f64, bool, bool, i64) {
    let mut pwr = SYSTEM_POWER_STATUS::default();
    // SAFETY: `pwr` is a valid writable `SYSTEM_POWER_STATUS` struct.
    if unsafe { GetSystemPowerStatus(&mut pwr) }.is_ok() {
        decode_battery_status(pwr)
    } else {
        (-1.0, false, true, -1)
    }
}

#[cfg(windows)]
fn decode_battery_status(pwr: SYSTEM_POWER_STATUS) -> (f64, bool, bool, i64) {
    if pwr.BatteryFlag == 255 || (pwr.BatteryFlag & 128) != 0 {
        return (-1.0, false, true, -1);
    }
    let ac_online = pwr.ACLineStatus != 0;
    let pct = if pwr.BatteryLifePercent <= 100 {
        f64::from(pwr.BatteryLifePercent)
    } else {
        100.0
    };
    let charging = (pwr.BatteryFlag & 8) != 0;
    let life_sec = if pwr.BatteryLifeTime == u32::MAX {
        -1
    } else {
        i64::from(pwr.BatteryLifeTime)
    };
    (pct, charging, ac_online, life_sec)
}

#[cfg(not(windows))]
fn read_battery_status() -> (f64, bool, bool, i64) {
    (-1.0, false, true, -1)
}

#[cfg(windows)]
fn read_cpu_name() -> String {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    hklm.open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .and_then(|k| k.get_value::<String, _>("ProcessorNameString"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Unknown CPU".to_string())
}

#[cfg(not(windows))]
fn read_cpu_name() -> String {
    "Unknown CPU".to_string()
}

#[cfg(windows)]
fn read_registry_mhz() -> u32 {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    hklm.open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .and_then(|k| k.get_value::<u32, _>("~MHz"))
        .unwrap_or(2000)
}

#[cfg(not(windows))]
fn read_registry_mhz() -> u32 {
    2000
}

#[cfg(windows)]
fn read_nominal_max_mhz(cpu_threads: u32, fallback_mhz: u32) -> u32 {
    let count = cpu_threads.max(1) as usize;
    let mut infos = vec![ProcessorPowerInformation::default(); count];
    let byte_len = (count * size_of::<ProcessorPowerInformation>()) as u32;
    // SAFETY: `infos` has length `count * size_of::<ProcessorPowerInformation>()` bytes, which
    // matches `byte_len` for `CallNtPowerInformation(ProcessorInformation, ...)`.
    let status = unsafe {
        CallNtPowerInformation(
            ProcessorInformation,
            None,
            0,
            Some(infos.as_mut_ptr().cast::<c_void>()),
            byte_len,
        )
    };
    if status == STATUS_SUCCESS {
        if let Some(first) = infos.first() {
            if first.max_mhz > 0 {
                return first.max_mhz;
            }
        }
    }
    fallback_mhz
}

#[cfg(not(windows))]
fn read_nominal_max_mhz(_cpu_threads: u32, fallback_mhz: u32) -> u32 {
    fallback_mhz
}

#[cfg(windows)]
fn read_physical_core_count(fallback: u32) -> u32 {
    let mut byte_len: u32 = 0;
    // SAFETY: Calling with `None` queries the required buffer size into `byte_len`.
    let _ = unsafe { GetLogicalProcessorInformation(None, &mut byte_len) };
    let struct_size = size_of::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION>();
    if byte_len == 0 || struct_size == 0 {
        return fallback;
    }

    let count = (byte_len as usize).div_ceil(struct_size);
    let mut buffer = vec![
        // SAFETY: `SYSTEM_LOGICAL_PROCESSOR_INFORMATION` is a plain Win32 C struct where all-zero
        // is a valid initial state before OS write.
        unsafe { zeroed::<SYSTEM_LOGICAL_PROCESSOR_INFORMATION>() };
        count
    ];
    let mut actual_len = (count * struct_size) as u32;
    // SAFETY: `buffer` has space for `actual_len` bytes of `SYSTEM_LOGICAL_PROCESSOR_INFORMATION`.
    if unsafe { GetLogicalProcessorInformation(Some(buffer.as_mut_ptr()), &mut actual_len) }
        .is_err()
    {
        return fallback;
    }

    let entries = (actual_len as usize) / struct_size;
    let cores = buffer
        .iter()
        .take(entries)
        .filter(|entry| entry.Relationship == RelationProcessorCore)
        .count() as u32;

    if cores > 0 {
        cores
    } else {
        fallback
    }
}

#[cfg(not(windows))]
fn read_physical_core_count(fallback: u32) -> u32 {
    fallback
}

#[cfg(windows)]
fn read_primary_gpu_name() -> String {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(class_key) = hklm.open_subkey(
        r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}",
    ) else {
        return "Integrated Graphics".to_string();
    };

    let mut preferred_fallback: Option<String> = None;
    let mut any_fallback: Option<String> = None;

    let mut subkeys: Vec<String> = class_key
        .enum_keys()
        .flatten()
        .filter(|sub| sub.len() == 4)
        .collect();
    subkeys.sort();

    for sub in subkeys {
        let Ok(dev_key) = class_key.open_subkey(&sub) else {
            continue;
        };
        let Ok(desc_raw) = dev_key.get_value::<String, _>("DriverDesc") else {
            continue;
        };
        let desc = desc_raw.trim().to_string();
        if desc.is_empty() {
            continue;
        }
        let match_id = dev_key
            .get_value::<String, _>("MatchingDeviceId")
            .unwrap_or_default();
        let desc_lower = desc.to_ascii_lowercase();
        let match_lower = match_id.to_ascii_lowercase();

        let is_virtual = desc_lower.contains("virtual")
            || desc_lower.contains("basic display")
            || desc_lower.contains("basic render")
            || desc_lower.contains("mumu")
            || desc_lower.contains("remote")
            || match_lower.starts_with("root\\");

        if !is_virtual && match_lower.starts_with("pci\\") {
            return desc;
        }
        if !is_virtual && preferred_fallback.is_none() {
            preferred_fallback = Some(desc);
        } else if any_fallback.is_none() {
            any_fallback = Some(desc);
        }
    }

    preferred_fallback
        .or(any_fallback)
        .unwrap_or_else(|| "Integrated Graphics".to_string())
}

#[cfg(not(windows))]
fn read_primary_gpu_name() -> String {
    "Integrated Graphics".to_string()
}

#[cfg(windows)]
fn to_wide_nul(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn decode_utf16_nul_terminated(slice: &[u16]) -> String {
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    String::from_utf16_lossy(&slice[..end]).trim().to_string()
}

#[cfg(windows)]
fn process_name_slice<'a>(bytes: &'a [u8], name: &UNICODE_STRING) -> Option<&'a [u16]> {
    let address = name.Buffer.0 as usize;
    let length = usize::from(name.Length);
    let offset = address.checked_sub(bytes.as_ptr() as usize)?;
    let end = offset.checked_add(length)?;
    if !address.is_multiple_of(size_of::<u16>())
        || !length.is_multiple_of(size_of::<u16>())
        || name.Length > name.MaximumLength
    {
        return None;
    }
    let region = bytes.get(offset..end)?;
    // SAFETY: The range is inside bytes and both the address and length are aligned for u16.
    Some(unsafe {
        std::slice::from_raw_parts(region.as_ptr().cast::<u16>(), length / size_of::<u16>())
    })
}

#[cfg(windows)]
fn contains_wide_ascii(name: &[u16], needle: &[u8]) -> bool {
    name.windows(needle.len()).any(|window| {
        window.iter().zip(needle).all(|(&wide, ascii)| {
            u8::try_from(wide).is_ok_and(|byte| byte.eq_ignore_ascii_case(ascii))
        })
    })
}

#[cfg(windows)]
fn pdh_add_counter(query: isize, path: &str) -> Option<PdhCounterHandle> {
    let wide = to_wide_nul(path);
    let mut counter: isize = 0;
    // SAFETY: `query` is a valid open PDH query handle and `wide` is null-terminated UTF-16.
    let status = unsafe { PdhAddEnglishCounterW(query, PCWSTR(wide.as_ptr()), 0, &mut counter) };
    if status == 0 {
        Some(PdhCounterHandle(counter))
    } else {
        None
    }
}

#[cfg(windows)]
fn init_cpu_pdh() -> Option<CpuPdhQuery> {
    let mut query: isize = 0;
    // SAFETY: `query` is a valid out-pointer for `PdhOpenQueryW`.
    if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
        return None;
    }
    let handle = PdhQueryHandle(query);
    let actual_freq = pdh_add_counter(handle.0, r"\Processor Information(_Total)\Actual Frequency");
    let perf_pct = pdh_add_counter(
        handle.0,
        r"\Processor Information(_Total)\% Processor Performance",
    );
    if actual_freq.is_none() && perf_pct.is_none() {
        return None;
    }
    Some(CpuPdhQuery {
        query: handle,
        actual_freq,
        perf_pct,
    })
}

#[cfg(windows)]
fn init_gpu_pdh() -> Option<GpuPdhQuery> {
    let mut query: isize = 0;
    // SAFETY: `query` is a valid out-pointer for `PdhOpenQueryW`.
    if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
        return None;
    }
    let handle = PdhQueryHandle(query);
    let engine_util = pdh_add_counter(handle.0, r"\GPU Engine(*)\Utilization Percentage");
    let mem_dedicated = pdh_add_counter(handle.0, r"\GPU Adapter Memory(*)\Dedicated Usage");
    let mem_shared = pdh_add_counter(handle.0, r"\GPU Adapter Memory(*)\Shared Usage");
    if engine_util.is_none() && mem_dedicated.is_none() && mem_shared.is_none() {
        return None;
    }
    Some(GpuPdhQuery {
        query: handle,
        engine_util,
        mem_dedicated,
        mem_shared,
        array_buf: Vec::new(),
    })
}

#[cfg(windows)]
fn read_pdh_double(counter: isize) -> Option<f64> {
    let mut value = PDH_FMT_COUNTERVALUE::default();
    // SAFETY: `counter` is a valid PDH counter handle and `value` is a valid out-pointer.
    let status = unsafe { PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, None, &mut value) };
    if status != 0 {
        return None;
    }
    if value.CStatus != PDH_CSTATUS_VALID_DATA && value.CStatus != PDH_CSTATUS_NEW_DATA {
        return None;
    }
    // SAFETY: `PDH_FMT_DOUBLE` was requested so `Anonymous.doubleValue` is the active union field.
    let v = unsafe { value.Anonymous.doubleValue };
    if v.is_finite() {
        Some(v)
    } else {
        None
    }
}

#[cfg(windows)]
fn visit_pdh_double_array<F>(counter: isize, buf: &mut Vec<u64>, mut visitor: F)
where
    F: FnMut(&[u16], f64),
{
    let mut buf_size: u32 = 0;
    let mut item_count: u32 = 0;
    // SAFETY: Passing `None` queries the required buffer size for `PdhGetFormattedCounterArrayW`.
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            PDH_FMT_DOUBLE,
            &mut buf_size,
            &mut item_count,
            None,
        )
    };
    if status != PDH_MORE_DATA || buf_size == 0 {
        return;
    }

    let needed = (buf_size as usize).div_ceil(size_of::<u64>());
    if buf.len() < needed {
        buf.resize(needed, 0);
    }

    let byte_capacity = buf.len() * size_of::<u64>();
    let mut actual_size = byte_capacity as u32;
    item_count = 0;
    // SAFETY: The u64 allocation is writable and aligned for PDH counter items.
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            PDH_FMT_DOUBLE,
            &mut actual_size,
            &mut item_count,
            Some(buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>()),
        )
    };
    if status != 0 || item_count == 0 || actual_size as usize > byte_capacity {
        return;
    }

    let max_items = (actual_size as usize) / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>();
    let count = (item_count as usize).min(max_items);

    for idx in 0..count {
        // SAFETY: `idx < count <= max_items`, so the item pointer lies inside `buf`.
        let item = unsafe {
            buf.as_ptr()
                .cast::<PDH_FMT_COUNTERVALUE_ITEM_W>()
                .add(idx)
                .read_unaligned()
        };
        if item.FmtValue.CStatus != PDH_CSTATUS_VALID_DATA
            && item.FmtValue.CStatus != PDH_CSTATUS_NEW_DATA
        {
            continue;
        }
        // SAFETY: PDH_FMT_DOUBLE selects the doubleValue union field.
        let val = unsafe { item.FmtValue.Anonymous.doubleValue };
        if !val.is_finite() || val <= 0.0 {
            continue;
        }
        let base = buf.as_ptr().cast::<u16>();
        let address = item.szName.0 as usize;
        let name = address
            .checked_sub(base as usize)
            .and_then(|offset| {
                let end = actual_size as usize;
                if offset < count * size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>()
                    || offset >= end
                    || offset % size_of::<u16>() != 0
                {
                    return None;
                }
                // SAFETY: The aligned subrange is wholly inside the initialized PDH buffer.
                let tail =
                    unsafe { std::slice::from_raw_parts(base.add(offset / 2), (end - offset) / 2) };
                let nul = tail.iter().position(|&unit| unit == 0)?;
                Some(&tail[..nul])
            })
            .unwrap_or_default();
        visitor(name, val);
    }
}

struct TelemetryServiceControl {
    interval_ms: u64,
    paused: bool,
    process_request: Option<usize>,
    shutdown: bool,
}

pub struct TelemetryService {
    control: Arc<(Mutex<TelemetryServiceControl>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl TelemetryService {
    pub fn start<FT, FP>(on_telemetry: FT, on_processes: FP) -> Self
    where
        FT: Fn(TelemetryState) + Send + 'static,
        FP: Fn(Vec<ProcessInfo>) + Send + 'static,
    {
        let control = Arc::new((
            Mutex::new(TelemetryServiceControl {
                interval_ms: 1200,
                paused: false,
                process_request: None,
                shutdown: false,
            }),
            Condvar::new(),
        ));
        let worker_control = Arc::clone(&control);

        let worker = thread::Builder::new()
            .name("liquid-telemetry".to_string())
            .spawn(move || {
                let mut collector = TelemetryCollector::new();
                collector.prime();

                let mut last_emit = Instant::now()
                    .checked_sub(Duration::from_secs(60))
                    .unwrap_or_else(Instant::now);

                loop {
                    let (interval_ms, paused, proc_req, shutdown) = {
                        let (lock, cvar) = &*worker_control;
                        let Ok(mut state) = lock.lock() else {
                            break;
                        };
                        loop {
                            if state.shutdown {
                                break;
                            }
                            if state.process_request.is_some() {
                                break;
                            }
                            if state.paused {
                                match cvar.wait(state) {
                                    Ok(guard) => state = guard,
                                    Err(_) => return,
                                }
                                continue;
                            }
                            let target = Duration::from_millis(state.interval_ms);
                            let elapsed = last_emit.elapsed();
                            if elapsed >= target {
                                break;
                            }
                            let remaining = target.saturating_sub(elapsed);
                            match cvar.wait_timeout(state, remaining) {
                                Ok((guard, _)) => state = guard,
                                Err(_) => return,
                            }
                        }
                        let req = state.process_request.take();
                        (state.interval_ms, state.paused, req, state.shutdown)
                    };

                    if shutdown {
                        break;
                    }

                    if let Some(top_n) = proc_req {
                        let procs = collector.get_top_processes(top_n);
                        on_processes(procs);
                    }

                    if !paused && last_emit.elapsed() >= Duration::from_millis(interval_ms) {
                        let snapshot = collector.collect();
                        last_emit = Instant::now();
                        on_telemetry(snapshot);
                    }
                }
            })
            .ok();

        Self {
            control,
            worker: Mutex::new(worker),
        }
    }

    pub fn set_interval(&self, interval_ms: u64, paused: bool) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut state) = lock.lock() {
            state.interval_ms = interval_ms.clamp(250, 60_000);
            state.paused = paused;
            cvar.notify_all();
        }
    }

    pub fn request_processes(&self) {
        self.request_processes_top(DEFAULT_TOP_PROCESSES);
    }

    pub fn request_processes_top(&self, count: usize) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut state) = lock.lock() {
            state.process_request = Some(count.clamp(1, 64));
            cvar.notify_all();
        }
    }

    pub fn shutdown(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut state) = lock.lock() {
            state.shutdown = true;
            cvar.notify_all();
        }
        let worker = self
            .worker
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take();
        if let Some(worker) = worker {
            if worker.thread().id() != thread::current().id() {
                let _ = worker.join();
            }
        }
    }
}

impl Drop for TelemetryService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn absent_or_unknown_battery_never_reports_offline_ac() {
        for battery_flag in [128, 255] {
            assert_eq!(
                decode_battery_status(SYSTEM_POWER_STATUS {
                    ACLineStatus: 0,
                    BatteryFlag: battery_flag,
                    ..Default::default()
                }),
                (-1.0, false, true, -1)
            );
        }
        assert_eq!(
            decode_battery_status(SYSTEM_POWER_STATUS {
                ACLineStatus: 0,
                BatteryFlag: 2,
                BatteryLifePercent: 35,
                BatteryLifeTime: 600,
                ..Default::default()
            }),
            (35.0, false, false, 600)
        );
    }

    #[cfg(windows)]
    #[test]
    fn process_name_slice_rejects_misaligned_and_out_of_bounds_pointers() {
        let text = [u16::from(b'x'); 4];
        let bytes =
            unsafe { std::slice::from_raw_parts(text.as_ptr().cast::<u8>(), size_of_val(&text)) };
        let mut name = UNICODE_STRING {
            Length: 4,
            MaximumLength: 4,
            Buffer: windows::core::PWSTR(text.as_ptr().cast_mut()),
        };
        assert_eq!(process_name_slice(bytes, &name), Some(&text[..2]));
        name.Buffer = windows::core::PWSTR(bytes.as_ptr().wrapping_add(1).cast_mut().cast());
        assert_eq!(process_name_slice(bytes, &name), None);
        name.Buffer = windows::core::PWSTR(text.as_ptr().wrapping_add(3).cast_mut());
        assert_eq!(process_name_slice(bytes, &name), None);
    }

    #[test]
    fn cpu_percent_calculation_handles_idle_busy_and_zero_delta() {
        assert_eq!(
            compute_cpu_percent_from_times((100, 200, 100), (100, 200, 100)),
            0.0
        );
        // kernel_delta = 600 (includes 400 idle -> 200 busy kernel), user_delta = 400 -> total = 1000, busy = 600 -> 60%
        let pct = compute_cpu_percent_from_times((1000, 2000, 1000), (1400, 2600, 1400));
        assert!((pct - 60.0).abs() < 1e-6);
        // 100% idle
        let idle = compute_cpu_percent_from_times((100, 100, 0), (600, 600, 0));
        assert!((idle - 0.0).abs() < 1e-6);
    }

    #[test]
    fn process_delta_sorting_orders_by_cpu_then_ram_and_truncates() {
        let mut prev = HashMap::new();
        prev.insert(10, 10_000_000); // 1.0s
        prev.insert(20, 5_000_000);
        prev.insert(30, 2_000_000);

        let curr = vec![
            RawProcessSample {
                pid: 10,
                name: "alpha".to_string(),
                cpu_time_100ns: 12_000_000, // +200ms over 1000ms on 4 threads = 5.0%
                working_set_bytes: 100 * 1024 * 1024,
            },
            RawProcessSample {
                pid: 20,
                name: "beta".to_string(),
                cpu_time_100ns: 13_000_000, // +800ms over 1000ms on 4 threads = 20.0%
                working_set_bytes: 50 * 1024 * 1024,
            },
            RawProcessSample {
                pid: 30,
                name: "gamma".to_string(),
                cpu_time_100ns: 4_000_000, // +200ms -> 5.0%, higher RAM than alpha
                working_set_bytes: 250 * 1024 * 1024,
            },
            RawProcessSample {
                pid: 40,
                name: "newproc".to_string(),
                cpu_time_100ns: 500_000, // no previous sample -> 0.0%
                working_set_bytes: 300 * 1024 * 1024,
            },
        ];

        let top = compute_top_processes_from_snapshots(&prev, &curr, 1000.0, 4, 3, String::clone);
        assert_eq!(top.len(), 3);
        assert_eq!(top[0].pid, 20);
        assert!((top[0].cpu_percent - 20.0).abs() < 1e-6);
        assert_eq!(top[1].pid, 30);
        assert!((top[1].cpu_percent - 5.0).abs() < 1e-6);
        assert!((top[1].ram_mb - 250.0).abs() < 1e-6);
        assert_eq!(top[2].pid, 10);
        assert!((top[2].cpu_percent - 5.0).abs() < 1e-6);
        assert!((top[2].ram_mb - 100.0).abs() < 1e-6);
    }

    #[test]
    fn helpers_sanitize_nic_and_process_names() {
        assert_eq!(
            sanitize_nic_name("Intel[R] Wi-Fi 6E AX211"),
            "Intel(R) Wi-Fi 6E AX211"
        );
        assert!(is_excluded_nic("Software Loopback Interface 1"));
        assert!(is_excluded_nic("Teredo Tunneling Pseudo-Interface"));
        assert!(is_excluded_nic("WAN Miniport (IP)"));
        assert!(is_excluded_nic("Microsoft Wi-Fi Direct Virtual Adapter"));
        assert!(is_excluded_nic("Hyper-V Virtual Ethernet Adapter"));
        assert!(!is_excluded_nic("Intel(R) Wi-Fi 6E AX211 160MHz"));
        assert!(!is_excluded_nic("Bluetooth Device (Personal Area Network)"));
        assert!(is_secondary_nic("Bluetooth Device (Personal Area Network)"));
        assert_eq!(normalize_process_name("Spotify.exe"), "Spotify");
        assert_eq!(normalize_process_name("CHROME.EXE"), "CHROME");
        assert_eq!(normalize_process_name("System"), "System");
    }

    #[test]
    fn nic_selection_prefers_hardware_physical_nic_over_wan_miniport_and_bluetooth_pan() {
        let candidates = vec![
            NicCandidate {
                name: "WAN Miniport (IP)".to_string(),
                is_hardware: false,
                is_up: true,
                combined_bps: 0.0,
            },
            NicCandidate {
                name: "Microsoft Wi-Fi Direct Virtual Adapter".to_string(),
                is_hardware: false,
                is_up: true,
                combined_bps: 0.0,
            },
            NicCandidate {
                name: "Bluetooth Device (Personal Area Network)".to_string(),
                is_hardware: true,
                is_up: true,
                combined_bps: 0.0,
            },
            NicCandidate {
                name: "Intel(R) Wi-Fi 6E AX211 160MHz".to_string(),
                is_hardware: true,
                is_up: true,
                combined_bps: 0.0,
            },
        ];
        assert_eq!(
            select_preferred_nic_name(&candidates),
            "Intel(R) Wi-Fi 6E AX211 160MHz"
        );

        // Falls back cleanly to Bluetooth PAN when no primary hardware NIC is up
        let bt_only = vec![
            NicCandidate {
                name: "WAN Miniport (IP)".to_string(),
                is_hardware: false,
                is_up: true,
                combined_bps: 0.0,
            },
            NicCandidate {
                name: "Bluetooth Device (Personal Area Network)".to_string(),
                is_hardware: true,
                is_up: true,
                combined_bps: 0.0,
            },
        ];
        assert_eq!(
            select_preferred_nic_name(&bt_only),
            "Bluetooth Device (Personal Area Network)"
        );

        // Picks busiest primary hardware NIC when multiple are active
        let multi_hw = vec![
            NicCandidate {
                name: "Intel(R) Wi-Fi 6E AX211 160MHz".to_string(),
                is_hardware: true,
                is_up: true,
                combined_bps: 1200.0,
            },
            NicCandidate {
                name: "Realtek PCIe GbE Family Controller".to_string(),
                is_hardware: true,
                is_up: true,
                combined_bps: 980_000.0,
            },
        ];
        assert_eq!(
            select_preferred_nic_name(&multi_hw),
            "Realtek PCIe GbE Family Controller"
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_windows_telemetry_and_processes_smoke() {
        let mut collector = TelemetryCollector::new();
        collector.prime();
        thread::sleep(Duration::from_millis(80));

        let snap = collector.collect();
        assert!(!snap.cpu_name.is_empty());
        assert!(snap.cpu_threads >= 1);
        assert!(snap.cpu_cores >= 1);
        assert!(snap.ram_total_gb > 0.5);
        assert!(snap.ram_percent >= 0.0 && snap.ram_percent <= 100.0);
        assert!(snap.cpu_percent >= 0.0 && snap.cpu_percent <= 100.0);
        assert!(!snap.gpu_name.is_empty());
        assert!(
            !snap.net_name.to_ascii_lowercase().contains("wan miniport"),
            "net_name should not fall back to WAN Miniport, got: {}",
            snap.net_name
        );
        assert!(snap.timestamp > 0);

        let procs = collector.get_top_processes(10);
        assert!(!procs.is_empty());
        assert!(procs.iter().any(|p| p.ram_mb > 0.0));
        // Verify NtQuerySystemInformation layout decoded our own process properly
        let all_procs = TelemetryCollector::query_process_snapshot(&mut collector.proc_query_buf);
        let my_pid = std::process::id();
        let me = all_procs.iter().find(|p| p.pid == my_pid);
        assert!(
            me.is_some(),
            "current process PID should appear in NT snapshot"
        );
        let me = me.unwrap();
        assert!(!me.name.is_empty());
        assert!(me.working_set_bytes > 0);
    }
}

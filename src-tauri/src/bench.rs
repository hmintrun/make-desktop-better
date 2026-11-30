use crate::displays::enumerate_displays;
use liquid_core::{
    clear_preblurred_wallpaper_cache, extract_dominant_color_hex, AudioSpectrumState, MediaState,
    SystemStatusState, TelemetryState, WallpaperManager,
};
use liquid_desktop_win32::{DockAppTracker, SystemControls};
use liquid_media_telem::{
    compute_fft_bands_from_samples, AudioVisualizer, SmtcMonitor, TelemetryCollector,
    AUDIO_FFT_SIZE,
};
use serde::Serialize;
use std::f64::consts::PI;
use std::fs;
use std::hint::black_box;
use std::io::Write as _;
use std::path::PathBuf;
use std::time::Instant;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchTimings {
    pub telemetry_prime_us: u64,
    pub telemetry_collect_us: u64,
    pub top_processes_us: u64,
    pub audio_init_us: u64,
    pub audio_sample_us: u64,
    pub audio_fft_1000x_us: u64,
    pub smtc_snapshot_us: u64,
    pub dock_snapshot_us: u64,
    pub system_status_us: u64,
    pub wallpaper_load_us: u64,
    pub wallpaper_blur_us: u64,
    pub dominant_color_us: u64,
    pub total_ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchReport {
    pub engine: &'static str,
    pub version: &'static str,
    pub timings: BenchTimings,
    pub displays_count: usize,
    pub processes_count: usize,
    pub dock_pinned_count: usize,
    pub dock_running_count: usize,
    pub wallpaper_available: bool,
    pub wallpaper_blurred_bytes: usize,
    pub dominant_color_hex: String,
    pub telemetry: TelemetryState,
    pub audio: AudioSpectrumState,
    pub media: MediaState,
    pub system_status: SystemStatusState,
}

/// Checks CLI arguments for `--bench-once` (and optional `--bench-out <path>`).
/// Returns `Some(exit_code)` when handled, or `None` for normal GUI launch.
pub fn maybe_run_bench_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    if !args.iter().any(|a| a == "--bench-once") {
        return None;
    }

    let mut out_path: Option<PathBuf> = None;
    let mut i = 1usize;
    while i < args.len() {
        if args[i] == "--bench-out" {
            if let Some(val) = args.get(i + 1) {
                out_path = Some(PathBuf::from(val));
                i += 1;
            }
        }
        i += 1;
    }

    Some(run_bench_once(out_path.as_deref()))
}

pub fn run_bench_once(out_path: Option<&std::path::Path>) -> i32 {
    let total_start = Instant::now();

    let displays = enumerate_displays();

    // 1. Telemetry prime + collect + top processes
    let t0 = Instant::now();
    let mut telem = TelemetryCollector::new();
    telem.prime();
    let telemetry_prime_us = t0.elapsed().as_micros() as u64;

    let t1 = Instant::now();
    let telemetry = telem.collect();
    let telemetry_collect_us = t1.elapsed().as_micros() as u64;

    let t2 = Instant::now();
    let procs = telem.get_top_processes(8);
    let top_processes_us = t2.elapsed().as_micros() as u64;

    // 2. WASAPI Audio init + sample + 1000x FFT micro-benchmark
    let t3 = Instant::now();
    let mut audio_vis = AudioVisualizer::new();
    audio_vis.initialize_sync();
    let audio_init_us = t3.elapsed().as_micros() as u64;

    let t4 = Instant::now();
    let audio = audio_vis.sample_once();
    let audio_sample_us = t4.elapsed().as_micros() as u64;

    let mut synth = [0.0f32; AUDIO_FFT_SIZE];
    for (idx, slot) in synth.iter_mut().enumerate() {
        let phase = idx as f64 / 48_000.0;
        let sample =
            0.55 * (2.0 * PI * 440.0 * phase).sin() + 0.35 * (2.0 * PI * 1_650.0 * phase).sin();
        *slot = sample as f32;
    }
    let t5 = Instant::now();
    let mut fft_acc = 0.0f64;
    for _ in 0..1000 {
        let bands = compute_fft_bands_from_samples(black_box(&synth), 48_000);
        fft_acc += black_box(bands[0]);
    }
    let _ = black_box(fft_acc);
    let audio_fft_1000x_us = t5.elapsed().as_micros() as u64;

    // 3. WinRT SMTC snapshot
    let t6 = Instant::now();
    let mut smtc = SmtcMonitor::new();
    smtc.initialize_sync();
    let media = smtc.get_snapshot();
    let smtc_snapshot_us = t6.elapsed().as_micros() as u64;

    // 4. Dock snapshot (pinned + running windows + icons)
    let t7 = Instant::now();
    let dock_tracker = DockAppTracker::new_noop(None);
    let dock_snap = dock_tracker.get_snapshot();
    let dock_snapshot_us = t7.elapsed().as_micros() as u64;

    // 5. System controls status
    let t8 = Instant::now();
    let sys_ctrl = SystemControls::new_noop();
    let system_status = sys_ctrl.get_snapshot();
    let system_status_us = t8.elapsed().as_micros() as u64;

    // 6. Wallpaper load + Gaussian blur worker + dominant color extraction
    clear_preblurred_wallpaper_cache();
    let t9 = Instant::now();
    let wp = WallpaperManager::new();
    let wp_info = wp.init();
    let wallpaper_load_us = t9.elapsed().as_micros() as u64;

    let t10 = Instant::now();
    let blurred_res = wp.get_blurred_jpeg(18.0, 1920, 1080, None);
    let wallpaper_blur_us = t10.elapsed().as_micros() as u64;
    let wallpaper_blurred_bytes = blurred_res.as_ref().map_or(0, Vec::len);

    let t11 = Instant::now();
    let dominant_color_hex = if let Some((bytes, _)) = wp.get_current_bytes() {
        extract_dominant_color_hex(&bytes)
    } else {
        extract_dominant_color_hex(&[])
    };
    let dominant_color_us = t11.elapsed().as_micros() as u64;

    let total_ms = (total_start.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;

    let report = BenchReport {
        engine: "rust-tauri-v2",
        version: env!("CARGO_PKG_VERSION"),
        timings: BenchTimings {
            telemetry_prime_us,
            telemetry_collect_us,
            top_processes_us,
            audio_init_us,
            audio_sample_us,
            audio_fft_1000x_us,
            smtc_snapshot_us,
            dock_snapshot_us,
            system_status_us,
            wallpaper_load_us,
            wallpaper_blur_us,
            dominant_color_us,
            total_ms,
        },
        displays_count: displays.len(),
        processes_count: procs.len(),
        dock_pinned_count: dock_snap.pinned.len(),
        dock_running_count: dock_snap.running.len(),
        wallpaper_available: wp_info.is_some(),
        wallpaper_blurred_bytes,
        dominant_color_hex,
        telemetry,
        audio,
        media,
        system_status,
    };

    let json = match serde_json::to_string_pretty(&report) {
        Ok(s) => s,
        Err(e) => {
            let _ = writeln!(std::io::stderr(), "Failed to serialize bench report: {e}");
            return 1;
        }
    };

    if let Some(path) = out_path {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        if let Err(e) = fs::write(path, &json) {
            let _ = writeln!(
                std::io::stderr(),
                "Failed to write bench output to {}: {e}",
                path.display()
            );
            return 1;
        }
    }

    let mut stdout = std::io::stdout();
    let _ = writeln!(stdout, "{json}");
    let _ = stdout.flush();
    0
}

pub mod audio;
pub mod smtc;
pub mod telemetry;

pub use audio::{
    compute_fft_bands_from_samples, AudioService, AudioVisualizer, AUDIO_BAND_COUNT, AUDIO_FFT_SIZE,
};
pub use smtc::{SmtcMonitor, SmtcService};
pub use telemetry::{TelemetryCollector, TelemetryService};

pub(crate) fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn safe_round(value: f64, digits: i32) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let factor = 10f64.powi(digits);
    let rounded = (value * factor).round() / factor;
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

pub(crate) fn clamp_finite(value: f64, min: f64, max: f64) -> f64 {
    if !value.is_finite() {
        return min;
    }
    value.clamp(min, max)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn telemetry_audio_and_smtc_services_start_emit_and_shutdown_cleanly() {
        let (telem_tx, telem_rx) = mpsc::channel();
        let (proc_tx, proc_rx) = mpsc::channel();
        let telem_svc = TelemetryService::start(
            move |t| {
                let _ = telem_tx.send(t);
            },
            move |p| {
                let _ = proc_tx.send(p);
            },
        );
        telem_svc.set_interval(250, false);
        telem_svc.request_processes();
        let telem = telem_rx.recv_timeout(Duration::from_secs(5));
        assert!(
            telem.is_ok(),
            "TelemetryService should emit initial snapshot"
        );
        let procs = proc_rx.recv_timeout(Duration::from_secs(5));
        assert!(
            procs.is_ok(),
            "TelemetryService should emit requested processes"
        );
        telem_svc.set_interval(1000, true);
        telem_svc.shutdown();

        let (audio_tx, audio_rx) = mpsc::channel();
        let audio_svc = AudioService::start(move |a| {
            let _ = audio_tx.send(a);
        });
        let init_audio = audio_rx.recv_timeout(Duration::from_secs(5));
        assert!(
            init_audio.is_ok(),
            "AudioService should emit initial audio state"
        );
        audio_svc.set_streaming_enabled(true);
        let sampled = audio_svc.sample_once();
        assert_eq!(sampled.bands.len(), AUDIO_BAND_COUNT);
        audio_svc.set_streaming_enabled(false);
        audio_svc.shutdown();

        let (media_tx, media_rx) = mpsc::channel();
        let smtc_svc = SmtcService::start(move |m| {
            let _ = media_tx.send(m);
        });
        let init_media = media_rx.recv_timeout(Duration::from_secs(5));
        assert!(
            init_media.is_ok(),
            "SmtcService should emit initial media snapshot"
        );
        let snap = smtc_svc.get_snapshot();
        assert!(snap.updated_at > 0);
        smtc_svc.shutdown();
    }
}

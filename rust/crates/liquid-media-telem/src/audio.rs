use crate::{clamp_finite, safe_round};
use liquid_core::{AudioCaptureMode, AudioSpectrumState};
use std::f64::consts::PI;
use std::ffi::c_void;
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::core::{GUID, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
#[cfg(windows)]
use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
#[cfg(windows)]
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_E_DEVICE_INVALIDATED,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK,
    WAVEFORMATEX,
};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Threading::{
    CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
};

pub const AUDIO_FFT_SIZE: usize = 256;
pub const AUDIO_BAND_COUNT: usize = 16;

const SILENCE_THRESHOLD: f64 = 0.002;
const SILENCE_FRAME_LIMIT: u32 = 3;
const FRAME_CADENCE_MS: u64 = 16;
const WAVE_FORMAT_PCM_TAG: u16 = 1;
const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 3;
const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

#[cfg(windows)]
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID =
    GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
#[cfg(windows)]
const KSDATAFORMAT_SUBTYPE_PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

#[cfg(windows)]
struct ComApartmentGuard {
    initialized: bool,
}

#[cfg(windows)]
impl ComApartmentGuard {
    fn enter_mta() -> Self {
        // SAFETY: `CoInitializeEx` initializes COM MTA for the current thread; if it succeeds
        // (`is_ok()`), `Drop` pairs it with `CoUninitialize`.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self {
            initialized: hr.is_ok(),
        }
    }
}

#[cfg(windows)]
impl Drop for ComApartmentGuard {
    fn drop(&mut self) {
        if self.initialized {
            // SAFETY: Matches the successful `CoInitializeEx` call on this thread.
            unsafe {
                CoUninitialize();
            }
        }
    }
}

#[cfg(windows)]
struct Win32EventHandle(HANDLE);

#[cfg(windows)]
// SAFETY: Win32 Event kernel handles can be safely signaled from any thread via `SetEvent` and
// waited on from the worker thread.
unsafe impl Send for Win32EventHandle {}
#[cfg(windows)]
// SAFETY: `SetEvent` on a valid Win32 Event handle is thread-safe in the Windows kernel.
unsafe impl Sync for Win32EventHandle {}

#[cfg(windows)]
impl Win32EventHandle {
    fn create_auto_reset() -> Option<Self> {
        // SAFETY: Creating an unnamed auto-reset unsignaled Win32 event has no pointer invariants.
        unsafe { CreateEventW(None, false, false, PCWSTR::null()) }
            .ok()
            .map(Self)
    }

    fn signal(&self) {
        if !self.0.is_invalid() {
            // SAFETY: `self.0` is a valid event handle created by `CreateEventW`.
            let _ = unsafe { SetEvent(self.0) };
        }
    }

    fn raw(&self) -> HANDLE {
        self.0
    }
}

#[cfg(windows)]
impl Drop for Win32EventHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            // SAFETY: `self.0` is owned exclusively by this guard and closed once on drop.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

#[cfg(windows)]
struct CoTaskMemGuard(*mut c_void);

#[cfg(windows)]
impl Drop for CoTaskMemGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was allocated by COM (`GetMixFormat`) and must be freed via `CoTaskMemFree`.
            unsafe {
                CoTaskMemFree(Some(self.0));
            }
        }
    }
}

#[cfg(windows)]
struct WasapiObjects {
    _enumerator: IMMDeviceEnumerator,
    _device: IMMDevice,
    audio_client: Option<IAudioClient>,
    capture_client: Option<IAudioCaptureClient>,
    meter_info: Option<IAudioMeterInformation>,
    endpoint_volume: Option<IAudioEndpointVolume>,
    audio_event: Option<Win32EventHandle>,
}

pub struct AudioVisualizer {
    hann_window: [f64; AUDIO_FFT_SIZE],
    ring_buffer: [f32; AUDIO_FFT_SIZE],
    fft_real: [f64; AUDIO_FFT_SIZE],
    fft_imag: [f64; AUDIO_FFT_SIZE],
    magnitudes: [f64; AUDIO_FFT_SIZE / 2],
    smoothed_bands: [f64; AUDIO_BAND_COUNT],

    ring_write_pos: usize,
    smoothed_peak_l: f64,
    smoothed_peak_r: f64,

    loopback_active: bool,
    event_driven: bool,
    is_float_format: bool,
    channels: usize,
    bits_per_sample: u16,
    block_align: usize,
    sample_rate: u32,

    streaming_enabled: bool,
    silent_streak: u32,
    last_emitted_vol: f32,
    last_emitted_muted: bool,
    has_emitted_audio: bool,
    last_reinit_attempt: Instant,

    #[cfg(windows)]
    wasapi: Option<WasapiObjects>,
    #[cfg(windows)]
    _com_guard: ComApartmentGuard,
}

impl Default for AudioVisualizer {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioVisualizer {
    pub fn new() -> Self {
        Self {
            hann_window: build_hann_window(),
            ring_buffer: [0.0; AUDIO_FFT_SIZE],
            fft_real: [0.0; AUDIO_FFT_SIZE],
            fft_imag: [0.0; AUDIO_FFT_SIZE],
            magnitudes: [0.0; AUDIO_FFT_SIZE / 2],
            smoothed_bands: [0.0; AUDIO_BAND_COUNT],
            ring_write_pos: 0,
            smoothed_peak_l: 0.0,
            smoothed_peak_r: 0.0,
            loopback_active: false,
            event_driven: false,
            is_float_format: true,
            channels: 2,
            bits_per_sample: 32,
            block_align: 8,
            sample_rate: 48_000,
            streaming_enabled: false,
            silent_streak: 0,
            last_emitted_vol: -1.0,
            last_emitted_muted: false,
            has_emitted_audio: false,
            last_reinit_attempt: Instant::now()
                .checked_sub(Duration::from_secs(60))
                .unwrap_or_else(Instant::now),
            #[cfg(windows)]
            wasapi: None,
            #[cfg(windows)]
            _com_guard: ComApartmentGuard::enter_mta(),
        }
    }

    pub fn initialize_sync(&mut self) {
        self.init_devices(true);
    }

    pub fn is_loopback_active(&self) -> bool {
        self.loopback_active
    }

    pub fn is_event_driven(&self) -> bool {
        self.event_driven
    }

    pub fn set_streaming_enabled(&mut self, enabled: bool) -> Option<AudioSpectrumState> {
        if enabled == self.streaming_enabled {
            return None;
        }
        self.streaming_enabled = enabled;
        self.silent_streak = 0;
        self.ring_buffer.fill(0.0);
        self.ring_write_pos = 0;
        if enabled {
            #[cfg(windows)]
            {
                self.loopback_active = self
                    .wasapi
                    .as_ref()
                    .and_then(|w| w.audio_client.as_ref())
                    .is_some_and(|client| unsafe { client.Start() }.is_ok());
                if !self.loopback_active {
                    self.init_devices(true);
                }
            }
            None
        } else {
            #[cfg(windows)]
            if let Some(client) = self.wasapi.as_ref().and_then(|w| w.audio_client.as_ref()) {
                if unsafe { client.Stop() }.is_ok() {
                    let _ = unsafe { client.Reset() };
                } else {
                    self.init_devices(true);
                }
            }
            self.loopback_active = false;
            self.smoothed_bands.fill(0.0);
            self.smoothed_peak_l = 0.0;
            self.smoothed_peak_r = 0.0;

            let (payload, vol, muted) = self.build_current_payload();
            self.last_emitted_vol = vol;
            self.last_emitted_muted = muted;
            self.has_emitted_audio = true;
            Some(payload)
        }
    }

    pub fn set_volume(&mut self, level: Option<f32>, mute: Option<bool>) -> AudioSpectrumState {
        #[cfg(windows)]
        {
            if self
                .wasapi
                .as_ref()
                .and_then(|w| w.endpoint_volume.as_ref())
                .is_none()
            {
                self.init_devices(self.loopback_active);
            }

            if let Some(vol_iface) = self
                .wasapi
                .as_ref()
                .and_then(|w| w.endpoint_volume.as_ref())
            {
                if let Some(lvl) = level {
                    let clamped = if lvl.is_finite() {
                        lvl.clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    // SAFETY: `vol_iface` is a valid COM `IAudioEndpointVolume` pointer in MTA.
                    let _ =
                        unsafe { vol_iface.SetMasterVolumeLevelScalar(clamped, std::ptr::null()) };
                }
                if let Some(m) = mute {
                    // SAFETY: `vol_iface` is a valid COM `IAudioEndpointVolume` pointer in MTA.
                    let _ = unsafe { vol_iface.SetMute(m, std::ptr::null()) };
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (level, mute);
        }

        let (payload, vol, muted) = self.build_current_payload();
        self.last_emitted_vol = vol;
        self.last_emitted_muted = muted;
        self.has_emitted_audio = true;
        payload
    }

    pub fn sample_once(&mut self) -> AudioSpectrumState {
        #[cfg(windows)]
        if self.wasapi.is_none() {
            self.init_devices(true);
        }
        if self.loopback_active {
            thread::sleep(Duration::from_millis(24));
        }
        self.sample_frame();
        self.build_current_payload().0
    }

    fn init_devices(&mut self, start_loopback: bool) {
        #[cfg(windows)]
        {
            self.release_wasapi();
            self.last_reinit_attempt = Instant::now();

            // SAFETY: COM MTA is initialized by `_com_guard`; `CoCreateInstance` creates
            // `MMDeviceEnumerator`.
            let Ok(enumerator) = (unsafe {
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            }) else {
                return;
            };

            // SAFETY: `enumerator` is a valid COM pointer.
            let Ok(device) = (unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) })
            else {
                return;
            };

            // SAFETY: `device` is a valid `IMMDevice`.
            let endpoint_volume =
                unsafe { device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) }.ok();
            // SAFETY: `device` is a valid `IMMDevice`.
            let meter_info =
                unsafe { device.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None) }.ok();

            let mut objects = WasapiObjects {
                _enumerator: enumerator,
                _device: device,
                audio_client: None,
                capture_client: None,
                meter_info,
                endpoint_volume,
                audio_event: None,
            };

            if start_loopback {
                self.try_init_loopback(&mut objects);
            }

            self.wasapi = Some(objects);
        }
        #[cfg(not(windows))]
        {
            let _ = start_loopback;
        }
    }

    #[cfg(windows)]
    fn try_init_loopback(&mut self, objects: &mut WasapiObjects) {
        // Attempt 1: 60Hz-capable Event-Driven Loopback
        if self.try_init_loopback_mode(objects, true) {
            return;
        }
        // Attempt 2: Clean fallback to standard polling Loopback (16ms wait)
        let _ = self.try_init_loopback_mode(objects, false);
    }

    #[cfg(windows)]
    fn try_init_loopback_mode(&mut self, objects: &mut WasapiObjects, use_event: bool) -> bool {
        objects.capture_client = None;
        objects.audio_client = None;
        objects.audio_event = None;
        self.loopback_active = false;
        self.event_driven = false;

        // SAFETY: `objects._device` is a valid `IMMDevice`.
        let Ok(audio_client) =
            (unsafe { objects._device.Activate::<IAudioClient>(CLSCTX_ALL, None) })
        else {
            return false;
        };

        // SAFETY: `audio_client` is a valid `IAudioClient`.
        let Ok(mix_ptr) = (unsafe { audio_client.GetMixFormat() }) else {
            return false;
        };
        if mix_ptr.is_null() {
            return false;
        }
        let _mix_guard = CoTaskMemGuard(mix_ptr.cast::<c_void>());

        // SAFETY: `mix_ptr` is non-null and points to a valid `WAVEFORMATEX` returned by WASAPI.
        let fmt: WAVEFORMATEX = unsafe { mix_ptr.read_unaligned() };
        self.channels = usize::from(fmt.nChannels.max(1));
        self.sample_rate = fmt.nSamplesPerSec.max(8_000);
        self.bits_per_sample = fmt.wBitsPerSample.max(8);
        self.block_align = usize::from(fmt.nBlockAlign.max(1));

        match fmt.wFormatTag {
            WAVE_FORMAT_IEEE_FLOAT_TAG => self.is_float_format = true,
            WAVE_FORMAT_PCM_TAG => self.is_float_format = false,
            WAVE_FORMAT_EXTENSIBLE_TAG if fmt.cbSize >= 22 => {
                // SAFETY: When `wFormatTag == 0xFFFE` and `cbSize >= 22`, `mix_ptr` points to a
                // `WAVEFORMATEXTENSIBLE` whose `SubFormat` GUID sits at byte offset 24.
                let sub_format: GUID =
                    unsafe { mix_ptr.cast::<u8>().add(24).cast::<GUID>().read_unaligned() };
                self.is_float_format = sub_format == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
                    || (sub_format != KSDATAFORMAT_SUBTYPE_PCM && self.bits_per_sample == 32);
            }
            _ => {
                self.is_float_format = self.bits_per_sample == 32;
            }
        }

        let (stream_flags, buffer_duration_hns) = if use_event {
            (
                AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                0i64,
            )
        } else {
            (AUDCLNT_STREAMFLAGS_LOOPBACK, 1_000_000i64)
        };

        // SAFETY: `mix_ptr` is valid for the duration of `Initialize`.
        let init_res = unsafe {
            audio_client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                stream_flags,
                buffer_duration_hns,
                0,
                mix_ptr,
                None,
            )
        };
        if init_res.is_err() {
            return false;
        }

        let audio_event = if use_event {
            let Some(evt) = Win32EventHandle::create_auto_reset() else {
                return false;
            };
            // SAFETY: `evt.raw()` is a valid Win32 event handle that outlives `audio_client`.
            if unsafe { audio_client.SetEventHandle(evt.raw()) }.is_err() {
                return false;
            }
            Some(evt)
        } else {
            None
        };

        // SAFETY: `audio_client` has been successfully initialized.
        let Ok(capture_client) = (unsafe { audio_client.GetService::<IAudioCaptureClient>() })
        else {
            return false;
        };

        // SAFETY: `audio_client` is initialized and ready to start capturing.
        if self.streaming_enabled && unsafe { audio_client.Start() }.is_err() {
            return false;
        }

        objects.audio_client = Some(audio_client);
        objects.capture_client = Some(capture_client);
        objects.audio_event = audio_event;
        self.loopback_active = self.streaming_enabled;
        self.event_driven = use_event;
        true
    }

    #[cfg(windows)]
    fn release_wasapi(&mut self) {
        if let Some(ref wasapi) = self.wasapi {
            if let Some(ref client) = wasapi.audio_client {
                // SAFETY: Stopping an initialized `IAudioClient` before releasing it.
                let _ = unsafe { client.Stop() };
            }
        }
        self.wasapi = None;
        self.loopback_active = false;
        self.event_driven = false;
    }

    /// Consumes all queued WASAPI loopback packets into the ring buffer without running FFT yet.
    /// Returns `(got_audio, frame_peak_l, frame_peak_r, need_reinit)`.
    fn consume_queued_packets(&mut self) -> (bool, f64, f64, bool) {
        #[cfg(windows)]
        {
            let mut need_reinit = false;
            let mut got_audio = false;
            let mut peak_l = 0.0;
            let mut peak_r = 0.0;

            if self.loopback_active {
                let capture_opt = self.wasapi.as_ref().and_then(|w| w.capture_client.clone());

                if let Some(capture_client) = capture_opt {
                    loop {
                        // SAFETY: `capture_client` is a valid `IAudioCaptureClient`.
                        let next_res = unsafe { capture_client.GetNextPacketSize() };
                        let packet_size = match next_res {
                            Ok(sz) => sz,
                            Err(e) => {
                                if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                                    need_reinit = true;
                                } else {
                                    self.loopback_active = false;
                                }
                                break;
                            }
                        };
                        if packet_size == 0 {
                            break;
                        }

                        let mut data_ptr: *mut u8 = std::ptr::null_mut();
                        let mut frames = 0u32;
                        let mut flags = 0u32;
                        // SAFETY: `data_ptr`, `frames`, and `flags` are valid out-pointers.
                        let get_res = unsafe {
                            capture_client.GetBuffer(
                                &mut data_ptr,
                                &mut frames,
                                &mut flags,
                                None,
                                None,
                            )
                        };
                        if let Err(e) = get_res {
                            if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                                need_reinit = true;
                            } else {
                                self.loopback_active = false;
                            }
                            break;
                        }

                        let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                            || data_ptr.is_null();
                        let frame_count = frames as usize;
                        let byte_count = frame_count.saturating_mul(self.block_align);

                        if !is_silent && frame_count > 0 && byte_count > 0 {
                            // SAFETY: WASAPI guarantees `data_ptr` is readable for `frames * block_align`
                            // bytes until `ReleaseBuffer(frames)` is called below.
                            let raw_slice =
                                unsafe { std::slice::from_raw_parts(data_ptr, byte_count) };
                            self.consume_audio_frames(
                                raw_slice,
                                frame_count,
                                &mut peak_l,
                                &mut peak_r,
                            );
                            got_audio = true;
                        } else if is_silent && frame_count > 0 {
                            let zeros = frame_count.min(AUDIO_FFT_SIZE);
                            for _ in 0..zeros {
                                self.ring_buffer[self.ring_write_pos] = 0.0;
                                self.ring_write_pos = (self.ring_write_pos + 1) % AUDIO_FFT_SIZE;
                            }
                        }

                        // SAFETY: Releases the exact buffer acquired by `GetBuffer`.
                        let _ = unsafe { capture_client.ReleaseBuffer(frames) };
                    }
                }
            } else if self.streaming_enabled
                && self.last_reinit_attempt.elapsed() > Duration::from_secs(5)
            {
                need_reinit = true;
            }

            (got_audio, peak_l, peak_r, need_reinit)
        }
        #[cfg(not(windows))]
        {
            (false, 0.0, 0.0, false)
        }
    }

    fn sample_frame(&mut self) {
        let (got_audio, frame_peak_l, frame_peak_r, need_reinit) = self.consume_queued_packets();
        self.finalize_frame(got_audio, frame_peak_l, frame_peak_r, need_reinit);
    }

    fn finalize_frame(
        &mut self,
        got_loopback_audio: bool,
        frame_peak_l: f64,
        frame_peak_r: f64,
        need_reinit: bool,
    ) {
        if need_reinit {
            self.init_devices(true);
        }

        if self.loopback_active {
            if got_loopback_audio && frame_peak_l.max(frame_peak_r) >= SILENCE_THRESHOLD / 4.0 {
                self.compute_fft_bands();
            } else {
                // Decay the last visible spectrum without transforming silent samples.
                for band in &mut self.smoothed_bands {
                    *band = smooth(*band, 0.0, 0.55, 0.25);
                }
                if self.is_silence_gated() {
                    self.ring_buffer.fill(0.0);
                    self.ring_write_pos = 0;
                } else {
                    for _ in 0..64 {
                        self.ring_buffer[self.ring_write_pos] = 0.0;
                        self.ring_write_pos = (self.ring_write_pos + 1) % AUDIO_FFT_SIZE;
                    }
                }
            }
            self.smoothed_peak_l = smooth(self.smoothed_peak_l, frame_peak_l, 0.55, 0.25);
            self.smoothed_peak_r = smooth(self.smoothed_peak_r, frame_peak_r, 0.55, 0.25);
        } else {
            self.read_peak_fallback();
        }
    }

    fn consume_audio_frames(
        &mut self,
        raw: &[u8],
        frames: usize,
        peak_l: &mut f64,
        peak_r: &mut f64,
    ) {
        let bytes_per_sample = usize::from(self.bits_per_sample / 8).max(1);
        for f in 0..frames {
            let frame_offset = f * self.block_align;
            let left = decode_pcm_sample(
                raw,
                frame_offset,
                self.is_float_format,
                self.bits_per_sample,
            );
            let right = if self.channels > 1 {
                decode_pcm_sample(
                    raw,
                    frame_offset + bytes_per_sample,
                    self.is_float_format,
                    self.bits_per_sample,
                )
            } else {
                left
            };

            let abs_l = left.abs();
            let abs_r = right.abs();
            if abs_l > *peak_l {
                *peak_l = abs_l;
            }
            if abs_r > *peak_r {
                *peak_r = abs_r;
            }

            self.ring_buffer[self.ring_write_pos] = (0.5 * (left + right)) as f32;
            self.ring_write_pos = (self.ring_write_pos + 1) % AUDIO_FFT_SIZE;
        }
    }

    /// Zero-allocation hot-loop FFT and perceptual 16-band smoothing.
    fn compute_fft_bands(&mut self) {
        for i in 0..AUDIO_FFT_SIZE {
            let idx = (self.ring_write_pos + i) % AUDIO_FFT_SIZE;
            self.fft_real[i] = f64::from(self.ring_buffer[idx]) * self.hann_window[i];
            self.fft_imag[i] = 0.0;
        }

        let raw_bands = compute_bands_in_place(
            &mut self.fft_real,
            &mut self.fft_imag,
            &mut self.magnitudes,
            self.sample_rate,
        );

        for (slot, &norm) in self.smoothed_bands.iter_mut().zip(raw_bands.iter()) {
            *slot = smooth(*slot, norm, 0.55, 0.24);
        }
    }

    fn read_peak_fallback(&mut self) {
        let mut peak_l = 0.0;
        let mut peak_r = 0.0;

        #[cfg(windows)]
        if let Some(meter) = self.wasapi.as_ref().and_then(|w| w.meter_info.as_ref()) {
            // SAFETY: `meter` is a valid COM `IAudioMeterInformation`.
            let ch_count = unsafe { meter.GetMeteringChannelCount() }.unwrap_or(0);
            if ch_count >= 2 {
                let mut peaks = [0.0f32; 8];
                let n = (ch_count as usize).min(peaks.len());
                // SAFETY: `peaks[..n]` is a valid writable slice of `n` floats.
                if unsafe { meter.GetChannelsPeakValues(&mut peaks[..n]) }.is_ok() {
                    peak_l = f64::from(peaks[0]);
                    peak_r = f64::from(peaks[1]);
                }
            } else {
                // SAFETY: `meter` is a valid COM `IAudioMeterInformation`.
                if let Ok(mono_peak) = unsafe { meter.GetPeakValue() } {
                    peak_l = f64::from(mono_peak);
                    peak_r = f64::from(mono_peak);
                }
            }
        }

        self.smoothed_peak_l = smooth(self.smoothed_peak_l, peak_l, 0.55, 0.25);
        self.smoothed_peak_r = smooth(self.smoothed_peak_r, peak_r, 0.55, 0.25);
        let avg = 0.5 * (self.smoothed_peak_l + self.smoothed_peak_r);

        for (b, slot) in self.smoothed_bands.iter_mut().enumerate() {
            let x = b as f64 / (AUDIO_BAND_COUNT - 1) as f64;
            let shape = (-((x - 0.35) / 0.45).powi(2)).exp();
            let val = clamp_finite(avg * (0.45 + 0.75 * shape), 0.0, 1.0);
            *slot = smooth(*slot, val, 0.55, 0.25);
        }
    }

    fn read_volume_and_mute(&self) -> (f32, bool) {
        #[cfg(windows)]
        if let Some(vol_iface) = self
            .wasapi
            .as_ref()
            .and_then(|w| w.endpoint_volume.as_ref())
        {
            // SAFETY: `vol_iface` is a valid COM `IAudioEndpointVolume`.
            let vol = unsafe { vol_iface.GetMasterVolumeLevelScalar() }.unwrap_or(0.5);
            // SAFETY: `vol_iface` is a valid COM `IAudioEndpointVolume`.
            let muted = unsafe { vol_iface.GetMute() }
                .map(|b| b.as_bool())
                .unwrap_or(false);
            return (vol, muted);
        }
        (0.5, false)
    }

    fn build_current_payload(&self) -> (AudioSpectrumState, f32, bool) {
        let (vol, muted) = self.read_volume_and_mute();
        (
            self.build_current_payload_with_volume(vol, muted),
            vol,
            muted,
        )
    }

    fn build_current_payload_with_volume(&self, vol: f32, muted: bool) -> AudioSpectrumState {
        AudioSpectrumState {
            bands: self
                .smoothed_bands
                .iter()
                .map(|&band| safe_round(clamp_finite(band, 0.0, 1.0), 3))
                .collect(),
            peak_l: safe_round(clamp_finite(self.smoothed_peak_l, 0.0, 1.0), 3),
            peak_r: safe_round(clamp_finite(self.smoothed_peak_r, 0.0, 1.0), 3),
            volume: safe_round(clamp_finite(f64::from(vol), 0.0, 1.0), 3),
            muted,
            mode: if self.loopback_active {
                AudioCaptureMode::Loopback
            } else {
                AudioCaptureMode::Peak
            },
        }
    }

    /// Evaluates the silence gate and returns `Some(AudioSpectrumState)` if a frame should be emitted.
    fn next_emittable_frame(&mut self) -> Option<AudioSpectrumState> {
        let (vol, muted) = self.read_volume_and_mute();
        let is_silent = self.smoothed_peak_l < SILENCE_THRESHOLD
            && self.smoothed_peak_r < SILENCE_THRESHOLD
            && self
                .smoothed_bands
                .iter()
                .all(|&band| band < SILENCE_THRESHOLD);
        let vol_changed = !self.has_emitted_audio
            || (vol - self.last_emitted_vol).abs() > 0.001
            || muted != self.last_emitted_muted;

        if is_silent {
            self.silent_streak = self.silent_streak.saturating_add(1);
            if !vol_changed && self.silent_streak > SILENCE_FRAME_LIMIT {
                return None;
            }
        } else {
            self.silent_streak = 0;
        }

        self.last_emitted_vol = vol;
        self.last_emitted_muted = muted;
        self.has_emitted_audio = true;
        let mut payload = self.build_current_payload_with_volume(vol, muted);
        if is_silent {
            payload.bands.fill(0.0);
            payload.peak_l = 0.0;
            payload.peak_r = 0.0;
        }
        Some(payload)
    }

    fn is_silence_gated(&self) -> bool {
        self.silent_streak >= SILENCE_FRAME_LIMIT
    }

    #[cfg(windows)]
    fn audio_event_handle(&self) -> Option<HANDLE> {
        self.wasapi
            .as_ref()
            .and_then(|w| w.audio_event.as_ref())
            .map(Win32EventHandle::raw)
    }
}

#[cfg(windows)]
impl Drop for AudioVisualizer {
    fn drop(&mut self) {
        self.release_wasapi();
    }
}

/// Pure, zero-allocation FFT spectrum extractor matching the live WASAPI band pipeline.
pub fn compute_fft_bands_from_samples(
    samples: &[f32; AUDIO_FFT_SIZE],
    sample_rate: u32,
) -> [f64; AUDIO_BAND_COUNT] {
    let hann = build_hann_window();
    let mut real = [0.0f64; AUDIO_FFT_SIZE];
    let mut imag = [0.0f64; AUDIO_FFT_SIZE];
    let mut magnitudes = [0.0f64; AUDIO_FFT_SIZE / 2];

    for i in 0..AUDIO_FFT_SIZE {
        real[i] = f64::from(samples[i]) * hann[i];
    }

    compute_bands_in_place(
        &mut real,
        &mut imag,
        &mut magnitudes,
        sample_rate.max(8_000),
    )
}

/// Decodes one normalized audio sample in `[-1.0, 1.0]` from IEEE 32-bit float or 16/24/32-bit PCM.
pub fn decode_pcm_sample(raw: &[u8], offset: usize, is_float: bool, bits_per_sample: u16) -> f64 {
    if is_float && bits_per_sample == 32 {
        if let Some(bytes) = raw.get(offset..offset + 4) {
            let arr = [bytes[0], bytes[1], bytes[2], bytes[3]];
            let sample = f32::from_le_bytes(arr);
            if !sample.is_finite() {
                return 0.0;
            }
            return f64::from(sample).clamp(-1.0, 1.0);
        }
        return 0.0;
    }

    if !is_float && bits_per_sample == 16 {
        if let Some(bytes) = raw.get(offset..offset + 2) {
            let sample = i16::from_le_bytes([bytes[0], bytes[1]]);
            return f64::from(sample) / 32_768.0;
        }
        return 0.0;
    }

    if !is_float && bits_per_sample == 32 {
        if let Some(bytes) = raw.get(offset..offset + 4) {
            let sample = i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
            return f64::from(sample) / 2_147_483_648.0;
        }
        return 0.0;
    }

    if !is_float && bits_per_sample == 24 {
        if let Some(bytes) = raw.get(offset..offset + 3) {
            let sample = i32::from_le_bytes([0, bytes[0], bytes[1], bytes[2]]);
            return f64::from(sample) / 2_147_483_648.0;
        }
        return 0.0;
    }

    0.0
}

fn build_hann_window() -> [f64; AUDIO_FFT_SIZE] {
    let mut window = [0.0f64; AUDIO_FFT_SIZE];
    let denom = (AUDIO_FFT_SIZE - 1) as f64;
    for (i, slot) in window.iter_mut().enumerate() {
        *slot = 0.5 * (1.0 - ((2.0 * PI * i as f64) / denom).cos());
    }
    window
}

fn smooth(current: f64, target: f64, attack: f64, release: f64) -> f64 {
    let alpha = if target > current { attack } else { release };
    current + alpha * (target - current)
}

fn compute_bands_in_place(
    real: &mut [f64; AUDIO_FFT_SIZE],
    imag: &mut [f64; AUDIO_FFT_SIZE],
    mag: &mut [f64; AUDIO_FFT_SIZE / 2],
    sample_rate: u32,
) -> [f64; AUDIO_BAND_COUNT] {
    radix2_fft(real, imag);

    let half = AUDIO_FFT_SIZE / 2;
    let scale = AUDIO_FFT_SIZE as f64 * 0.5;
    mag[0] = 0.0;
    for i in 1..half {
        let re = real[i];
        let im = imag[i];
        mag[i] = (re * re + im * im).sqrt() / scale;
    }

    let f_min = 80.0;
    let f_max = (f64::from(sample_rate) * 0.45)
        .min(16_000.0)
        .max(f_min + 1.0);
    let bin_hz = f64::from(sample_rate) / AUDIO_FFT_SIZE as f64;
    let ratio = f_max / f_min;
    let mut bands = [0.0f64; AUDIO_BAND_COUNT];

    for (b, slot) in bands.iter_mut().enumerate() {
        let f0 = f_min * ratio.powf(b as f64 / AUDIO_BAND_COUNT as f64);
        let f1 = f_min * ratio.powf((b + 1) as f64 / AUDIO_BAND_COUNT as f64);

        let exact_start = f0 / bin_hz;
        let exact_end = f1 / bin_hz;
        let center_bin = 0.5 * (exact_start + exact_end);

        let mut band_mag = 0.0;
        if exact_end - exact_start < 1.0 {
            let b0 = (center_bin.floor() as isize).clamp(0, (half - 2) as isize) as usize;
            let frac = (center_bin - b0 as f64).clamp(0.0, 1.0);
            let m0 = if b0 == 0 { mag[1] * 0.65 } else { mag[b0] };
            let m1 = mag[b0 + 1];
            band_mag = m0 + (m1 - m0) * frac;
        } else {
            let bin_start = (exact_start.floor() as isize).clamp(1, (half - 1) as isize) as usize;
            let bin_end =
                (exact_end.ceil() as isize).clamp(bin_start as isize, (half - 1) as isize) as usize;
            for &m in &mag[bin_start..=bin_end] {
                if m > band_mag {
                    band_mag = m;
                }
            }
        }

        let tilt = 1.0 + 0.03 * b as f64;
        let db = 20.0 * (band_mag * tilt + 1e-6).log10();
        let norm = ((db + 54.0) / 50.0).clamp(0.0, 1.0).powf(1.15);
        *slot = norm;
    }

    bands
}

fn radix2_fft(real: &mut [f64; AUDIO_FFT_SIZE], imag: &mut [f64; AUDIO_FFT_SIZE]) {
    let n = AUDIO_FFT_SIZE;
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            real.swap(i, j);
            imag.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let ang = -2.0 * PI / len as f64;
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let half_len = len >> 1;

        let mut i = 0usize;
        while i < n {
            let mut w_re = 1.0;
            let mut w_im = 0.0;
            for k in 0..half_len {
                let even = i + k;
                let odd = even + half_len;
                let u_re = real[even];
                let u_im = imag[even];
                let v_re = real[odd] * w_re - imag[odd] * w_im;
                let v_im = real[odd] * w_im + imag[odd] * w_re;

                real[even] = u_re + v_re;
                imag[even] = u_im + v_im;
                real[odd] = u_re - v_re;
                imag[odd] = u_im - v_im;

                let next_w_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_w_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

enum AudioCommand {
    SetStreamingEnabled(bool),
    SetVolume {
        level: Option<f32>,
        mute: Option<bool>,
    },
    SampleOnce(mpsc::SyncSender<AudioSpectrumState>),
    Shutdown,
}

pub struct AudioService {
    tx: Mutex<Option<mpsc::Sender<AudioCommand>>>,
    #[cfg(windows)]
    wake_event: Option<std::sync::Arc<Win32EventHandle>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl AudioService {
    pub fn start<F>(on_audio: F) -> Self
    where
        F: Fn(AudioSpectrumState) + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<AudioCommand>();
        #[cfg(windows)]
        let wake_event = Win32EventHandle::create_auto_reset().map(std::sync::Arc::new);
        #[cfg(windows)]
        let worker_wake = wake_event.clone();

        let worker = thread::Builder::new()
            .name("liquid-audio-wasapi".to_string())
            .spawn(move || {
                let mut vis = AudioVisualizer::new();
                vis.initialize_sync();

                let (init_payload, init_vol, init_muted) = vis.build_current_payload();
                vis.last_emitted_vol = init_vol;
                vis.last_emitted_muted = init_muted;
                vis.has_emitted_audio = true;
                on_audio(init_payload);

                let cadence = Duration::from_millis(FRAME_CADENCE_MS);
                let mut last_frame = Instant::now();
                let mut pending_got_audio = false;
                let mut pending_peak_l = 0.0;
                let mut pending_peak_r = 0.0;
                let mut pending_reinit = false;

                loop {
                    let mut should_shutdown = false;
                    while let Ok(cmd) = rx.try_recv() {
                        match cmd {
                            AudioCommand::SetStreamingEnabled(enabled) => {
                                if let Some(zero_state) = vis.set_streaming_enabled(enabled) {
                                    on_audio(zero_state);
                                }
                                pending_got_audio = false;
                                pending_peak_l = 0.0;
                                pending_peak_r = 0.0;
                                last_frame = Instant::now()
                                    .checked_sub(cadence)
                                    .unwrap_or_else(Instant::now);
                            }
                            AudioCommand::SetVolume { level, mute } => {
                                let updated = vis.set_volume(level, mute);
                                on_audio(updated);
                            }
                            AudioCommand::SampleOnce(reply) => {
                                let snap = vis.sample_once();
                                let _ = reply.send(snap);
                            }
                            AudioCommand::Shutdown => {
                                should_shutdown = true;
                                break;
                            }
                        }
                    }

                    if should_shutdown {
                        break;
                    }

                    if !vis.streaming_enabled {
                        // Sleep cleanly at 0% CPU until woken by command or shutdown.
                        #[cfg(windows)]
                        if let Some(ref wake) = worker_wake {
                            // SAFETY: `wake.raw()` is a valid Win32 event handle.
                            let _ = unsafe { WaitForSingleObject(wake.raw(), INFINITE) };
                            continue;
                        }
                        if let Ok(cmd) = rx.recv() {
                            match cmd {
                                AudioCommand::SetStreamingEnabled(enabled) => {
                                    if let Some(zero_state) = vis.set_streaming_enabled(enabled) {
                                        on_audio(zero_state);
                                    }
                                    last_frame = Instant::now()
                                        .checked_sub(cadence)
                                        .unwrap_or_else(Instant::now);
                                }
                                AudioCommand::SetVolume { level, mute } => {
                                    let updated = vis.set_volume(level, mute);
                                    on_audio(updated);
                                }
                                AudioCommand::SampleOnce(reply) => {
                                    let snap = vis.sample_once();
                                    let _ = reply.send(snap);
                                }
                                AudioCommand::Shutdown => break,
                            }
                        } else {
                            break;
                        }
                        continue;
                    }

                    // Active streaming: wait on WASAPI event (if event-driven) + wake event.
                    #[cfg(windows)]
                    {
                        let silence_gated = vis.is_silence_gated();
                        let wait_ms: u32 = if silence_gated {
                            200
                        } else {
                            let rem = cadence.saturating_sub(last_frame.elapsed());
                            (rem.as_millis() as u32).clamp(1, FRAME_CADENCE_MS as u32)
                        };

                        match (&worker_wake, vis.audio_event_handle()) {
                            (Some(wake), Some(audio_evt))
                                if vis.event_driven && vis.loopback_active && !silence_gated =>
                            {
                                let handles = [wake.raw(), audio_evt];
                                // SAFETY: Both handles in `handles` are valid Win32 event handles
                                // for the duration of `WaitForMultipleObjects`.
                                let wait_res =
                                    unsafe { WaitForMultipleObjects(&handles, false, wait_ms) };
                                if wait_res == WAIT_OBJECT_0 {
                                    // Command woke us — loop back immediately to handle it.
                                    continue;
                                }
                            }
                            (Some(wake), _) => {
                                // SAFETY: `wake.raw()` is a valid Win32 event handle.
                                let wait_res = unsafe { WaitForSingleObject(wake.raw(), wait_ms) };
                                if wait_res == WAIT_OBJECT_0 {
                                    continue;
                                }
                            }
                            (None, _) => {
                                thread::sleep(Duration::from_millis(u64::from(wait_ms)));
                            }
                        }
                    }
                    #[cfg(not(windows))]
                    {
                        thread::sleep(cadence);
                    }

                    let (got_audio, pk_l, pk_r, need_reinit) = vis.consume_queued_packets();
                    if got_audio {
                        pending_got_audio = true;
                        if pk_l > pending_peak_l {
                            pending_peak_l = pk_l;
                        }
                        if pk_r > pending_peak_r {
                            pending_peak_r = pk_r;
                        }
                    }
                    if need_reinit {
                        pending_reinit = true;
                    }

                    // Enforce 60Hz max cadence (~16ms) while never dropping audio packets.
                    if last_frame.elapsed() >= cadence || pending_reinit {
                        vis.finalize_frame(
                            pending_got_audio,
                            pending_peak_l,
                            pending_peak_r,
                            pending_reinit,
                        );
                        pending_got_audio = false;
                        pending_peak_l = 0.0;
                        pending_peak_r = 0.0;
                        pending_reinit = false;
                        last_frame = Instant::now();

                        if let Some(frame) = vis.next_emittable_frame() {
                            on_audio(frame);
                        }
                    }
                }
            })
            .ok();

        Self {
            tx: Mutex::new(Some(tx)),
            #[cfg(windows)]
            wake_event,
            worker: Mutex::new(worker),
        }
    }

    fn send(&self, cmd: AudioCommand) {
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(cmd);
            }
        }
        #[cfg(windows)]
        if let Some(ref wake) = self.wake_event {
            wake.signal();
        }
    }

    pub fn set_streaming_enabled(&self, enabled: bool) {
        self.send(AudioCommand::SetStreamingEnabled(enabled));
    }

    pub fn set_volume(&self, level: Option<f32>, mute: Option<bool>) {
        self.send(AudioCommand::SetVolume { level, mute });
    }

    pub fn sample_once(&self) -> AudioSpectrumState {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        self.send(AudioCommand::SampleOnce(reply_tx));
        reply_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap_or(AudioSpectrumState {
                bands: vec![0.0; AUDIO_BAND_COUNT],
                peak_l: 0.0,
                peak_r: 0.0,
                volume: 0.5,
                muted: false,
                mode: AudioCaptureMode::Peak,
            })
    }

    pub fn shutdown(&self) {
        self.send(AudioCommand::Shutdown);
        if let Ok(mut guard) = self.tx.lock() {
            let _ = guard.take();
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

impl Drop for AudioService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn generate_sine_wave(freq_hz: f64, sample_rate: u32, amplitude: f32) -> [f32; AUDIO_FFT_SIZE] {
        let mut samples = [0.0f32; AUDIO_FFT_SIZE];
        for (i, slot) in samples.iter_mut().enumerate() {
            let t = i as f64 / f64::from(sample_rate);
            *slot = amplitude * (2.0 * PI * freq_hz * t).sin() as f32;
        }
        samples
    }

    #[test]
    fn fft_detects_low_mid_and_high_sine_frequencies_accurately() {
        let sr = 48_000;

        let low = compute_fft_bands_from_samples(&generate_sine_wave(220.0, sr, 0.8), sr);
        let mid = compute_fft_bands_from_samples(&generate_sine_wave(1_500.0, sr, 0.8), sr);
        let high = compute_fft_bands_from_samples(&generate_sine_wave(8_000.0, sr, 0.8), sr);

        let peak_idx = |bands: &[f64; AUDIO_BAND_COUNT]| {
            bands
                .iter()
                .enumerate()
                .max_by(|a, b| a.1.total_cmp(b.1))
                .map(|(idx, _)| idx)
                .unwrap_or(0)
        };

        let low_bin = peak_idx(&low);
        let mid_bin = peak_idx(&mid);
        let high_bin = peak_idx(&high);

        assert!(
            low[low_bin] > 0.5,
            "low sine peak too weak: {}",
            low[low_bin]
        );
        assert!(
            mid[mid_bin] > 0.5,
            "mid sine peak too weak: {}",
            mid[mid_bin]
        );
        assert!(
            high[high_bin] > 0.5,
            "high sine peak too weak: {}",
            high[high_bin]
        );
        assert!(
            low_bin < mid_bin && mid_bin < high_bin,
            "expected monotonic band indices low({low_bin}) < mid({mid_bin}) < high({high_bin})"
        );
    }

    #[test]
    fn fft_silence_produces_all_zeros() {
        let silence = [0.0f32; AUDIO_FFT_SIZE];
        let bands = compute_fft_bands_from_samples(&silence, 48_000);
        for b in bands {
            assert_eq!(b, 0.0);
        }
    }

    #[test]
    fn pcm_sample_decoder_handles_float32_int16_int24_int32_and_nan() {
        // 32-bit float
        let f_bytes = 0.75f32.to_le_bytes();
        assert!((decode_pcm_sample(&f_bytes, 0, true, 32) - 0.75).abs() < 1e-6);

        let nan_bytes = f32::NAN.to_le_bytes();
        assert_eq!(decode_pcm_sample(&nan_bytes, 0, true, 32), 0.0);

        let over_bytes = 2.5f32.to_le_bytes();
        assert_eq!(decode_pcm_sample(&over_bytes, 0, true, 32), 1.0);

        // 16-bit PCM
        let i16_bytes = (16_384i16).to_le_bytes();
        assert!((decode_pcm_sample(&i16_bytes, 0, false, 16) - 0.5).abs() < 1e-6);

        // 24-bit PCM: 0x400000 -> +0.5
        let i24_bytes = [0x00u8, 0x00u8, 0x40u8];
        assert!((decode_pcm_sample(&i24_bytes, 0, false, 24) - 0.5).abs() < 1e-6);

        // 32-bit PCM: -0.5
        let i32_bytes = (-1_073_741_824i32).to_le_bytes();
        assert!((decode_pcm_sample(&i32_bytes, 0, false, 32) + 0.5).abs() < 1e-6);
    }

    #[test]
    fn silence_gate_suppresses_after_three_consecutive_silent_frames() {
        let mut vis = AudioVisualizer::new();
        vis.last_emitted_vol = 0.5;
        vis.last_emitted_muted = false;
        vis.has_emitted_audio = true;

        // First 3 silent frames emit exact zeros
        for _ in 0..3 {
            let frame = vis.next_emittable_frame();
            assert!(frame.is_some());
            let f = frame.unwrap();
            assert_eq!(f.peak_l, 0.0);
            assert_eq!(f.peak_r, 0.0);
            assert!(f.bands.iter().all(|&b| b == 0.0));
        }

        // 4th silent frame with unchanged volume is gated
        assert!(vis.next_emittable_frame().is_none());

        // Volume change punches through the silence gate
        vis.last_emitted_vol = 0.25;
        assert!(vis.next_emittable_frame().is_some());
    }

    #[cfg(windows)]
    #[test]
    fn live_windows_audio_snapshot_smoke() {
        let mut vis = AudioVisualizer::new();
        vis.initialize_sync();
        let snap = vis.sample_once();
        assert_eq!(snap.bands.len(), AUDIO_BAND_COUNT);
        assert!(snap.volume >= 0.0 && snap.volume <= 1.0);
        assert!(snap.peak_l >= 0.0 && snap.peak_l <= 1.0);
        assert!(snap.peak_r >= 0.0 && snap.peak_r <= 1.0);
    }
}

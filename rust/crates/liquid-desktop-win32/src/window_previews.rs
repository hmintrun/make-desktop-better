//! Capture a single eligible dock window at thumbnail size without sampling other windows.

use crate::encode_bgra_to_png_data_url;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use std::{ffi::c_void, mem::size_of, ptr, slice};
use windows::Win32::Foundation::{HANDLE, HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowDisplayAffinity, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    PW_RENDERFULLCONTENT,
};

struct CaptureDpiContext(DPI_AWARENESS_CONTEXT);

impl Drop for CaptureDpiContext {
    fn drop(&mut self) {
        if !self.0 .0.is_null() {
            // Restore the worker's previous awareness before returning it to the pool.
            unsafe { SetThreadDpiAwarenessContext(self.0) };
        }
    }
}

struct WindowBitmap {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
}

impl Drop for WindowBitmap {
    fn drop(&mut self) {
        // Restore the memory DC's original bitmap before releasing the selected image.
        unsafe {
            if !self.previous.0.is_null() && self.previous.0 as isize != -1 {
                SelectObject(self.dc, self.previous);
            }
            if !self.bitmap.0.is_null() {
                let _ = DeleteObject(self.bitmap);
            }
            let _ = DeleteDC(self.dc);
        }
    }
}

fn allows_preview(hwnd: HWND, expected_pid: u32) -> bool {
    // These Win32 queries validate the target again after selecting it from the dock snapshot.
    unsafe {
        let mut pid = 0;
        let mut affinity = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid)) != 0
            && pid == expected_pid
            && IsWindowVisible(hwnd).as_bool()
            && (GetWindowDisplayAffinity(hwnd, &mut affinity).is_err() || affinity == 0)
    }
}

fn capture_window_preview(hwnd: &str, expected_pid: u32) -> Option<String> {
    let hwnd = HWND(hwnd.parse::<isize>().ok()? as *mut c_void);
    if !allows_preview(hwnd, expected_pid) || unsafe { IsIconic(hwnd) }.as_bool() {
        return None;
    }

    // PrintWindow writes physical pixels. Prevent DPI virtualization of GetWindowRect.
    let _dpi = CaptureDpiContext(unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
    });
    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
    let width = rect.right.checked_sub(rect.left)?;
    let height = rect.bottom.checked_sub(rect.top)?;
    // Bound the working buffer to the area of an 8K display.
    if width <= 0 || height <= 0 || i64::from(width) * i64::from(height) > 7680 * 4320 {
        return None;
    }

    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    // GDI owns the DIB allocation while it is selected into the memory DC. The byte slice
    // is used only on this thread after flushing GDI and before the allocation is released.
    let mut pixels: *mut c_void = ptr::null_mut();
    let dib = unsafe {
        let dc = CreateCompatibleDC(HDC::default());
        if dc.0.is_null() {
            return None;
        }
        let mut dib = WindowBitmap {
            dc,
            bitmap: HBITMAP::default(),
            previous: HGDIOBJ::default(),
        };
        dib.bitmap =
            CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut pixels, HANDLE::default(), 0).ok()?;
        dib.previous = SelectObject(dc, dib.bitmap);
        if pixels.is_null() || dib.previous.0.is_null() || dib.previous.0 as isize == -1 {
            return None;
        }
        if !PrintWindow(hwnd, dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool() {
            return None;
        }
        if !GdiFlush().as_bool() || !allows_preview(hwnd, expected_pid) {
            return None;
        }
        dib
    };

    let width = width as usize;
    let height = height as usize;
    let scale = (320.0 / width as f64).min(200.0 / height as f64).min(1.0);
    let out_width = ((width as f64 * scale).round() as usize).max(1);
    let out_height = ((height as f64 * scale).round() as usize).max(1);
    let pixels = unsafe { slice::from_raw_parts(pixels.cast::<u8>(), width * height * 4) };
    let mut thumbnail = Vec::with_capacity(out_width * out_height * 4);
    for y in 0..out_height {
        for x in 0..out_width {
            let offset = (y * height / out_height * width + x * width / out_width) * 4;
            thumbnail.extend_from_slice(&[
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                255,
            ]);
        }
    }
    drop(dib);
    if thumbnail
        .chunks_exact(4)
        .all(|pixel| pixel[..3] == [0, 0, 0])
    {
        return None;
    }
    encode_bgra_to_png_data_url(out_width as u32, out_height as u32, &thumbnail, false)
}

/// Keys pair the handle with its owner so another process cannot inherit an image.
pub type PreviewWindow = (String, u32);

const MAX_CACHED_PREVIEWS: usize = 48;
const PREVIEW_BATCH_BUDGET: Duration = Duration::from_millis(450);
const PREVIEW_WINDOW_BUDGET: Duration = Duration::from_millis(230);
const MAX_PREVIEW_BYTES: u64 = 400 * 1024;
const PREVIEW_HELPER_ARG: &str = "--dock-preview-once";

/// The child owns the synchronous Win32 call and exits before starting the application runtime.
pub fn maybe_run_preview_cli() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(PREVIEW_HELPER_ARG) {
        return None;
    }
    let (Some(hwnd), Some(pid)) = (args.next(), args.next().and_then(|pid| pid.parse().ok()))
    else {
        return Some(2);
    };
    // Bound the helper's lifetime even if its parent has exited.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(1));
        std::process::exit(1);
    });
    if let Some(image) = capture_window_preview(&hwnd, pid) {
        let mut stdout = std::io::stdout().lock();
        let result = stdout
            .write_all(image.as_bytes())
            .and_then(|()| stdout.flush());
        return Some(i32::from(result.is_err()));
    }
    Some(0)
}

fn capture_with_deadline(key: &PreviewWindow, batch_deadline: Instant) -> Option<String> {
    let deadline = batch_deadline.min(Instant::now() + PREVIEW_WINDOW_BUDGET);
    let mut output = tempfile::tempfile().ok()?;
    let mut child = Command::new(std::env::current_exe().ok()?)
        .args([PREVIEW_HELPER_ARG, &key.0, &key.1.to_string()])
        .stdin(Stdio::null())
        .stdout(output.try_clone().ok()?)
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn()
        .ok()?;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(5));
            }
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    output.seek(SeekFrom::Start(0)).ok()?;
    let mut image = String::new();
    output
        .take(MAX_PREVIEW_BYTES + 1)
        .read_to_string(&mut image)
        .ok()?;
    (image.starts_with("data:image/png;base64,") && image.len() as u64 <= MAX_PREVIEW_BYTES)
        .then_some(image)
}

struct CachedImage {
    image: String,
    captured_at: Instant,
}

struct TrackedWindow {
    generation: u64,
    image: Option<CachedImage>,
    last_attempt: Option<Instant>,
}

#[derive(Default)]
struct PreviewState {
    windows: HashMap<PreviewWindow, TrackedWindow>,
    generation: u64,
}

/// Keeps the latest snapshot in memory until the corresponding window closes.
#[derive(Default)]
pub struct WindowPreviewCache {
    state: Mutex<PreviewState>,
    capturing: AtomicBool,
}

impl WindowPreviewCache {
    pub fn track(&self, windows: HashSet<PreviewWindow>) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.windows.retain(|key, _| windows.contains(key));
        for key in windows {
            if !state.windows.contains_key(&key) {
                state.generation = state.generation.wrapping_add(1);
                let generation = state.generation;
                state.windows.insert(
                    key,
                    TrackedWindow {
                        generation,
                        image: None,
                        last_attempt: None,
                    },
                );
            }
        }
    }

    pub fn needs_refresh(&self, key: &PreviewWindow, interval: Duration) -> bool {
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.windows.get(key).is_some_and(|window| {
            window
                .last_attempt
                .is_none_or(|last| last.elapsed() >= interval)
        })
    }

    pub fn images_for(&self, targets: &[PreviewWindow]) -> HashMap<String, String> {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        let mut result = HashMap::new();
        for key in targets {
            let Some(window) = state.windows.get_mut(key) else {
                continue;
            };
            let Some(image) = window.image.as_ref() else {
                continue;
            };
            if key
                .0
                .parse::<isize>()
                .ok()
                .is_some_and(|handle| allows_preview(HWND(handle as *mut c_void), key.1))
            {
                result.insert(key.0.clone(), image.image.clone());
            } else {
                window.image = None;
            }
        }
        result
    }

    /// One worker is shared by hover requests and background refreshes.
    pub fn begin_capture(self: &Arc<Self>, keys: Vec<PreviewWindow>) -> Option<PreviewCapture> {
        if keys.is_empty() || self.capturing.swap(true, Ordering::AcqRel) {
            return None;
        }
        let capture = PreviewCapture {
            cache: Arc::clone(self),
            targets: Vec::new(),
        };
        let state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        let mut targets: Vec<_> = keys
            .into_iter()
            .filter_map(|key| {
                state
                    .windows
                    .get(&key)
                    .map(|window| (key, window.generation, window.last_attempt))
            })
            .collect();
        // Rotate through a large group when a single batch cannot capture every window.
        targets.sort_by_key(|(_, _, attempted)| *attempted);
        let mut capture = capture;
        capture.targets = targets
            .into_iter()
            .map(|(key, generation, _)| (key, generation))
            .collect();
        (!capture.targets.is_empty()).then_some(capture)
    }
}

pub struct PreviewCapture {
    cache: Arc<WindowPreviewCache>,
    targets: Vec<(PreviewWindow, u64)>,
}

impl PreviewCapture {
    pub fn run(mut self) {
        let deadline = Instant::now() + PREVIEW_BATCH_BUDGET;
        for (key, generation) in std::mem::take(&mut self.targets) {
            if Instant::now() >= deadline {
                break;
            }
            {
                let mut state = self
                    .cache
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let Some(window) = state
                    .windows
                    .get_mut(&key)
                    .filter(|window| window.generation == generation)
                else {
                    continue;
                };
                window.last_attempt = Some(Instant::now());
            }
            let Some(image) = capture_with_deadline(&key, deadline) else {
                continue;
            };
            let mut state = self
                .cache
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let Some(window) = state
                .windows
                .get_mut(&key)
                .filter(|window| window.generation == generation)
            else {
                continue;
            };
            window.image = Some(CachedImage {
                image,
                captured_at: Instant::now(),
            });
            if state
                .windows
                .values()
                .filter(|window| window.image.is_some())
                .count()
                > MAX_CACHED_PREVIEWS
            {
                if let Some(oldest) = state
                    .windows
                    .values_mut()
                    .filter(|window| window.image.is_some())
                    .min_by_key(|window| window.image.as_ref().map(|image| image.captured_at))
                {
                    oldest.image = None;
                }
            }
        }
    }
}

impl Drop for PreviewCapture {
    fn drop(&mut self) {
        self.cache.capturing.store(false, Ordering::Release);
    }
}

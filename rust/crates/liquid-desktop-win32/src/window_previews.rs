//! Capture a single eligible dock window at thumbnail size without sampling other windows.

use crate::encode_bgra_to_png_data_url;
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use std::{ffi::c_void, mem::size_of, ptr, slice};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowDisplayAffinity, GetWindowRect, GetWindowThreadProcessId, IsHungAppWindow, IsIconic,
    IsWindowVisible, SendMessageTimeoutW, PW_RENDERFULLCONTENT, SMTO_ABORTIFHUNG, SMTO_BLOCK,
    WM_NULL,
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
        let mut result = 0;
        if IsHungAppWindow(hwnd).as_bool()
            || SendMessageTimeoutW(
                hwnd,
                WM_NULL,
                WPARAM(0),
                LPARAM(0),
                SMTO_BLOCK | SMTO_ABORTIFHUNG,
                45,
                Some(&mut result),
            )
            .0 == 0
        {
            return None;
        }
        // PrintWindow is synchronous. Recheck responsiveness on this capture worker
        // immediately before asking the target to render.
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
    let mut thumbnail = vec![255u8; out_width * out_height * 4];
    for y in 0..out_height {
        let src_row = y * height / out_height * width;
        let dst_row = y * out_width;
        for x in 0..out_width {
            let src = (src_row + x * width / out_width) * 4;
            let dst = (dst_row + x) * 4;
            thumbnail[dst..dst + 3].copy_from_slice(&pixels[src..src + 3]);
        }
    }
    drop(dib);
    if thumbnail
        .as_chunks::<4>()
        .0
        .iter()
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
const MAX_PREVIEW_BYTES: usize = 400 * 1024;

/// Retained for compatibility with the application entry point.
pub fn maybe_run_preview_cli() -> Option<i32> {
    None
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
            let Some(image) = capture_window_preview(&key.0, key.1)
                .filter(|image| image.len() <= MAX_PREVIEW_BYTES)
            else {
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

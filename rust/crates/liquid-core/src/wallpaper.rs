use crate::models::{WallpaperInfo, WallpaperStyle};
use crate::store::js_round;
use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::{self, FilterType};
use image::{ExtendedColorType, GenericImageView, Pixel, Rgb, RgbImage};
use lru::LruCache;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::fs;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::broadcast;

pub const FALLBACK_DOMINANT_COLOR_HEX: &str = "#6366f1";
const WATCH_DEBOUNCE: Duration = Duration::from_millis(350);
const BLUR_CACHE_CAPACITY: NonZeroUsize = NonZeroUsize::MIN.saturating_add(3); // 4 entries

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct BlurCacheKey {
    sha1: [u8; 20],
    blur_half_steps: i32,
    monitor_w: u32,
    monitor_h: u32,
    style: WallpaperStyle,
}

static BLUR_LRU_CACHE: LazyLock<Mutex<LruCache<BlurCacheKey, Vec<u8>>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(BLUR_CACHE_CAPACITY)));

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HslColor {
    pub h: i32,
    pub s: i32,
    pub l: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DominantColor {
    pub rgb: String,
    pub hex: String,
    pub hsl: HslColor,
}

#[derive(Debug, Clone)]
pub struct CachedWallpaper {
    pub bytes: Arc<Vec<u8>>,
    pub mime_type: &'static str,
    pub sha1_hex: String,
    pub modified: Option<SystemTime>,
    pub size: u64,
    pub source_path: PathBuf,
    pub style: WallpaperStyle,
}

pub fn sniff_mime_type(buf: &[u8]) -> &'static str {
    if buf.len() >= 3 && buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF {
        return "image/jpeg";
    }
    if buf.len() >= 8 && buf[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return "image/png";
    }
    if buf.len() >= 2 && buf[0] == 0x42 && buf[1] == 0x4D {
        return "image/bmp";
    }
    if buf.len() >= 12 && &buf[..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return "image/webp";
    }
    "image/jpeg"
}

pub fn map_wallpaper_style(style_raw: Option<&str>, tile_raw: Option<&str>) -> WallpaperStyle {
    if tile_raw.map(str::trim) == Some("1") {
        return WallpaperStyle::Tile;
    }
    match style_raw.map(str::trim) {
        Some("10") | Some("22") => WallpaperStyle::Fill,
        Some("6") => WallpaperStyle::Fit,
        Some("2") => WallpaperStyle::Stretch,
        Some("0") => WallpaperStyle::Center,
        _ => WallpaperStyle::Fill,
    }
}

fn sha1_digest_and_hex(bytes: &[u8]) -> ([u8; 20], String) {
    let mut hasher = Sha1::new();
    hasher.update(bytes);
    let digest_arr: [u8; 20] = hasher.finalize().into();
    let mut hex_str = String::with_capacity(40);
    for b in digest_arr {
        use std::fmt::Write as _;
        let _ = write!(&mut hex_str, "{b:02x}");
    }
    (digest_arr, hex_str)
}

#[cfg(windows)]
fn read_desktop_registry_value(value_name: &str) -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let desktop = hkcu.open_subkey("Control Panel\\Desktop").ok()?;
    let val: String = desktop.get_value(value_name).ok()?;
    let trimmed = val.trim().trim_end_matches('\0').trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(not(windows))]
fn read_desktop_registry_value(_value_name: &str) -> Option<String> {
    None
}

fn default_transcoded_wallpaper_path() -> PathBuf {
    let app_data = std::env::var("APPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("USERPROFILE")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
        })
        .unwrap_or_else(std::env::temp_dir);

    app_data
        .join("Microsoft")
        .join("Windows")
        .join("Themes")
        .join("TranscodedWallpaper")
}

struct ManagerInner {
    cache: Option<CachedWallpaper>,
    revision: u64,
    last_watch_refresh: Option<Instant>,
    watcher: Option<RecommendedWatcher>,
}

#[derive(Clone)]
pub struct WallpaperManager {
    transcoded_path: PathBuf,
    fallback_path_override: Option<PathBuf>,
    style_override: Option<WallpaperStyle>,
    inner: Arc<Mutex<ManagerInner>>,
    tx: broadcast::Sender<WallpaperInfo>,
}

impl Default for WallpaperManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WallpaperManager {
    pub fn new() -> Self {
        Self::with_paths(default_transcoded_wallpaper_path(), None, None)
    }

    pub fn with_transcoded_path(transcoded_path: PathBuf) -> Self {
        Self::with_paths(transcoded_path, None, None)
    }

    pub fn with_paths(
        transcoded_path: PathBuf,
        fallback_path_override: Option<PathBuf>,
        style_override: Option<WallpaperStyle>,
    ) -> Self {
        let (tx, _) = broadcast::channel(16);
        Self {
            transcoded_path,
            fallback_path_override,
            style_override,
            inner: Arc::new(Mutex::new(ManagerInner {
                cache: None,
                revision: 0,
                last_watch_refresh: None,
                watcher: None,
            })),
            tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<WallpaperInfo> {
        self.tx.subscribe()
    }

    pub fn init(&self) -> Option<WallpaperInfo> {
        self.refresh(false);
        self.start_watching();
        self.get_wallpaper_info()
    }

    pub fn get_wallpaper_info(&self) -> Option<WallpaperInfo> {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let cache = guard.cache.as_ref()?;
        let rev = guard.revision;
        Some(build_wallpaper_info(rev, cache.style))
    }

    pub fn get_cached_wallpaper(&self) -> Option<(CachedWallpaper, u64)> {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.cache.clone().map(|c| (c, guard.revision))
    }

    pub fn get_current_bytes(&self) -> Option<(Arc<Vec<u8>>, &'static str)> {
        if let Some((cached, _)) = self.get_cached_wallpaper() {
            return Some((cached.bytes, cached.mime_type));
        }
        self.refresh(false);
        self.get_cached_wallpaper()
            .map(|(cached, _)| (cached.bytes, cached.mime_type))
    }

    pub fn get_blurred_jpeg(
        &self,
        blur_px: f32,
        monitor_w: u32,
        monitor_h: u32,
        style: Option<WallpaperStyle>,
    ) -> Result<Vec<u8>, String> {
        let (cached, _) = self
            .get_cached_wallpaper()
            .or_else(|| {
                self.refresh(false);
                self.get_cached_wallpaper()
            })
            .ok_or_else(|| "No active wallpaper available".to_string())?;

        generate_preblurred_jpeg(
            &cached.bytes,
            blur_px,
            monitor_w,
            monitor_h,
            style.unwrap_or(cached.style),
        )
    }

    fn resolve_active_path(&self) -> Option<PathBuf> {
        if is_non_empty_file(&self.transcoded_path) {
            return Some(self.transcoded_path.clone());
        }
        if let Some(fallback) = &self.fallback_path_override {
            if is_non_empty_file(fallback) {
                return Some(fallback.clone());
            }
        }
        if let Some(reg_wallpaper) = read_desktop_registry_value("WallPaper") {
            let p = PathBuf::from(reg_wallpaper);
            if is_non_empty_file(&p) {
                return Some(p);
            }
        }
        None
    }

    fn read_style(&self) -> WallpaperStyle {
        if let Some(style) = self.style_override {
            return style;
        }
        let style_val = read_desktop_registry_value("WallpaperStyle");
        let tile_val = read_desktop_registry_value("TileWallpaper");
        map_wallpaper_style(style_val.as_deref(), tile_val.as_deref())
    }

    pub fn refresh(&self, emit_if_changed: bool) -> bool {
        let Some(active_path) = self.resolve_active_path() else {
            return false;
        };
        let Ok(meta) = fs::metadata(&active_path) else {
            return false;
        };
        if !meta.is_file() || meta.len() == 0 {
            return false;
        }
        let modified = meta.modified().ok();
        let size = meta.len();
        let style = self.read_style();

        {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(existing) = guard.cache.as_ref() {
                if existing.source_path == active_path
                    && existing.modified.is_some()
                    && existing.modified == modified
                    && existing.size == size
                    && existing.style == style
                {
                    return false;
                }
            }
        }

        let Ok(bytes) = fs::read(&active_path) else {
            return false;
        };
        if bytes.is_empty() {
            return false;
        }

        let (_, sha1_hex) = sha1_digest_and_hex(&bytes);
        let mime_type = sniff_mime_type(&bytes);

        let mut emitted_info: Option<WallpaperInfo> = None;
        let changed = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let is_changed = guard
                .cache
                .as_ref()
                .is_none_or(|c| c.sha1_hex != sha1_hex || c.style != style);

            guard.cache = Some(CachedWallpaper {
                bytes: Arc::new(bytes),
                mime_type,
                sha1_hex,
                modified,
                size,
                source_path: active_path,
                style,
            });

            if is_changed {
                guard.revision += 1;
                if emit_if_changed {
                    emitted_info = Some(build_wallpaper_info(guard.revision, style));
                }
            }
            is_changed
        };

        if let Some(info) = emitted_info {
            let _ = self.tx.send(info);
        }
        changed
    }

    pub fn start_watching(&self) {
        let Some(themes_dir) = self.transcoded_path.parent().map(Path::to_path_buf) else {
            return;
        };
        if !themes_dir.exists() {
            return;
        }

        let target_name = self.transcoded_path.file_name().map(|n| n.to_os_string());
        let mgr = self.clone();

        let watcher_res = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            let Ok(event) = res else {
                return;
            };
            let matches_target = event.paths.is_empty()
                || event
                    .paths
                    .iter()
                    .any(|p| match (&target_name, p.file_name()) {
                        (Some(expected), Some(actual)) => actual.eq_ignore_ascii_case(expected),
                        _ => true,
                    });
            if !matches_target {
                return;
            }

            let should_run = {
                let mut guard = mgr
                    .inner
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let now = Instant::now();
                if guard
                    .last_watch_refresh
                    .is_some_and(|prev| now.duration_since(prev) < WATCH_DEBOUNCE)
                {
                    false
                } else {
                    guard.last_watch_refresh = Some(now);
                    true
                }
            };
            if should_run {
                mgr.refresh(true);
            }
        });

        if let Ok(mut watcher) = watcher_res {
            if watcher
                .watch(&themes_dir, RecursiveMode::NonRecursive)
                .is_ok()
            {
                let mut guard = self
                    .inner
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard.watcher = Some(watcher);
            }
        }
    }

    pub fn stop_watching(&self) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.watcher = None;
    }
}

fn is_non_empty_file(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn build_wallpaper_info(rev: u64, style: WallpaperStyle) -> WallpaperInfo {
    WallpaperInfo {
        url: format!("http://liquid-asset.localhost/wallpaper/current?v={rev}"),
        style,
        revision: rev,
        blurred_url_base: Some(format!(
            "http://liquid-asset.localhost/wallpaper/blurred?v={rev}"
        )),
    }
}

pub fn clear_preblurred_wallpaper_cache() {
    let mut cache = BLUR_LRU_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.clear();
}

/// Generates a `0.5x` (capped at `960x540`), `1.42x` saturated, `1.03x` contrast-boosted,
/// separable Gaussian-blurred JPEG (quality 90), backed by a thread-safe 4-entry LRU cache.
pub fn generate_preblurred_jpeg(
    raw_bytes: &[u8],
    blur_px: f32,
    monitor_w: u32,
    monitor_h: u32,
    style: WallpaperStyle,
) -> Result<Vec<u8>, String> {
    if raw_bytes.is_empty() {
        return Err("Wallpaper image buffer is empty".to_string());
    }

    let safe_blur = if blur_px.is_finite() {
        blur_px.max(0.0)
    } else {
        0.0
    };
    let blur_half_steps = js_round(f64::from(safe_blur) * 2.0) as i32;
    let rounded_blur = (f64::from(blur_half_steps) / 2.0) as f32;
    let safe_w = monitor_w.max(1);
    let safe_h = monitor_h.max(1);

    let (sha1_digest, _) = sha1_digest_and_hex(raw_bytes);
    let cache_key = BlurCacheKey {
        sha1: sha1_digest,
        blur_half_steps,
        monitor_w: safe_w,
        monitor_h: safe_h,
        style,
    };

    {
        let mut cache = BLUR_LRU_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(hit) = cache.get(&cache_key) {
            return Ok(hit.clone());
        }
    }

    let decoded = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("Failed to decode wallpaper image: {e}"))?
        .to_rgb8();

    let scale = 0.5_f64
        .min(960.0 / f64::from(safe_w))
        .min(540.0 / f64::from(safe_h));
    let canvas_w = (js_round(f64::from(safe_w) * scale) as u32).max(1);
    let canvas_h = (js_round(f64::from(safe_h) * scale) as u32).max(1);

    let mut canvas = compose_wallpaper_with_style(&decoded, canvas_w, canvas_h, scale, style);
    apply_saturate_and_contrast_in_place(&mut canvas, 1.42, 1.03);

    let effective_sigma = rounded_blur * (scale as f32);
    if effective_sigma > 0.1 {
        separable_gaussian_blur_rgb(&mut canvas, effective_sigma);
    }

    let mut jpeg_buf = Vec::with_capacity((canvas_w as usize * canvas_h as usize) / 3);
    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_buf, 90);
    encoder
        .encode(canvas.as_raw(), canvas_w, canvas_h, ExtendedColorType::Rgb8)
        .map_err(|e| format!("Failed to encode pre-blurred wallpaper JPEG: {e}"))?;

    {
        let mut cache = BLUR_LRU_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache.put(cache_key, jpeg_buf.clone());
    }

    Ok(jpeg_buf)
}

fn compose_wallpaper_with_style(
    src: &RgbImage,
    canvas_w: u32,
    canvas_h: u32,
    scale: f64,
    style: WallpaperStyle,
) -> RgbImage {
    let img_w = src.width().max(1);
    let img_h = src.height().max(1);
    let slate_bg = Rgb([15_u8, 23_u8, 42_u8]); // #0f172a

    match style {
        WallpaperStyle::Stretch => imageops::resize(src, canvas_w, canvas_h, FilterType::Triangle),
        WallpaperStyle::Fit => {
            let mut canvas = RgbImage::from_pixel(canvas_w, canvas_h, slate_bg);
            let ratio = (f64::from(canvas_w) / f64::from(img_w))
                .min(f64::from(canvas_h) / f64::from(img_h));
            let dw = (js_round(f64::from(img_w) * ratio) as u32).max(1);
            let dh = (js_round(f64::from(img_h) * ratio) as u32).max(1);
            let resized = imageops::resize(src, dw, dh, FilterType::Triangle);
            let dx = (i64::from(canvas_w) - i64::from(dw)) / 2;
            let dy = (i64::from(canvas_h) - i64::from(dh)) / 2;
            blit_rgb(&mut canvas, &resized, dx, dy);
            canvas
        }
        WallpaperStyle::Center => {
            let mut canvas = RgbImage::from_pixel(canvas_w, canvas_h, slate_bg);
            let dw = (js_round(f64::from(img_w) * scale) as u32).max(1);
            let dh = (js_round(f64::from(img_h) * scale) as u32).max(1);
            let resized = imageops::resize(src, dw, dh, FilterType::Triangle);
            let dx = (i64::from(canvas_w) - i64::from(dw)) / 2;
            let dy = (i64::from(canvas_h) - i64::from(dh)) / 2;
            blit_rgb(&mut canvas, &resized, dx, dy);
            canvas
        }
        WallpaperStyle::Tile => {
            let mut canvas = RgbImage::new(canvas_w, canvas_h);
            let tile_w = (js_round(f64::from(img_w) * scale) as u32).max(1);
            let tile_h = (js_round(f64::from(img_h) * scale) as u32).max(1);
            let tile = imageops::resize(src, tile_w, tile_h, FilterType::Triangle);
            let mut y = 0_i64;
            while y < i64::from(canvas_h) {
                let mut x = 0_i64;
                while x < i64::from(canvas_w) {
                    blit_rgb(&mut canvas, &tile, x, y);
                    x += i64::from(tile_w);
                }
                y += i64::from(tile_h);
            }
            canvas
        }
        WallpaperStyle::Fill => {
            let ratio = (f64::from(canvas_w) / f64::from(img_w))
                .max(f64::from(canvas_h) / f64::from(img_h));
            let dw = (js_round(f64::from(img_w) * ratio) as u32).max(canvas_w);
            let dh = (js_round(f64::from(img_h) * ratio) as u32).max(canvas_h);
            let resized = imageops::resize(src, dw, dh, FilterType::Triangle);
            let crop_x = (dw.saturating_sub(canvas_w)) / 2;
            let crop_y = (dh.saturating_sub(canvas_h)) / 2;
            imageops::crop_imm(&resized, crop_x, crop_y, canvas_w, canvas_h).to_image()
        }
    }
}

fn blit_rgb(dst: &mut RgbImage, src: &RgbImage, offset_x: i64, offset_y: i64) {
    let dst_w = i64::from(dst.width());
    let dst_h = i64::from(dst.height());
    let src_w = i64::from(src.width());
    let src_h = i64::from(src.height());

    let start_x = 0_i64.max(-offset_x);
    let start_y = 0_i64.max(-offset_y);
    let end_x = src_w.min(dst_w - offset_x);
    let end_y = src_h.min(dst_h - offset_y);

    if start_x >= end_x || start_y >= end_y {
        return;
    }

    for sy in start_y..end_y {
        let dy = (sy + offset_y) as u32;
        for sx in start_x..end_x {
            let dx = (sx + offset_x) as u32;
            let px = *src.get_pixel(sx as u32, sy as u32);
            dst.put_pixel(dx, dy, px);
        }
    }
}

/// Applies W3C CSS `saturate(saturation) contrast(contrast)` in place across RGB8 pixels.
fn apply_saturate_and_contrast_in_place(img: &mut RgbImage, saturation: f32, contrast: f32) {
    for chunk in img.as_mut().as_chunks_mut::<3>().0 {
        let r = f32::from(chunk[0]);
        let g = f32::from(chunk[1]);
        let b = f32::from(chunk[2]);

        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let rs = luma + saturation * (r - luma);
        let gs = luma + saturation * (g - luma);
        let bs = luma + saturation * (b - luma);

        let rc = ((rs - 127.5) * contrast + 127.5).round().clamp(0.0, 255.0) as u8;
        let gc = ((gs - 127.5) * contrast + 127.5).round().clamp(0.0, 255.0) as u8;
        let bc = ((bs - 127.5) * contrast + 127.5).round().clamp(0.0, 255.0) as u8;

        chunk[0] = rc;
        chunk[1] = gc;
        chunk[2] = bc;
    }
}

/// Fast 2-pass separable 1D Gaussian blur with edge-clamped boundary sampling.
fn separable_gaussian_blur_rgb(img: &mut RgbImage, sigma: f32) {
    let w = img.width() as usize;
    let h = img.height() as usize;
    if w == 0 || h == 0 || sigma <= 0.1 {
        return;
    }

    let radius = ((sigma * 2.5).ceil() as usize).clamp(1, 64);
    let two_sigma_sq = 2.0 * sigma * sigma;
    let mut kernel = Vec::with_capacity(radius * 2 + 1);
    let mut sum = 0.0_f32;
    for i in -(radius as isize)..=(radius as isize) {
        let dist_sq = (i * i) as f32;
        let w_val = (-dist_sq / two_sigma_sq).exp();
        kernel.push(w_val);
        sum += w_val;
    }
    if sum > 0.0 {
        for w_val in &mut kernel {
            *w_val /= sum;
        }
    }

    let src = img.as_raw();
    let mut horiz = vec![0_u8; src.len()];
    let r_isize = radius as isize;
    let max_x = (w - 1) as isize;
    let max_y = (h - 1) as isize;

    // Horizontal pass
    for y in 0..h {
        let row_offset = y * w * 3;
        for x in 0..w {
            let mut acc_r = 0.0_f32;
            let mut acc_g = 0.0_f32;
            let mut acc_b = 0.0_f32;
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let tap_x = ((x as isize) + (k_idx as isize) - r_isize).clamp(0, max_x) as usize;
                let idx = row_offset + tap_x * 3;
                acc_r += f32::from(src[idx]) * kw;
                acc_g += f32::from(src[idx + 1]) * kw;
                acc_b += f32::from(src[idx + 2]) * kw;
            }
            let out_idx = row_offset + x * 3;
            horiz[out_idx] = acc_r.round().clamp(0.0, 255.0) as u8;
            horiz[out_idx + 1] = acc_g.round().clamp(0.0, 255.0) as u8;
            horiz[out_idx + 2] = acc_b.round().clamp(0.0, 255.0) as u8;
        }
    }

    // Vertical pass
    let dst = img.as_mut();
    let stride = w * 3;
    for y in 0..h {
        let row_offset = y * stride;
        for x in 0..w {
            let col_offset = x * 3;
            let mut acc_r = 0.0_f32;
            let mut acc_g = 0.0_f32;
            let mut acc_b = 0.0_f32;
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let tap_y = ((y as isize) + (k_idx as isize) - r_isize).clamp(0, max_y) as usize;
                let idx = tap_y * stride + col_offset;
                acc_r += f32::from(horiz[idx]) * kw;
                acc_g += f32::from(horiz[idx + 1]) * kw;
                acc_b += f32::from(horiz[idx + 2]) * kw;
            }
            let out_idx = row_offset + col_offset;
            dst[out_idx] = acc_r.round().clamp(0.0, 255.0) as u8;
            dst[out_idx + 1] = acc_g.round().clamp(0.0, 255.0) as u8;
            dst[out_idx + 2] = acc_b.round().clamp(0.0, 255.0) as u8;
        }
    }
}

fn fallback_dominant_color() -> DominantColor {
    DominantColor {
        rgb: "rgb(99, 102, 241)".to_string(),
        hex: FALLBACK_DOMINANT_COLOR_HEX.to_string(),
        hsl: HslColor {
            h: 239,
            s: 84,
            l: 67,
        },
    }
}

fn rgb_to_hsl(r: u8, g: u8, b: u8) -> HslColor {
    let rn = f64::from(r) / 255.0;
    let gn = f64::from(g) / 255.0;
    let bn = f64::from(b) / 255.0;
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let delta = max - min;
    let l = (max + min) / 2.0;

    let mut h = 0.0_f64;
    let mut s = 0.0_f64;

    if delta > 0.0001 {
        s = delta / (1.0 - (2.0 * l - 1.0).abs());
        if (max - rn).abs() <= f64::EPSILON {
            h = ((gn - bn) / delta) % 6.0;
        } else if (max - gn).abs() <= f64::EPSILON {
            h = (bn - rn) / delta + 2.0;
        } else {
            h = (rn - gn) / delta + 4.0;
        }
        h *= 60.0;
        if h < 0.0 {
            h += 360.0;
        }
    }

    HslColor {
        h: js_round(h) as i32,
        s: js_round(s * 100.0) as i32,
        l: js_round(l * 100.0) as i32,
    }
}

#[derive(Default, Clone, Copy)]
struct HueBucket {
    r: f64,
    g: f64,
    b: f64,
    weight: f64,
}

/// Extracts a vivid dominant ambient color from raw encoded image bytes (PNG/JPEG/BMP/WebP/GIF),
/// matching `src/lib/color-extract.ts` (24x24 downsample, 12 hue buckets, saturation weighting).
pub fn extract_dominant_color(image_bytes: &[u8]) -> DominantColor {
    if image_bytes.is_empty() {
        return fallback_dominant_color();
    }
    let Ok(decoded) = image::load_from_memory(image_bytes) else {
        return fallback_dominant_color();
    };
    let thumb = if decoded.dimensions() == (24, 24) {
        decoded.to_rgba8()
    } else {
        imageops::resize(&decoded.to_rgba8(), 24, 24, FilterType::Triangle)
    };

    let mut buckets = [HueBucket::default(); 12];
    let mut all_r = 0.0_f64;
    let mut all_g = 0.0_f64;
    let mut all_b = 0.0_f64;
    let mut all_weight = 0.0_f64;

    for px in thumb.pixels() {
        let channels = px.channels();
        let alpha = channels[3];
        if alpha < 128 {
            continue;
        }
        let r = channels[0];
        let g = channels[1];
        let b = channels[2];
        let hsl = rgb_to_hsl(r, g, b);

        all_r += f64::from(r);
        all_g += f64::from(g);
        all_b += f64::from(b);
        all_weight += 1.0;

        if hsl.l < 10 || hsl.l > 92 || hsl.s < 14 {
            continue;
        }

        let bucket_idx = ((hsl.h.rem_euclid(360)) / 30) as usize;
        if let Some(bucket) = buckets.get_mut(bucket_idx) {
            let weight = 1.0 + (f64::from(hsl.s) / 100.0) * 2.5;
            bucket.r += f64::from(r) * weight;
            bucket.g += f64::from(g) * weight;
            bucket.b += f64::from(b) * weight;
            bucket.weight += weight;
        }
    }

    let mut best = buckets[0];
    for bucket in &buckets[1..] {
        if bucket.weight > best.weight {
            best = *bucket;
        }
    }

    let (r_out, g_out, b_out) = if best.weight > 0.0 {
        (
            js_round(best.r / best.weight).clamp(0.0, 255.0) as u8,
            js_round(best.g / best.weight).clamp(0.0, 255.0) as u8,
            js_round(best.b / best.weight).clamp(0.0, 255.0) as u8,
        )
    } else if all_weight > 0.0 {
        (
            js_round(all_r / all_weight).clamp(0.0, 255.0) as u8,
            js_round(all_g / all_weight).clamp(0.0, 255.0) as u8,
            js_round(all_b / all_weight).clamp(0.0, 255.0) as u8,
        )
    } else {
        (99_u8, 102_u8, 241_u8)
    };

    DominantColor {
        rgb: format!("rgb({r_out}, {g_out}, {b_out})"),
        hex: format!("#{r_out:02x}{g_out:02x}{b_out:02x}"),
        hsl: rgb_to_hsl(r_out, g_out, b_out),
    }
}

pub fn extract_dominant_color_hex(image_bytes: &[u8]) -> String {
    extract_dominant_color(image_bytes).hex
}

pub fn extract_dominant_color_from_data_url(data_url: &str) -> String {
    let trimmed = data_url.trim();
    if trimmed.is_empty() {
        return FALLBACK_DOMINANT_COLOR_HEX.to_string();
    }
    let b64_payload = trimmed
        .split_once(";base64,")
        .map_or(trimmed, |(_, payload)| payload);
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64_payload.trim()) else {
        return FALLBACK_DOMINANT_COLOR_HEX.to_string();
    };
    extract_dominant_color_hex(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;
    use tempfile::TempDir;

    fn encode_test_png(width: u32, height: u32, fill: Rgba<u8>) -> Vec<u8> {
        let img = RgbaImage::from_pixel(width, height, fill);
        let mut buf = Vec::new();
        img.write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        buf
    }

    #[test]
    fn sniffs_mime_types_and_maps_registry_styles() {
        assert_eq!(sniff_mime_type(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(
            sniff_mime_type(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
            "image/png"
        );
        assert_eq!(sniff_mime_type(b"BM1234"), "image/bmp");
        assert_eq!(sniff_mime_type(b"RIFF\x00\x00\x00\x00WEBP"), "image/webp");
        assert_eq!(sniff_mime_type(b"unknown"), "image/jpeg");

        assert_eq!(
            map_wallpaper_style(Some("10"), Some("0")),
            WallpaperStyle::Fill
        );
        assert_eq!(map_wallpaper_style(Some("22"), None), WallpaperStyle::Fill);
        assert_eq!(
            map_wallpaper_style(Some("6"), Some("0")),
            WallpaperStyle::Fit
        );
        assert_eq!(
            map_wallpaper_style(Some("2"), Some("0")),
            WallpaperStyle::Stretch
        );
        assert_eq!(
            map_wallpaper_style(Some("0"), Some("0")),
            WallpaperStyle::Center
        );
        assert_eq!(
            map_wallpaper_style(Some("10"), Some("1")),
            WallpaperStyle::Tile
        );
    }

    #[test]
    fn generates_preblurred_jpeg_and_caches_in_4_entry_lru() {
        clear_preblurred_wallpaper_cache();
        let mut img = RgbaImage::new(640, 360);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = if x < 320 {
                Rgba([220, 40, 80, 255])
            } else {
                Rgba([30, 140, 240, (y % 255) as u8 | 128])
            };
        }
        let mut raw_png = Vec::new();
        img.write_to(&mut Cursor::new(&mut raw_png), ImageFormat::Png)
            .unwrap();

        for style in [
            WallpaperStyle::Fill,
            WallpaperStyle::Fit,
            WallpaperStyle::Stretch,
            WallpaperStyle::Tile,
            WallpaperStyle::Center,
        ] {
            let jpeg = generate_preblurred_jpeg(&raw_png, 20.0, 1920, 1080, style).unwrap();
            assert_eq!(sniff_mime_type(&jpeg), "image/jpeg");
            let decoded = image::load_from_memory(&jpeg).unwrap();
            assert_eq!(decoded.dimensions(), (960, 540));
        }

        // Verify compact monitor downscale (1280x752 -> 640x376)
        let compact =
            generate_preblurred_jpeg(&raw_png, 16.0, 1280, 752, WallpaperStyle::Fill).unwrap();
        let decoded_compact = image::load_from_memory(&compact).unwrap();
        assert_eq!(decoded_compact.dimensions(), (640, 376));

        // Verify cache cap stays <= 4 entries
        {
            let guard = BLUR_LRU_CACHE.lock().unwrap();
            assert_eq!(guard.len(), 4);
        }

        // Invalid bytes return clean Err
        assert!(
            generate_preblurred_jpeg(b"not-an-image", 20.0, 1920, 1080, WallpaperStyle::Fill)
                .is_err()
        );
    }

    #[test]
    fn extracts_dominant_color_preferring_saturated_hue_buckets() {
        assert_eq!(extract_dominant_color_hex(&[]), "#6366f1");
        assert_eq!(extract_dominant_color_hex(b"corrupt"), "#6366f1");

        // Mostly dark neutral gray background + vivid emerald accent patch -> picks emerald!
        let mut cover = RgbaImage::from_pixel(64, 64, Rgba([40, 42, 44, 255]));
        for y in 16..40 {
            for x in 16..40 {
                cover.put_pixel(x, y, Rgba([16, 185, 129, 255])); // #10b981 emerald
            }
        }
        let mut buf = Vec::new();
        cover
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();

        let dom = extract_dominant_color(&buf);
        assert!(
            (140..=170).contains(&dom.hsl.h),
            "expected emerald hue around 158, got {:?}",
            dom
        );
        assert!(dom.hsl.s >= 60);

        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        let data_url = format!("data:image/png;base64,{b64}");
        assert_eq!(extract_dominant_color_from_data_url(&data_url), dom.hex);

        // Pure grayscale image falls back to average gray rather than crashing
        let gray_png = encode_test_png(32, 32, Rgba([120, 120, 120, 255]));
        assert_eq!(extract_dominant_color_hex(&gray_png), "#787878");
    }

    #[test]
    fn wallpaper_manager_tracks_sha1_revisions_and_emits_liquid_asset_urls() {
        let tmp = TempDir::new().unwrap();
        let wp_path = tmp.path().join("TranscodedWallpaper");
        let red_png = encode_test_png(64, 64, Rgba([220, 50, 60, 255]));
        fs::write(&wp_path, &red_png).unwrap();

        let mgr = WallpaperManager::with_paths(wp_path.clone(), None, Some(WallpaperStyle::Fill));
        let mut rx = mgr.subscribe();
        assert!(mgr.refresh(false));
        let info1 = mgr.get_wallpaper_info().unwrap();
        assert_eq!(info1.revision, 1);
        assert_eq!(
            info1.url,
            "http://liquid-asset.localhost/wallpaper/current?v=1"
        );
        assert_eq!(
            info1.blurred_url_base.as_deref(),
            Some("http://liquid-asset.localhost/wallpaper/blurred?v=1")
        );

        // Unchanged refresh does not bump revision
        assert!(!mgr.refresh(true));
        assert_eq!(mgr.get_wallpaper_info().unwrap().revision, 1);

        // Writing new image bytes bumps SHA-1 revision and broadcasts event
        let blue_png = encode_test_png(96, 96, Rgba([40, 110, 240, 255]));
        fs::write(&wp_path, &blue_png).unwrap();
        assert!(mgr.refresh(true));
        let info2 = mgr.get_wallpaper_info().unwrap();
        assert_eq!(info2.revision, 2);
        assert_eq!(
            info2.url,
            "http://liquid-asset.localhost/wallpaper/current?v=2"
        );
        let recv = rx.try_recv().unwrap();
        assert_eq!(recv.revision, 2);

        // Also verify live notify filesystem watcher detects external file replacement
        mgr.start_watching();
        let green_png = encode_test_png(128, 128, Rgba([20, 200, 110, 255]));
        fs::write(&wp_path, &green_png).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while mgr.get_wallpaper_info().unwrap().revision < 3 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert_eq!(mgr.get_wallpaper_info().unwrap().revision, 3);

        let blurred = mgr.get_blurred_jpeg(18.0, 1920, 1080, None).unwrap();
        assert_eq!(sniff_mime_type(&blurred), "image/jpeg");
        mgr.stop_watching();
    }
}

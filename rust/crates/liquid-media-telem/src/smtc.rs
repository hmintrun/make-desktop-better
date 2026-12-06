use crate::{now_unix_ms, safe_round};
use base64::Engine;
use liquid_core::{extract_dominant_color_hex, MediaAction, MediaState, MediaStatus};
use std::collections::{HashMap, VecDeque};
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::core::{IInspectable, RuntimeType};
#[cfg(windows)]
use windows::Foundation::{
    AsyncOperationCompletedHandler, AsyncStatus, EventRegistrationToken, IAsyncOperation,
    TypedEventHandler,
};
#[cfg(windows)]
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus, MediaPropertiesChangedEventArgs,
    PlaybackInfoChangedEventArgs, SessionsChangedEventArgs, TimelinePropertiesChangedEventArgs,
};
#[cfg(windows)]
use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
#[cfg(windows)]
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

const THUMBNAIL_CACHE_CAPACITY: usize = 24;
const MAX_THUMBNAIL_BYTES: u64 = 10 * 1024 * 1024;
const WINRT_TIMEOUT: Duration = Duration::from_secs(10);
const TIMELINE_DEBOUNCE: Duration = Duration::from_millis(450);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(5);
const TICKS_PER_SECOND: f64 = 10_000_000.0;
const UNIX_TO_WINDOWS_EPOCH_100NS: i64 = 116_444_736_000_000_000;

#[derive(Debug, Clone)]
struct CachedThumbnail {
    data_url: String,
    dominant_color_hex: String,
}

#[derive(Default)]
struct ThumbnailCache {
    entries: HashMap<String, CachedThumbnail>,
    order: VecDeque<String>,
}

impl ThumbnailCache {
    fn get(&self, key: &str) -> Option<CachedThumbnail> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: String, value: CachedThumbnail) {
        if let Some(existing) = self.entries.get_mut(&key) {
            *existing = value;
            return;
        }
        while self.entries.len() >= THUMBNAIL_CACHE_CAPACITY {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            } else {
                self.entries.clear();
                break;
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
    }
}

#[cfg(windows)]
struct WinRtGuard {
    initialized: bool,
}

#[cfg(windows)]
impl WinRtGuard {
    fn enter_mta() -> Self {
        // SAFETY: `RoInitialize(RO_INIT_MULTITHREADED)` initializes the WinRT MTA apartment for
        // the current thread; if it succeeds, `Drop` pairs it with `RoUninitialize`.
        let res = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        Self {
            initialized: res.is_ok(),
        }
    }
}

#[cfg(windows)]
impl Drop for WinRtGuard {
    fn drop(&mut self) {
        if self.initialized {
            // SAFETY: Matches the successful `RoInitialize` call on this thread.
            unsafe {
                RoUninitialize();
            }
        }
    }
}

#[cfg(windows)]
fn await_winrt<T: RuntimeType>(op: IAsyncOperation<T>, timeout: Duration) -> Option<T> {
    if let Ok(status) = op.Status() {
        if status == AsyncStatus::Completed {
            return op.GetResults().ok();
        }
        if status != AsyncStatus::Started {
            return None;
        }
    }

    let (tx, rx) = mpsc::sync_channel::<AsyncStatus>(1);
    let handler = AsyncOperationCompletedHandler::new(move |_info, status| {
        let _ = tx.try_send(status);
        Ok(())
    });

    if op.SetCompleted(&handler).is_err() {
        return op.GetResults().ok();
    }

    if let Ok(status) = op.Status() {
        if status == AsyncStatus::Completed {
            return op.GetResults().ok();
        }
        if status != AsyncStatus::Started {
            return None;
        }
    }

    match rx.recv_timeout(timeout) {
        Ok(AsyncStatus::Completed) => op.GetResults().ok(),
        _ => {
            if op.Status().ok() == Some(AsyncStatus::Completed) {
                op.GetResults().ok()
            } else {
                None
            }
        }
    }
}

#[cfg(windows)]
#[derive(Default)]
struct SessionTokens {
    media_props: Option<EventRegistrationToken>,
    playback_info: Option<EventRegistrationToken>,
    timeline_props: Option<EventRegistrationToken>,
}

pub struct SmtcMonitor {
    cache: ThumbnailCache,
    last_status: MediaStatus,
    #[cfg(windows)]
    metadata: MediaState,
    #[cfg(windows)]
    metadata_dirty: Arc<AtomicBool>,
    #[cfg(windows)]
    manager: Option<GlobalSystemMediaTransportControlsSessionManager>,
    #[cfg(windows)]
    active_session: Option<GlobalSystemMediaTransportControlsSession>,
    #[cfg(windows)]
    manager_token: Option<EventRegistrationToken>,
    #[cfg(windows)]
    session_tokens: SessionTokens,
    #[cfg(windows)]
    _winrt_guard: WinRtGuard,
}

impl Default for SmtcMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl SmtcMonitor {
    pub fn new() -> Self {
        Self {
            cache: ThumbnailCache::default(),
            last_status: MediaStatus::Closed,
            #[cfg(windows)]
            metadata: build_empty_media_state(),
            #[cfg(windows)]
            metadata_dirty: Arc::new(AtomicBool::new(true)),
            #[cfg(windows)]
            manager: None,
            #[cfg(windows)]
            active_session: None,
            #[cfg(windows)]
            manager_token: None,
            #[cfg(windows)]
            session_tokens: SessionTokens::default(),
            #[cfg(windows)]
            _winrt_guard: WinRtGuard::enter_mta(),
        }
    }

    pub fn initialize_sync(&mut self) {
        #[cfg(windows)]
        {
            if let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
                self.manager = await_winrt(op, WINRT_TIMEOUT);
                self.attach_best_session(None);
            }
        }
    }

    pub fn get_snapshot(&mut self) -> MediaState {
        #[cfg(windows)]
        {
            if self.manager.is_none() {
                self.initialize_sync();
            } else if self.manager_token.is_none() {
                self.attach_best_session(None);
            }

            let Some(session) = self.active_session.clone() else {
                self.last_status = MediaStatus::Closed;
                return build_empty_media_state();
            };

            if self.metadata_dirty.swap(false, Ordering::AcqRel) {
                self.refresh_metadata(&session);
            }
            let (status, position_sec, duration_sec) = Self::read_playback(&session);
            self.last_status = status;
            MediaState {
                status,
                position_sec,
                duration_sec,
                updated_at: now_unix_ms(),
                ..self.metadata.clone()
            }
        }
        #[cfg(not(windows))]
        {
            self.last_status = MediaStatus::Closed;
            build_empty_media_state()
        }
    }

    #[cfg(windows)]
    fn refresh_metadata(&mut self, session: &GlobalSystemMediaTransportControlsSession) {
        let Some(props) = session
            .TryGetMediaPropertiesAsync()
            .ok()
            .and_then(|op| await_winrt(op, WINRT_TIMEOUT))
        else {
            return;
        };
        let title = props
            .Title()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
        let artist = props
            .Artist()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
        let album = props
            .AlbumTitle()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
        let thumbnail = self.resolve_thumbnail(&title, &artist, &album, props.Thumbnail().ok());
        self.metadata.title = title;
        self.metadata.artist = artist;
        self.metadata.album = album;
        (
            self.metadata.thumbnail_base64,
            self.metadata.dominant_color_hex,
        ) = thumbnail
            .map(|thumb| (Some(thumb.data_url), Some(thumb.dominant_color_hex)))
            .unwrap_or_default();
    }

    #[cfg(windows)]
    fn read_playback(
        session: &GlobalSystemMediaTransportControlsSession,
    ) -> (MediaStatus, f64, f64) {
        let status = session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(map_playback_status)
            .unwrap_or(MediaStatus::Closed);
        let (position, duration) = session
            .GetTimelineProperties()
            .map(|timeline| {
                interpolate_timeline_seconds(
                    timeline.StartTime().map(|t| t.Duration).unwrap_or(0),
                    timeline.EndTime().map(|t| t.Duration).unwrap_or(0),
                    timeline.Position().map(|t| t.Duration).unwrap_or(0),
                    timeline
                        .LastUpdatedTime()
                        .map(|dt| dt.UniversalTime)
                        .unwrap_or(0),
                    now_windows_universal_time_100ns(),
                    status,
                )
            })
            .unwrap_or_default();
        (status, safe_round(position, 2), safe_round(duration, 2))
    }

    pub fn execute_command(&mut self, action: MediaAction, position_sec: f64) -> bool {
        #[cfg(windows)]
        {
            if self.manager.is_none() {
                self.initialize_sync();
            } else if self.active_session.is_none() {
                self.attach_best_session(None);
            }

            let Some(session) = self.active_session.clone() else {
                return false;
            };

            let op_res = match action {
                MediaAction::PlayPause => session.TryTogglePlayPauseAsync(),
                MediaAction::Next => session.TrySkipNextAsync(),
                MediaAction::Prev => session.TrySkipPreviousAsync(),
                MediaAction::Seek => {
                    let clamped = if position_sec.is_finite() {
                        position_sec.max(0.0)
                    } else {
                        0.0
                    };
                    let ticks = (clamped * TICKS_PER_SECOND).round() as i64;
                    session.TryChangePlaybackPositionAsync(ticks)
                }
            };

            match op_res {
                Ok(op) => await_winrt(op, WINRT_TIMEOUT).unwrap_or(false),
                Err(_) => false,
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (action, position_sec);
            false
        }
    }

    #[cfg(windows)]
    fn attach_best_session(&mut self, event_tx: Option<&mpsc::Sender<SmtcWorkerMsg>>) {
        let Some(ref manager) = self.manager else {
            return;
        };

        let chosen = select_best_session(manager);
        let same_session = match (&chosen, &self.active_session) {
            (Some(a), Some(b)) => {
                let a_raw: Result<IInspectable, _> = windows::core::Interface::cast(a);
                let b_raw: Result<IInspectable, _> = windows::core::Interface::cast(b);
                match (a_raw, b_raw) {
                    (Ok(ai), Ok(bi)) => ai == bi,
                    _ => false,
                }
            }
            (None, None) => true,
            _ => false,
        };
        if same_session {
            return;
        }

        self.detach_session_handlers();
        self.active_session = chosen;
        self.metadata = build_empty_media_state();
        self.metadata_dirty = Arc::new(AtomicBool::new(true));

        if let Some(ref session) = self.active_session {
            self.metadata.source_app = session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();
            self.metadata.is_spotify = self
                .metadata
                .source_app
                .to_ascii_lowercase()
                .contains("spotify");
            let tx_props = event_tx.cloned();
            let dirty = Arc::clone(&self.metadata_dirty);
            if let Ok(token) = session.MediaPropertiesChanged(&TypedEventHandler::<
                GlobalSystemMediaTransportControlsSession,
                MediaPropertiesChangedEventArgs,
            >::new(move |_, _| {
                dirty.store(true, Ordering::Release);
                if let Some(tx) = &tx_props {
                    let _ = tx.send(SmtcWorkerMsg::MediaPropertiesChanged);
                }
                Ok(())
            })) {
                self.session_tokens.media_props = Some(token);
            }
        }

        if let (Some(ref session), Some(tx)) = (&self.active_session, event_tx) {
            let tx_playback = tx.clone();
            if let Ok(token) = session.PlaybackInfoChanged(&TypedEventHandler::<
                GlobalSystemMediaTransportControlsSession,
                PlaybackInfoChangedEventArgs,
            >::new(move |_, _| {
                let _ = tx_playback.send(SmtcWorkerMsg::PlaybackInfoChanged);
                Ok(())
            })) {
                self.session_tokens.playback_info = Some(token);
            }

            let tx_timeline = tx.clone();
            if let Ok(token) =
                session.TimelinePropertiesChanged(&TypedEventHandler::<
                    GlobalSystemMediaTransportControlsSession,
                    TimelinePropertiesChangedEventArgs,
                >::new(move |_, _| {
                    let _ = tx_timeline.send(SmtcWorkerMsg::TimelinePropertiesChanged);
                    Ok(())
                }))
            {
                self.session_tokens.timeline_props = Some(token);
            }
        }
    }

    #[cfg(windows)]
    fn detach_session_handlers(&mut self) {
        if let Some(ref session) = self.active_session {
            if let Some(tok) = self.session_tokens.media_props.take() {
                let _ = session.RemoveMediaPropertiesChanged(tok);
            }
            if let Some(tok) = self.session_tokens.playback_info.take() {
                let _ = session.RemovePlaybackInfoChanged(tok);
            }
            if let Some(tok) = self.session_tokens.timeline_props.take() {
                let _ = session.RemoveTimelinePropertiesChanged(tok);
            }
        }
    }

    #[cfg(windows)]
    fn detach_all_handlers(&mut self) {
        self.detach_session_handlers();
        if let Some(ref manager) = self.manager {
            if let Some(tok) = self.manager_token.take() {
                let _ = manager.RemoveSessionsChanged(tok);
            }
        }
        self.active_session = None;
        self.manager = None;
    }

    #[cfg(windows)]
    fn resolve_thumbnail(
        &mut self,
        title: &str,
        artist: &str,
        album: &str,
        thumb_ref: Option<IRandomAccessStreamReference>,
    ) -> Option<CachedThumbnail> {
        let key = format!("{title}|{artist}|{album}");
        if let Some(cached) = self.cache.get(&key) {
            return Some(cached);
        }

        let thumb_ref = thumb_ref?;
        let open_op = thumb_ref.OpenReadAsync().ok()?;
        let stream = await_winrt(open_op, WINRT_TIMEOUT)?;
        let size = stream.Size().ok()?;
        if size == 0 || size > MAX_THUMBNAIL_BYTES {
            return None;
        }
        let size_u32 = u32::try_from(size).ok()?;
        let content_type = stream
            .ContentType()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();

        let input = stream.GetInputStreamAt(0).ok()?;
        let reader = DataReader::CreateDataReader(&input).ok()?;
        let load_op = reader.LoadAsync(size_u32).ok()?;
        let load_async: IAsyncOperation<u32> = windows::core::Interface::cast(&load_op).ok()?;
        let loaded = await_winrt(load_async, WINRT_TIMEOUT)?;
        if loaded == 0 {
            return None;
        }

        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;

        let cached = build_cached_thumbnail(&bytes, &content_type);
        self.cache.insert(key, cached.clone());
        Some(cached)
    }
}

#[cfg(windows)]
impl Drop for SmtcMonitor {
    fn drop(&mut self) {
        self.detach_all_handlers();
    }
}

fn build_cached_thumbnail(bytes: &[u8], content_type: &str) -> CachedThumbnail {
    let mime = detect_image_mime(bytes, content_type);
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    let data_url = format!("data:{mime};base64,{b64}");
    let dominant_color_hex = extract_dominant_color_hex(bytes);
    CachedThumbnail {
        data_url,
        dominant_color_hex,
    }
}

pub(crate) fn detect_image_mime<'a>(bytes: &[u8], content_type: &'a str) -> &'a str {
    if bytes.len() >= 8
        && bytes[0] == 0x89
        && bytes[1] == 0x50
        && bytes[2] == 0x4E
        && bytes[3] == 0x47
    {
        return "image/png";
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.len() >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4D {
        return "image/bmp";
    }
    if content_type.len() >= 6 && content_type[..6].eq_ignore_ascii_case("image/") {
        return content_type;
    }
    "image/jpeg"
}

pub(crate) fn interpolate_timeline_seconds(
    start_100ns: i64,
    end_100ns: i64,
    position_100ns: i64,
    last_updated_100ns: i64,
    now_universal_100ns: i64,
    status: MediaStatus,
) -> (f64, f64) {
    let duration_sec = ((end_100ns.saturating_sub(start_100ns)) as f64 / TICKS_PER_SECOND).max(0.0);
    let mut position_sec =
        ((position_100ns.saturating_sub(start_100ns)) as f64 / TICKS_PER_SECOND).max(0.0);

    if status == MediaStatus::Playing && last_updated_100ns > 0 {
        let elapsed_sec =
            (now_universal_100ns.saturating_sub(last_updated_100ns)) as f64 / TICKS_PER_SECOND;
        if elapsed_sec > 0.0 && elapsed_sec < 3600.0 {
            position_sec += elapsed_sec;
        }
    }

    if duration_sec > 0.0 && position_sec > duration_sec {
        position_sec = duration_sec;
    }

    (position_sec, duration_sec)
}

fn now_windows_universal_time_100ns() -> i64 {
    let unix_100ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| (d.as_nanos() / 100) as i64)
        .unwrap_or(0);
    unix_100ns.saturating_add(UNIX_TO_WINDOWS_EPOCH_100NS)
}

pub fn build_empty_media_state() -> MediaState {
    MediaState {
        source_app: String::new(),
        is_spotify: false,
        title: String::new(),
        artist: String::new(),
        album: String::new(),
        status: MediaStatus::Closed,
        position_sec: 0.0,
        duration_sec: 0.0,
        thumbnail_base64: None,
        dominant_color_hex: None,
        updated_at: now_unix_ms(),
    }
}

#[cfg(windows)]
fn map_playback_status(
    status: GlobalSystemMediaTransportControlsSessionPlaybackStatus,
) -> MediaStatus {
    match status {
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => MediaStatus::Playing,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused
        | GlobalSystemMediaTransportControlsSessionPlaybackStatus::Opened
        | GlobalSystemMediaTransportControlsSessionPlaybackStatus::Changing => MediaStatus::Paused,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped => MediaStatus::Stopped,
        _ => MediaStatus::Closed,
    }
}

#[cfg(windows)]
fn select_best_session(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
) -> Option<GlobalSystemMediaTransportControlsSession> {
    let Ok(sessions) = manager.GetSessions() else {
        return manager.GetCurrentSession().ok();
    };
    let count = sessions.Size().unwrap_or(0);
    if count == 0 {
        return manager.GetCurrentSession().ok();
    }

    let mut first_active: Option<GlobalSystemMediaTransportControlsSession> = None;
    let mut first_playing: Option<GlobalSystemMediaTransportControlsSession> = None;

    for idx in 0..count {
        let Ok(session) = sessions.GetAt(idx) else {
            continue;
        };
        let app_id = session
            .SourceAppUserModelId()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default();
        if app_id.to_ascii_lowercase().contains("spotify") {
            return Some(session);
        }
        if first_active.is_none() {
            first_active = Some(session.clone());
        }
        if first_playing.is_none() {
            if let Ok(info) = session.GetPlaybackInfo() {
                if info.PlaybackStatus().ok()
                    == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                {
                    first_playing = Some(session);
                }
            }
        }
    }

    if first_playing.is_some() {
        return first_playing;
    }

    manager.GetCurrentSession().ok().or(first_active)
}

enum SmtcWorkerMsg {
    #[cfg(windows)]
    SessionsChanged,
    #[cfg(windows)]
    MediaPropertiesChanged,
    #[cfg(windows)]
    PlaybackInfoChanged,
    #[cfg(windows)]
    TimelinePropertiesChanged,
    ExecuteCommand {
        action: MediaAction,
        position_sec: f64,
    },
    GetSnapshot(mpsc::SyncSender<MediaState>),
    SetPaused(bool),
    Shutdown,
}

pub struct SmtcService {
    tx: Mutex<Option<mpsc::Sender<SmtcWorkerMsg>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl SmtcService {
    pub fn start<F>(on_media: F) -> Self
    where
        F: Fn(MediaState) + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<SmtcWorkerMsg>();
        let worker_tx = tx.clone();

        let worker = thread::Builder::new()
            .name("liquid-smtc".to_string())
            .spawn(move || {
                let mut monitor = SmtcMonitor::new();
                #[cfg(windows)]
                {
                    if let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                    {
                        monitor.manager = await_winrt(op, WINRT_TIMEOUT);
                        if let Some(ref manager) = monitor.manager {
                            let tx_sessions = worker_tx.clone();
                            if let Ok(token) = manager.SessionsChanged(&TypedEventHandler::<
                                GlobalSystemMediaTransportControlsSessionManager,
                                SessionsChangedEventArgs,
                            >::new(
                                move |_, _| {
                                    let _ = tx_sessions.send(SmtcWorkerMsg::SessionsChanged);
                                    Ok(())
                                },
                            )) {
                                monitor.manager_token = Some(token);
                            }
                        }
                        monitor.attach_best_session(Some(&worker_tx));
                    }
                }
                #[cfg(not(windows))]
                let _ = &worker_tx;

                let mut paused = false;
                let emit_snapshot = |monitor: &mut SmtcMonitor| {
                    let snapshot = monitor.get_snapshot();
                    let playback = (
                        snapshot.status,
                        snapshot.position_sec,
                        snapshot.duration_sec,
                    );
                    on_media(snapshot);
                    (Instant::now(), playback)
                };
                let (mut last_emit, mut last_playback) = emit_snapshot(&mut monitor);

                loop {
                    let wait_timeout = if !paused && monitor.last_status == MediaStatus::Playing {
                        HEARTBEAT_INTERVAL
                    } else {
                        Duration::from_secs(3600)
                    };

                    let emit = match rx.recv_timeout(wait_timeout) {
                        Ok(SmtcWorkerMsg::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                            break
                        }
                        Ok(SmtcWorkerMsg::SetPaused(value)) => {
                            let resumed = paused && !value;
                            paused = value;
                            resumed
                        }
                        #[cfg(windows)]
                        Ok(SmtcWorkerMsg::SessionsChanged) => {
                            monitor.attach_best_session(Some(&worker_tx));
                            monitor.metadata_dirty.store(true, Ordering::Release);
                            true
                        }
                        #[cfg(windows)]
                        Ok(SmtcWorkerMsg::MediaPropertiesChanged)
                        | Ok(SmtcWorkerMsg::PlaybackInfoChanged) => true,
                        #[cfg(windows)]
                        Ok(SmtcWorkerMsg::TimelinePropertiesChanged) => {
                            last_emit.elapsed() >= TIMELINE_DEBOUNCE
                        }
                        Ok(SmtcWorkerMsg::ExecuteCommand {
                            action,
                            position_sec,
                        }) => {
                            let _ = monitor.execute_command(action, position_sec);
                            thread::sleep(Duration::from_millis(80));
                            true
                        }
                        Ok(SmtcWorkerMsg::GetSnapshot(reply)) => {
                            let _ = reply.send(monitor.get_snapshot());
                            false
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            #[cfg(windows)]
                            if !paused && monitor.last_status == MediaStatus::Playing {
                                if let Some(session) = &monitor.active_session {
                                    let (status, position, duration) =
                                        SmtcMonitor::read_playback(session);
                                    let (old_status, old_pos, old_duration) = last_playback;
                                    let expected = if old_duration > 0.0 {
                                        (old_pos + last_emit.elapsed().as_secs_f64())
                                            .min(old_duration)
                                    } else {
                                        old_pos
                                    };
                                    if status != old_status
                                        || duration != old_duration
                                        || (position - expected).abs() > 1.0
                                    {
                                        (last_emit, last_playback) = emit_snapshot(&mut monitor);
                                    }
                                }
                            }
                            false
                        }
                    };
                    if emit && !paused {
                        (last_emit, last_playback) = emit_snapshot(&mut monitor);
                    }
                }
            })
            .ok();

        Self {
            tx: Mutex::new(Some(tx)),
            worker: Mutex::new(worker),
        }
    }

    pub fn execute_command(&self, action: MediaAction, position_sec: f64) {
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(SmtcWorkerMsg::ExecuteCommand {
                    action,
                    position_sec,
                });
            }
        }
    }

    pub fn get_snapshot(&self) -> MediaState {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        if let Ok(guard) = self.tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(SmtcWorkerMsg::GetSnapshot(reply_tx));
            }
        }
        reply_rx
            .recv_timeout(Duration::from_secs(3))
            .unwrap_or_else(|_| build_empty_media_state())
    }

    pub fn set_paused(&self, paused: bool) {
        if let Ok(guard) = self.tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(SmtcWorkerMsg::SetPaused(paused));
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(SmtcWorkerMsg::Shutdown);
            }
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

impl Drop for SmtcService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_interpolation_advances_only_while_playing_and_clamps_to_duration() {
        let start = 0i64;
        let end = 180 * 10_000_000i64; // 180s
        let pos = 30 * 10_000_000i64; // 30s
        let last_upd = 1_000_000_000i64;
        let now = last_upd + 5 * 10_000_000i64; // +5s

        let (p_play, d_play) =
            interpolate_timeline_seconds(start, end, pos, last_upd, now, MediaStatus::Playing);
        assert!((p_play - 35.0).abs() < 1e-6);
        assert!((d_play - 180.0).abs() < 1e-6);

        let (p_pause, _) =
            interpolate_timeline_seconds(start, end, pos, last_upd, now, MediaStatus::Paused);
        assert!((p_pause - 30.0).abs() < 1e-6);

        // Clamped to duration when elapsed pushes past end
        let far_now = last_upd + 300 * 10_000_000i64;
        let (p_clamped, _) =
            interpolate_timeline_seconds(start, end, pos, last_upd, far_now, MediaStatus::Playing);
        assert!((p_clamped - 180.0).abs() < 1e-6);
    }

    #[test]
    fn mime_detection_sniffs_png_webp_bmp_and_content_type_fallback() {
        assert_eq!(
            detect_image_mime(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], ""),
            "image/png"
        );
        assert_eq!(detect_image_mime(b"RIFF1234WEBPxxxx", ""), "image/webp");
        assert_eq!(detect_image_mime(b"BM\x00\x00", ""), "image/bmp");
        assert_eq!(
            detect_image_mime(b"\xFF\xD8\xFF", "image/avif"),
            "image/avif"
        );
        assert_eq!(detect_image_mime(b"\xFF\xD8\xFF", ""), "image/jpeg");
    }

    #[test]
    fn thumbnail_cache_evicts_oldest_beyond_24_entries() {
        let mut cache = ThumbnailCache::default();
        for i in 0..30 {
            cache.insert(
                format!("song-{i}|artist|album"),
                CachedThumbnail {
                    data_url: format!("data:image/jpeg;base64,{i}"),
                    dominant_color_hex: "#6366f1".to_string(),
                },
            );
        }
        assert_eq!(cache.entries.len(), THUMBNAIL_CACHE_CAPACITY);
        assert!(cache.get("song-0|artist|album").is_none());
        assert!(cache.get("song-29|artist|album").is_some());
    }

    #[cfg(windows)]
    #[test]
    fn live_windows_smtc_snapshot_smoke() {
        let mut mon = SmtcMonitor::new();
        mon.initialize_sync();
        let snap = mon.get_snapshot();
        assert!(snap.updated_at > 0);
        assert!(snap.position_sec >= 0.0);
        assert!(snap.duration_sec >= 0.0);
        if snap.thumbnail_base64.is_some() {
            assert!(snap.dominant_color_hex.is_some());
        }
    }
}

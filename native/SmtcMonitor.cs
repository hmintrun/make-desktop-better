using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using Windows.Foundation;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace LiquidBridge
{
    internal sealed class SmtcMonitor : IDisposable
    {
        private readonly bool _emitEvents;
        private readonly object _sync = new object();
        private readonly Dictionary<string, string> _thumbnailCache = new Dictionary<string, string>();

        private GlobalSystemMediaTransportControlsSessionManager _manager;
        private GlobalSystemMediaTransportControlsSession _activeSession;
        private Timer _heartbeatTimer;
        private bool _disposed;
        private string _lastStatus = "Closed";
        private DateTime _lastEmitUtc = DateTime.MinValue;

        public SmtcMonitor(bool emitEvents)
        {
            _emitEvents = emitEvents;
        }

        private static T AwaitWinRt<T>(IAsyncOperation<T> op)
        {
            if (op == null)
            {
                return default(T);
            }
            using (ManualResetEventSlim done = new ManualResetEventSlim(false))
            {
                op.Completed = delegate(IAsyncOperation<T> asyncInfo, AsyncStatus status)
                {
                    done.Set();
                };
                if (op.Status == AsyncStatus.Started)
                {
                    done.Wait(10000);
                }
            }
            return op.GetResults();
        }

        public void InitializeSync()
        {
            try
            {
                _manager = AwaitWinRt(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
                AttachBestSession();
            }
            catch (Exception ex)
            {
                if (_emitEvents)
                {
                    Program.EmitError("smtc", ex.Message);
                }
            }
        }

        public void Start()
        {
            Thread initThread = new Thread(delegate()
            {
                try
                {
                    _manager = AwaitWinRt(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
                    if (_manager != null)
                    {
                        _manager.SessionsChanged += OnSessionsChanged;
                        AttachBestSession();
                        EmitCurrentSnapshot();
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("smtc", ex.Message);
                }
            });
            initThread.IsBackground = true;
            initThread.Start();

            _heartbeatTimer = new Timer(delegate(object state)
            {
                if (_disposed)
                {
                    return;
                }
                bool shouldEmit = false;
                lock (_sync)
                {
                    if (string.Equals(_lastStatus, "Playing", StringComparison.Ordinal) &&
                        (DateTime.UtcNow - _lastEmitUtc).TotalMilliseconds >= 850.0)
                    {
                        shouldEmit = true;
                    }
                }
                if (shouldEmit)
                {
                    EmitCurrentSnapshot();
                }
            }, null, 1000, 1000);
        }

        private void OnSessionsChanged(GlobalSystemMediaTransportControlsSessionManager sender, SessionsChangedEventArgs args)
        {
            AttachBestSession();
            EmitCurrentSnapshot();
        }

        private void OnMediaPropertiesChanged(GlobalSystemMediaTransportControlsSession sender, MediaPropertiesChangedEventArgs args)
        {
            EmitCurrentSnapshot();
        }

        private void OnPlaybackInfoChanged(GlobalSystemMediaTransportControlsSession sender, PlaybackInfoChangedEventArgs args)
        {
            EmitCurrentSnapshot();
        }

        private void OnTimelinePropertiesChanged(GlobalSystemMediaTransportControlsSession sender, TimelinePropertiesChangedEventArgs args)
        {
            lock (_sync)
            {
                if ((DateTime.UtcNow - _lastEmitUtc).TotalMilliseconds < 450.0)
                {
                    return;
                }
            }
            EmitCurrentSnapshot();
        }

        private void AttachBestSession()
        {
            lock (_sync)
            {
                if (_disposed || _manager == null)
                {
                    return;
                }

                GlobalSystemMediaTransportControlsSession chosen = SelectBestSession(_manager);
                if (ReferenceEquals(chosen, _activeSession))
                {
                    return;
                }

                if (_activeSession != null)
                {
                    try
                    {
                        _activeSession.MediaPropertiesChanged -= OnMediaPropertiesChanged;
                        _activeSession.PlaybackInfoChanged -= OnPlaybackInfoChanged;
                        _activeSession.TimelinePropertiesChanged -= OnTimelinePropertiesChanged;
                    }
                    catch
                    {
                    }
                }

                _activeSession = chosen;
                if (_activeSession != null && _emitEvents)
                {
                    _activeSession.MediaPropertiesChanged += OnMediaPropertiesChanged;
                    _activeSession.PlaybackInfoChanged += OnPlaybackInfoChanged;
                    _activeSession.TimelinePropertiesChanged += OnTimelinePropertiesChanged;
                }
            }
        }

        private static GlobalSystemMediaTransportControlsSession SelectBestSession(GlobalSystemMediaTransportControlsSessionManager manager)
        {
            IReadOnlyList<GlobalSystemMediaTransportControlsSession> sessions = manager.GetSessions();
            if (sessions == null || sessions.Count == 0)
            {
                return manager.GetCurrentSession();
            }

            GlobalSystemMediaTransportControlsSession firstActive = null;
            GlobalSystemMediaTransportControlsSession firstPlaying = null;

            for (int i = 0; i < sessions.Count; i++)
            {
                GlobalSystemMediaTransportControlsSession s = sessions[i];
                if (s == null)
                {
                    continue;
                }
                string appId = s.SourceAppUserModelId ?? "";
                if (appId.IndexOf("spotify", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return s;
                }
                if (firstActive == null)
                {
                    firstActive = s;
                }
                try
                {
                    GlobalSystemMediaTransportControlsSessionPlaybackInfo info = s.GetPlaybackInfo();
                    if (info != null && info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing && firstPlaying == null)
                    {
                        firstPlaying = s;
                    }
                }
                catch
                {
                }
            }

            if (firstPlaying != null)
            {
                return firstPlaying;
            }
            GlobalSystemMediaTransportControlsSession current = manager.GetCurrentSession();
            return current ?? firstActive;
        }

        private void EmitCurrentSnapshot()
        {
            if (!_emitEvents || _disposed)
            {
                return;
            }
            lock (_sync)
            {
                _lastEmitUtc = DateTime.UtcNow;
            }
            Dictionary<string, object> snapshot = GetSnapshot();
            Program.EmitEnvelope("media", snapshot);
        }

        public Dictionary<string, object> GetSnapshot()
        {
            GlobalSystemMediaTransportControlsSession session;
            lock (_sync)
            {
                if (_manager != null && _activeSession == null)
                {
                    AttachBestSession();
                }
                session = _activeSession;
            }

            if (session == null)
            {
                lock (_sync)
                {
                    _lastStatus = "Closed";
                }
                return BuildEmptySnapshot();
            }

            try
            {
                string sourceApp = session.SourceAppUserModelId ?? "";
                bool isSpotify = sourceApp.IndexOf("spotify", StringComparison.OrdinalIgnoreCase) >= 0;

                GlobalSystemMediaTransportControlsSessionPlaybackInfo playback = session.GetPlaybackInfo();
                string status = MapStatus(playback != null ? playback.PlaybackStatus : GlobalSystemMediaTransportControlsSessionPlaybackStatus.Closed);

                string title = "";
                string artist = "";
                string album = "";
                string thumbnailBase64 = null;

                GlobalSystemMediaTransportControlsSessionMediaProperties props = null;
                try
                {
                    props = AwaitWinRt(session.TryGetMediaPropertiesAsync());
                }
                catch
                {
                }

                if (props != null)
                {
                    title = props.Title ?? "";
                    artist = props.Artist ?? "";
                    album = props.AlbumTitle ?? "";
                    thumbnailBase64 = ResolveThumbnail(title, artist, album, props.Thumbnail);
                }

                double positionSec = 0.0;
                double durationSec = 0.0;
                try
                {
                    GlobalSystemMediaTransportControlsSessionTimelineProperties timeline = session.GetTimelineProperties();
                    if (timeline != null)
                    {
                        durationSec = Math.Max(0.0, (timeline.EndTime - timeline.StartTime).TotalSeconds);
                        positionSec = Math.Max(0.0, (timeline.Position - timeline.StartTime).TotalSeconds);
                        if (string.Equals(status, "Playing", StringComparison.Ordinal) &&
                            timeline.LastUpdatedTime != DateTimeOffset.MinValue)
                        {
                            double elapsed = (DateTimeOffset.UtcNow - timeline.LastUpdatedTime).TotalSeconds;
                            if (elapsed > 0.0 && elapsed < 3600.0)
                            {
                                positionSec += elapsed;
                            }
                        }
                        if (durationSec > 0.0 && positionSec > durationSec)
                        {
                            positionSec = durationSec;
                        }
                    }
                }
                catch
                {
                }

                lock (_sync)
                {
                    _lastStatus = status;
                }

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["sourceApp"] = sourceApp;
                data["isSpotify"] = isSpotify;
                data["title"] = title;
                data["artist"] = artist;
                data["album"] = album;
                data["status"] = status;
                data["positionSec"] = Program.SafeDouble(positionSec, 2);
                data["durationSec"] = Program.SafeDouble(durationSec, 2);
                data["thumbnailBase64"] = thumbnailBase64;
                data["updatedAt"] = Program.NowUnixMs();
                return data;
            }
            catch
            {
                lock (_sync)
                {
                    _activeSession = null;
                    _lastStatus = "Closed";
                }
                return BuildEmptySnapshot();
            }
        }

        private string ResolveThumbnail(string title, string artist, string album, IRandomAccessStreamReference thumbRef)
        {
            string key = string.Format("{0}|{1}|{2}", title, artist, album);
            lock (_sync)
            {
                string cached;
                if (_thumbnailCache.TryGetValue(key, out cached) && !string.IsNullOrEmpty(cached))
                {
                    return cached;
                }
            }

            if (thumbRef == null)
            {
                return null;
            }

            try
            {
                using (IRandomAccessStreamWithContentType stream = AwaitWinRt(thumbRef.OpenReadAsync()))
                {
                    if (stream == null || stream.Size == 0 || stream.Size > 10485760UL)
                    {
                        return null;
                    }
                    uint size = (uint)stream.Size;
                    using (IInputStream input = stream.GetInputStreamAt(0))
                    using (DataReader reader = new DataReader(input))
                    {
                        uint loaded = AwaitWinRt(reader.LoadAsync(size));
                        if (loaded == 0)
                        {
                            return null;
                        }
                        byte[] bytes = new byte[loaded];
                        reader.ReadBytes(bytes);
                        string mime = DetectImageMime(bytes, stream.ContentType);
                        string dataUrl = string.Format("data:{0};base64,{1}", mime, Convert.ToBase64String(bytes));
                        lock (_sync)
                        {
                            if (_thumbnailCache.Count >= 24)
                            {
                                _thumbnailCache.Clear();
                            }
                            _thumbnailCache[key] = dataUrl;
                        }
                        return dataUrl;
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        private static string DetectImageMime(byte[] bytes, string contentType)
        {
            if (bytes.Length >= 8 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47)
            {
                return "image/png";
            }
            if (bytes.Length >= 12 && bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
                bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50)
            {
                return "image/webp";
            }
            if (bytes.Length >= 2 && bytes[0] == 0x42 && bytes[1] == 0x4D)
            {
                return "image/bmp";
            }
            if (!string.IsNullOrEmpty(contentType) && contentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
            {
                return contentType;
            }
            return "image/jpeg";
        }

        private static string MapStatus(GlobalSystemMediaTransportControlsSessionPlaybackStatus status)
        {
            switch (status)
            {
                case GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing:
                    return "Playing";
                case GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused:
                case GlobalSystemMediaTransportControlsSessionPlaybackStatus.Opened:
                case GlobalSystemMediaTransportControlsSessionPlaybackStatus.Changing:
                    return "Paused";
                case GlobalSystemMediaTransportControlsSessionPlaybackStatus.Stopped:
                    return "Stopped";
                default:
                    return "Closed";
            }
        }

        private static Dictionary<string, object> BuildEmptySnapshot()
        {
            Dictionary<string, object> data = new Dictionary<string, object>();
            data["sourceApp"] = "";
            data["isSpotify"] = false;
            data["title"] = "";
            data["artist"] = "";
            data["album"] = "";
            data["status"] = "Closed";
            data["positionSec"] = 0.0;
            data["durationSec"] = 0.0;
            data["thumbnailBase64"] = null;
            data["updatedAt"] = Program.NowUnixMs();
            return data;
        }

        public void ExecuteCommand(string action, double positionSec)
        {
            GlobalSystemMediaTransportControlsSession session;
            lock (_sync)
            {
                if (_manager != null && _activeSession == null)
                {
                    AttachBestSession();
                }
                session = _activeSession;
            }

            if (session == null)
            {
                return;
            }

            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                try
                {
                    if (string.Equals(action, "playPause", StringComparison.OrdinalIgnoreCase))
                    {
                        AwaitWinRt(session.TryTogglePlayPauseAsync());
                    }
                    else if (string.Equals(action, "next", StringComparison.OrdinalIgnoreCase))
                    {
                        AwaitWinRt(session.TrySkipNextAsync());
                    }
                    else if (string.Equals(action, "prev", StringComparison.OrdinalIgnoreCase))
                    {
                        AwaitWinRt(session.TrySkipPreviousAsync());
                    }
                    else if (string.Equals(action, "seek", StringComparison.OrdinalIgnoreCase))
                    {
                        long ticks = TimeSpan.FromSeconds(Math.Max(0.0, positionSec)).Ticks;
                        AwaitWinRt(session.TryChangePlaybackPositionAsync(ticks));
                    }
                    Thread.Sleep(80);
                    EmitCurrentSnapshot();
                }
                catch (Exception ex)
                {
                    Program.EmitError("smtc", ex.Message);
                }
            });
        }

        public void Dispose()
        {
            _disposed = true;
            if (_heartbeatTimer != null)
            {
                _heartbeatTimer.Dispose();
                _heartbeatTimer = null;
            }
            lock (_sync)
            {
                if (_activeSession != null)
                {
                    try
                    {
                        _activeSession.MediaPropertiesChanged -= OnMediaPropertiesChanged;
                        _activeSession.PlaybackInfoChanged -= OnPlaybackInfoChanged;
                        _activeSession.TimelinePropertiesChanged -= OnTimelinePropertiesChanged;
                    }
                    catch
                    {
                    }
                    _activeSession = null;
                }
                if (_manager != null)
                {
                    try
                    {
                        _manager.SessionsChanged -= OnSessionsChanged;
                    }
                    catch
                    {
                    }
                    _manager = null;
                }
            }
        }
    }
}

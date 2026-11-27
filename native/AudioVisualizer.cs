using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace LiquidBridge
{
    internal sealed class AudioVisualizer : IDisposable
    {
        private const int CLSCTX_ALL = 23;
        private const int eRender = 0;
        private const int eMultimedia = 1;
        private const int DEVICE_STATE_ACTIVE = 1;
        private const int AUDCLNT_SHAREMODE_SHARED = 0;
        private const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x00000002;
        private const int FftSize = 256;
        private const int BandCount = 16;

        private static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
        private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
        private static readonly Guid IID_IAudioMeterInformation = new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");
        private static readonly Guid IID_IAudioEndpointVolume = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_PCM = new Guid("00000001-0000-0010-8000-00aa00389b71");

        [ComImport]
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
            int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
            int RegisterEndpointNotificationCallback(IntPtr pClient);
            int UnregisterEndpointNotificationCallback(IntPtr pClient);
        }

        [ComImport]
        [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            int Activate([In] ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
            int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            int GetState(out int pdwState);
        }

        [ComImport]
        [Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClient
        {
            int Initialize(int ShareMode, int StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
            int GetBufferSize(out uint pNumBufferFrames);
            int GetStreamLatency(out long phnsLatency);
            int GetCurrentPadding(out uint pNumPaddingFrames);
            int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
            int GetMixFormat(out IntPtr ppDeviceFormat);
            int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
            int Start();
            int Stop();
            int Reset();
            int SetEventHandle(IntPtr eventHandle);
            int GetService([In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        }

        [ComImport]
        [Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioCaptureClient
        {
            int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
            int ReleaseBuffer(uint NumFramesRead);
            int GetNextPacketSize(out uint pNumFramesInNextPacket);
        }

        [ComImport]
        [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioMeterInformation
        {
            int GetPeakValue(out float pfPeak);
            int GetMeteringChannelCount(out uint pnChannelCount);
            int GetChannelsPeakValues(uint u32ChannelCount, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] float[] afPeakValues);
            int QueryHardwareSupport(out uint pdwHardwareSupportMask);
        }

        [ComImport]
        [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioEndpointVolume
        {
            int RegisterControlChangeNotify(IntPtr pNotify);
            int UnregisterControlChangeNotify(IntPtr pNotify);
            int GetChannelCount(out uint pnChannelCount);
            int SetMasterVolumeLevel(float fLevelDB, IntPtr pguidEventContext);
            int SetMasterVolumeLevelScalar(float fLevel, IntPtr pguidEventContext);
            int GetMasterVolumeLevel(out float pfLevelDB);
            int GetMasterVolumeLevelScalar(out float pfLevel);
            int SetChannelVolumeLevel(uint nChannel, float fLevelDB, IntPtr pguidEventContext);
            int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, IntPtr pguidEventContext);
            int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
            int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, IntPtr pguidEventContext);
            int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
            int GetVolumeStepInfo(out uint pnStep, out uint pnStepCount);
            int VolumeStepUp(IntPtr pguidEventContext);
            int VolumeStepDown(IntPtr pguidEventContext);
            int QueryHardwareSupport(out uint pdwHardwareSupportMask);
            int GetVolumeRange(out float pflVolumeMindB, out float pflVolumeMaxdB, out float pflVolumeIncrementdB);
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        private readonly bool _emitEvents;
        private readonly object _comLock = new object();
        private readonly double[] _hannWindow = new double[FftSize];
        private readonly float[] _ringBuffer = new float[FftSize];
        private readonly double[] _fftReal = new double[FftSize];
        private readonly double[] _fftImag = new double[FftSize];
        private readonly double[] _smoothedBands = new double[BandCount];

        private int _ringWritePos;
        private double _smoothedPeakL;
        private double _smoothedPeakR;

        private IMMDeviceEnumerator _enumerator;
        private IMMDevice _device;
        private IAudioClient _audioClient;
        private IAudioCaptureClient _captureClient;
        private IAudioMeterInformation _meterInfo;
        private IAudioEndpointVolume _endpointVolume;

        private bool _loopbackActive;
        private bool _isFloatFormat = true;
        private int _channels = 2;
        private int _bitsPerSample = 32;
        private int _blockAlign = 8;
        private int _sampleRate = 48000;

        private volatile bool _streamingEnabled;
        private volatile bool _disposed;
        private Thread _workerThread;
        private DateTime _lastReinitAttemptUtc = DateTime.MinValue;
        private int _silentStreak;
        private float _lastEmittedVol = -1f;
        private bool _lastEmittedMuted;
        private bool _hasEmittedAudio;

        public AudioVisualizer(bool emitEvents)
        {
            _emitEvents = emitEvents;
            for (int i = 0; i < FftSize; i++)
            {
                _hannWindow[i] = 0.5 * (1.0 - Math.Cos((2.0 * Math.PI * i) / (FftSize - 1)));
            }
        }

        public void InitializeSync()
        {
            InitDevices(true);
        }

        public void Start()
        {
            _workerThread = new Thread(WorkerLoop);
            _workerThread.IsBackground = true;
            _workerThread.SetApartmentState(ApartmentState.MTA);
            _workerThread.Start();
        }

        public void SetStreamingEnabled(bool enabled)
        {
            _streamingEnabled = enabled;
            if (enabled)
            {
                _silentStreak = 0;
            }
            else
            {
                for (int i = 0; i < BandCount; i++)
                {
                    _smoothedBands[i] = 0.0;
                }
                _smoothedPeakL = 0.0;
                _smoothedPeakR = 0.0;
                _silentStreak = 0;
                if (_emitEvents)
                {
                    float vol;
                    bool muted;
                    double maxBand;
                    Dictionary<string, object> payload = BuildCurrentPayload(out vol, out muted, out maxBand);
                    _lastEmittedVol = vol;
                    _lastEmittedMuted = muted;
                    _hasEmittedAudio = true;
                    Program.EmitEnvelope("audio", payload);
                }
            }
        }

        public void SetVolume(float? level, bool? mute)
        {
            lock (_comLock)
            {
                if (_endpointVolume == null)
                {
                    InitDevices(false);
                }
                if (_endpointVolume != null)
                {
                    try
                    {
                        if (level.HasValue)
                        {
                            float clamped = level.Value;
                            if (clamped < 0f) clamped = 0f;
                            if (clamped > 1f) clamped = 1f;
                            _endpointVolume.SetMasterVolumeLevelScalar(clamped, IntPtr.Zero);
                        }
                        if (mute.HasValue)
                        {
                            _endpointVolume.SetMute(mute.Value, IntPtr.Zero);
                        }
                    }
                    catch (Exception ex)
                    {
                        if (_emitEvents)
                        {
                            Program.EmitError("audio", ex.Message);
                        }
                    }
                }
            }

            if (_emitEvents)
            {
                float vol;
                bool muted;
                double maxBand;
                Dictionary<string, object> payload = BuildCurrentPayload(out vol, out muted, out maxBand);
                _lastEmittedVol = vol;
                _lastEmittedMuted = muted;
                _hasEmittedAudio = true;
                Program.EmitEnvelope("audio", payload);
            }
        }

        public Dictionary<string, object> SampleOnce()
        {
            if (_loopbackActive)
            {
                Thread.Sleep(80);
            }
            SampleFrame();
            return BuildCurrentPayload();
        }

        private void WorkerLoop()
        {
            InitDevices(true);
            if (_emitEvents)
            {
                float initVol;
                bool initMuted;
                double initMaxBand;
                Dictionary<string, object> initPayload = BuildCurrentPayload(out initVol, out initMuted, out initMaxBand);
                _lastEmittedVol = initVol;
                _lastEmittedMuted = initMuted;
                _hasEmittedAudio = true;
                Program.EmitEnvelope("audio", initPayload);
            }

            while (!_disposed)
            {
                if (!_streamingEnabled)
                {
                    DrainCapturePackets();
                    Thread.Sleep(100);
                    continue;
                }

                try
                {
                    SampleFrame();
                    if (_emitEvents)
                    {
                        EmitFrameIfActiveOrChanged();
                    }
                }
                catch (Exception ex)
                {
                    if (_emitEvents)
                    {
                        Program.EmitError("audio", ex.Message);
                    }
                }

                Thread.Sleep(66);
            }
        }

        private void EmitFrameIfActiveOrChanged()
        {
            float vol;
            bool muted;
            double maxBand;
            Dictionary<string, object> payload = BuildCurrentPayload(out vol, out muted, out maxBand);

            bool isSilent = (_smoothedPeakL < 0.002 && _smoothedPeakR < 0.002 && maxBand < 0.002);
            bool volChanged = !_hasEmittedAudio || Math.Abs(vol - _lastEmittedVol) > 0.001f || muted != _lastEmittedMuted;

            if (isSilent)
            {
                _silentStreak++;
                if (!volChanged && _silentStreak > 2)
                {
                    return;
                }
                // Snap sub-threshold residuals to exact 0 so trailing silent frames settle cleanly
                double[] zeroBands = new double[BandCount];
                payload["bands"] = zeroBands;
                payload["peakL"] = 0.0;
                payload["peakR"] = 0.0;
            }
            else
            {
                _silentStreak = 0;
            }

            _lastEmittedVol = vol;
            _lastEmittedMuted = muted;
            _hasEmittedAudio = true;
            Program.EmitEnvelope("audio", payload);
        }

        private void InitDevices(bool startLoopback)
        {
            lock (_comLock)
            {
                ReleaseComObjects();
                _lastReinitAttemptUtc = DateTime.UtcNow;

                try
                {
                    Type enumType = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
                    _enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);
                    int hr = _enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia, out _device);
                    if (hr != 0 || _device == null)
                    {
                        return;
                    }

                    Guid iidVol = IID_IAudioEndpointVolume;
                    object volObj;
                    if (_device.Activate(ref iidVol, CLSCTX_ALL, IntPtr.Zero, out volObj) == 0)
                    {
                        _endpointVolume = volObj as IAudioEndpointVolume;
                    }

                    Guid iidMeter = IID_IAudioMeterInformation;
                    object meterObj;
                    if (_device.Activate(ref iidMeter, CLSCTX_ALL, IntPtr.Zero, out meterObj) == 0)
                    {
                        _meterInfo = meterObj as IAudioMeterInformation;
                    }

                    if (startLoopback)
                    {
                        TryInitLoopbackLocked();
                    }
                }
                catch
                {
                    _loopbackActive = false;
                }
            }
        }

        private void TryInitLoopbackLocked()
        {
            try
            {
                Guid iidClient = IID_IAudioClient;
                object clientObj;
                if (_device.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out clientObj) != 0)
                {
                    _loopbackActive = false;
                    return;
                }
                _audioClient = clientObj as IAudioClient;
                if (_audioClient == null)
                {
                    _loopbackActive = false;
                    return;
                }

                IntPtr mixPtr = IntPtr.Zero;
                int hr = _audioClient.GetMixFormat(out mixPtr);
                if (hr != 0 || mixPtr == IntPtr.Zero)
                {
                    _loopbackActive = false;
                    return;
                }

                try
                {
                    WAVEFORMATEX fmt = (WAVEFORMATEX)Marshal.PtrToStructure(mixPtr, typeof(WAVEFORMATEX));
                    _channels = Math.Max(1, (int)fmt.nChannels);
                    _sampleRate = Math.Max(8000, (int)fmt.nSamplesPerSec);
                    _bitsPerSample = Math.Max(8, (int)fmt.wBitsPerSample);
                    _blockAlign = Math.Max(1, (int)fmt.nBlockAlign);

                    if (fmt.wFormatTag == 3)
                    {
                        _isFloatFormat = true;
                    }
                    else if (fmt.wFormatTag == 1)
                    {
                        _isFloatFormat = false;
                    }
                    else if (fmt.wFormatTag == 0xFFFE && fmt.cbSize >= 22)
                    {
                        IntPtr subPtr = new IntPtr(mixPtr.ToInt64() + 24);
                        byte[] guidBytes = new byte[16];
                        Marshal.Copy(subPtr, guidBytes, 0, 16);
                        Guid subFormat = new Guid(guidBytes);
                        _isFloatFormat = (subFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) ||
                                         (subFormat != KSDATAFORMAT_SUBTYPE_PCM && _bitsPerSample == 32);
                    }

                    // 100ms buffer (1,000,000 * 100ns)
                    hr = _audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000, 0, mixPtr, IntPtr.Zero);
                    if (hr != 0)
                    {
                        _loopbackActive = false;
                        return;
                    }
                }
                finally
                {
                    Marshal.FreeCoTaskMem(mixPtr);
                }

                Guid iidCapture = IID_IAudioCaptureClient;
                object capObj;
                hr = _audioClient.GetService(ref iidCapture, out capObj);
                if (hr != 0 || capObj == null)
                {
                    _loopbackActive = false;
                    return;
                }
                _captureClient = capObj as IAudioCaptureClient;
                hr = _audioClient.Start();
                _loopbackActive = (hr == 0 && _captureClient != null);
            }
            catch
            {
                _loopbackActive = false;
            }
        }

        private void DrainCapturePackets()
        {
            lock (_comLock)
            {
                if (!_loopbackActive || _captureClient == null)
                {
                    return;
                }
                try
                {
                    uint packetSize;
                    while (_captureClient.GetNextPacketSize(out packetSize) == 0 && packetSize > 0)
                    {
                        IntPtr dataPtr;
                        uint frames;
                        uint flags;
                        ulong devPos;
                        ulong qpcPos;
                        if (_captureClient.GetBuffer(out dataPtr, out frames, out flags, out devPos, out qpcPos) != 0)
                        {
                            break;
                        }
                        _captureClient.ReleaseBuffer(frames);
                    }
                }
                catch
                {
                }
            }
        }

        private void SampleFrame()
        {
            bool needReinit = false;
            bool gotLoopbackAudio = false;
            double framePeakL = 0.0;
            double framePeakR = 0.0;

            lock (_comLock)
            {
                if (_loopbackActive && _captureClient != null)
                {
                    try
                    {
                        uint packetSize;
                        int hr = _captureClient.GetNextPacketSize(out packetSize);
                        if (hr == unchecked((int)0x88890004)) // AUDCLNT_E_DEVICE_INVALIDATED
                        {
                            needReinit = true;
                        }
                        while (hr == 0 && packetSize > 0)
                        {
                            IntPtr dataPtr;
                            uint frames;
                            uint flags;
                            ulong devPos;
                            ulong qpcPos;
                            hr = _captureClient.GetBuffer(out dataPtr, out frames, out flags, out devPos, out qpcPos);
                            if (hr != 0)
                            {
                                if (hr == unchecked((int)0x88890004))
                                {
                                    needReinit = true;
                                }
                                break;
                            }

                            try
                            {
                                bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero;
                                int byteCount = (int)frames * _blockAlign;
                                if (!silent && frames > 0 && byteCount > 0)
                                {
                                    byte[] raw = new byte[byteCount];
                                    Marshal.Copy(dataPtr, raw, 0, byteCount);
                                    ConsumeAudioFrames(raw, (int)frames, ref framePeakL, ref framePeakR);
                                    gotLoopbackAudio = true;
                                }
                                else if (silent && frames > 0)
                                {
                                    for (uint f = 0; f < frames; f++)
                                    {
                                        _ringBuffer[_ringWritePos] = 0f;
                                        _ringWritePos = (_ringWritePos + 1) % FftSize;
                                    }
                                }
                            }
                            finally
                            {
                                _captureClient.ReleaseBuffer(frames);
                            }

                            hr = _captureClient.GetNextPacketSize(out packetSize);
                        }
                    }
                    catch
                    {
                        _loopbackActive = false;
                    }
                }
                else if ((DateTime.UtcNow - _lastReinitAttemptUtc).TotalSeconds > 5.0)
                {
                    needReinit = true;
                }
            }

            if (needReinit)
            {
                InitDevices(true);
            }

            if (_loopbackActive)
            {
                if (!gotLoopbackAudio)
                {
                    // Loopback delivers no packets while output is completely idle; decay ring gently
                    for (int i = 0; i < 64; i++)
                    {
                        _ringBuffer[_ringWritePos] = 0f;
                        _ringWritePos = (_ringWritePos + 1) % FftSize;
                    }
                }
                ComputeFftBands();
                _smoothedPeakL = Smooth(_smoothedPeakL, framePeakL, 0.55, 0.25);
                _smoothedPeakR = Smooth(_smoothedPeakR, framePeakR, 0.55, 0.25);
            }
            else
            {
                ReadPeakFallback();
            }
        }

        private void ConsumeAudioFrames(byte[] raw, int frames, ref double peakL, ref double peakR)
        {
            for (int f = 0; f < frames; f++)
            {
                int frameOffset = f * _blockAlign;
                double left = ReadSampleNormalized(raw, frameOffset);
                double right = _channels > 1 ? ReadSampleNormalized(raw, frameOffset + (_bitsPerSample / 8)) : left;

                double absL = Math.Abs(left);
                double absR = Math.Abs(right);
                if (absL > peakL) peakL = absL;
                if (absR > peakR) peakR = absR;

                float mono = (float)(0.5 * (left + right));
                _ringBuffer[_ringWritePos] = mono;
                _ringWritePos = (_ringWritePos + 1) % FftSize;
            }
        }

        private double ReadSampleNormalized(byte[] raw, int offset)
        {
            if (_isFloatFormat && _bitsPerSample == 32 && offset + 4 <= raw.Length)
            {
                float s = BitConverter.ToSingle(raw, offset);
                if (float.IsNaN(s) || float.IsInfinity(s)) return 0.0;
                return Math.Max(-1.0, Math.Min(1.0, (double)s));
            }
            if (!_isFloatFormat && _bitsPerSample == 16 && offset + 2 <= raw.Length)
            {
                short s = BitConverter.ToInt16(raw, offset);
                return s / 32768.0;
            }
            if (!_isFloatFormat && _bitsPerSample == 32 && offset + 4 <= raw.Length)
            {
                int s = BitConverter.ToInt32(raw, offset);
                return s / 2147483648.0;
            }
            if (!_isFloatFormat && _bitsPerSample == 24 && offset + 3 <= raw.Length)
            {
                int s = (raw[offset] << 8) | (raw[offset + 1] << 16) | (raw[offset + 2] << 24);
                return s / 2147483648.0;
            }
            return 0.0;
        }

        private void ComputeFftBands()
        {
            for (int i = 0; i < FftSize; i++)
            {
                int idx = (_ringWritePos + i) % FftSize;
                _fftReal[i] = _ringBuffer[idx] * _hannWindow[i];
                _fftImag[i] = 0.0;
            }

            Radix2Fft(_fftReal, _fftImag, FftSize);

            int half = FftSize / 2;
            double[] mag = new double[half];
            for (int i = 1; i < half; i++)
            {
                double re = _fftReal[i];
                double im = _fftImag[i];
                mag[i] = Math.Sqrt(re * re + im * im) / (FftSize * 0.5);
            }

            double fMin = 80.0;
            double fMax = Math.Min(16000.0, _sampleRate * 0.45);
            double binHz = (double)_sampleRate / FftSize;

            for (int b = 0; b < BandCount; b++)
            {
                double f0 = fMin * Math.Pow(fMax / fMin, (double)b / BandCount);
                double f1 = fMin * Math.Pow(fMax / fMin, (double)(b + 1) / BandCount);

                double exactStart = f0 / binHz;
                double exactEnd = f1 / binHz;
                double centerBin = 0.5 * (exactStart + exactEnd);

                double bandMag = 0.0;
                if (exactEnd - exactStart < 1.0)
                {
                    int b0 = Math.Max(0, Math.Min(half - 2, (int)Math.Floor(centerBin)));
                    double frac = Math.Max(0.0, Math.Min(1.0, centerBin - b0));
                    double m0 = b0 == 0 ? mag[1] * 0.65 : mag[b0];
                    double m1 = mag[b0 + 1];
                    bandMag = m0 + (m1 - m0) * frac;
                }
                else
                {
                    int binStart = Math.Max(1, Math.Min(half - 1, (int)Math.Floor(exactStart)));
                    int binEnd = Math.Max(binStart, Math.Min(half - 1, (int)Math.Ceiling(exactEnd)));
                    for (int k = binStart; k <= binEnd; k++)
                    {
                        if (mag[k] > bandMag)
                        {
                            bandMag = mag[k];
                        }
                    }
                }

                // Slight high-frequency tilt compensation + perceptual dB scaling (-54 dB .. -4 dB) -> [0, 1]
                double tilt = 1.0 + 0.03 * b;
                double db = 20.0 * Math.Log10(bandMag * tilt + 1e-6);
                double norm = (db + 54.0) / 50.0;
                if (norm < 0.0) norm = 0.0;
                if (norm > 1.0) norm = 1.0;
                norm = Math.Pow(norm, 1.15);

                _smoothedBands[b] = Smooth(_smoothedBands[b], norm, 0.55, 0.24);
            }
        }

        private void ReadPeakFallback()
        {
            double peakL = 0.0;
            double peakR = 0.0;

            lock (_comLock)
            {
                if (_meterInfo != null)
                {
                    try
                    {
                        uint ch = 0;
                        if (_meterInfo.GetMeteringChannelCount(out ch) == 0 && ch >= 2)
                        {
                            float[] peaks = new float[ch];
                            if (_meterInfo.GetChannelsPeakValues(ch, peaks) == 0)
                            {
                                peakL = peaks[0];
                                peakR = peaks[1];
                            }
                        }
                        else
                        {
                            float monoPeak;
                            if (_meterInfo.GetPeakValue(out monoPeak) == 0)
                            {
                                peakL = monoPeak;
                                peakR = monoPeak;
                            }
                        }
                    }
                    catch
                    {
                    }
                }
            }

            _smoothedPeakL = Smooth(_smoothedPeakL, peakL, 0.55, 0.25);
            _smoothedPeakR = Smooth(_smoothedPeakR, peakR, 0.55, 0.25);
            double avg = 0.5 * (_smoothedPeakL + _smoothedPeakR);

            for (int b = 0; b < BandCount; b++)
            {
                double x = (double)b / (BandCount - 1);
                double shape = Math.Exp(-Math.Pow((x - 0.35) / 0.45, 2.0));
                double val = Math.Max(0.0, Math.Min(1.0, avg * (0.45 + 0.75 * shape)));
                _smoothedBands[b] = Smooth(_smoothedBands[b], val, 0.55, 0.25);
            }
        }

        private Dictionary<string, object> BuildCurrentPayload()
        {
            float vol;
            bool muted;
            double maxBand;
            return BuildCurrentPayload(out vol, out muted, out maxBand);
        }

        private Dictionary<string, object> BuildCurrentPayload(out float vol, out bool muted, out double maxBand)
        {
            vol = 0.5f;
            muted = false;

            lock (_comLock)
            {
                if (_endpointVolume != null)
                {
                    try
                    {
                        _endpointVolume.GetMasterVolumeLevelScalar(out vol);
                        _endpointVolume.GetMute(out muted);
                    }
                    catch
                    {
                    }
                }
            }

            maxBand = 0.0;
            double[] bands = new double[BandCount];
            for (int i = 0; i < BandCount; i++)
            {
                if (_smoothedBands[i] > maxBand)
                {
                    maxBand = _smoothedBands[i];
                }
                bands[i] = Program.SafeDouble(_smoothedBands[i], 3);
            }

            Dictionary<string, object> data = new Dictionary<string, object>();
            data["bands"] = bands;
            data["peakL"] = Program.SafeDouble(Math.Max(0.0, Math.Min(1.0, _smoothedPeakL)), 3);
            data["peakR"] = Program.SafeDouble(Math.Max(0.0, Math.Min(1.0, _smoothedPeakR)), 3);
            data["volume"] = Program.SafeDouble(Math.Max(0.0, Math.Min(1.0, (double)vol)), 3);
            data["muted"] = muted;
            data["mode"] = _loopbackActive ? "loopback" : "peak";
            return data;
        }

        private static double Smooth(double current, double target, double attack, double release)
        {
            double alpha = target > current ? attack : release;
            return current + alpha * (target - current);
        }

        private static void Radix2Fft(double[] real, double[] imag, int n)
        {
            int j = 0;
            for (int i = 1; i < n; i++)
            {
                int bit = n >> 1;
                while ((j & bit) != 0)
                {
                    j ^= bit;
                    bit >>= 1;
                }
                j ^= bit;
                if (i < j)
                {
                    double tr = real[i];
                    real[i] = real[j];
                    real[j] = tr;
                    double ti = imag[i];
                    imag[i] = imag[j];
                    imag[j] = ti;
                }
            }

            for (int len = 2; len <= n; len <<= 1)
            {
                double ang = -2.0 * Math.PI / len;
                double wlenRe = Math.Cos(ang);
                double wlenIm = Math.Sin(ang);
                for (int i = 0; i < n; i += len)
                {
                    double wRe = 1.0;
                    double wIm = 0.0;
                    int halfLen = len >> 1;
                    for (int k = 0; k < halfLen; k++)
                    {
                        int even = i + k;
                        int odd = even + halfLen;
                        double uRe = real[even];
                        double uIm = imag[even];
                        double vRe = real[odd] * wRe - imag[odd] * wIm;
                        double vIm = real[odd] * wIm + imag[odd] * wRe;

                        real[even] = uRe + vRe;
                        imag[even] = uIm + vIm;
                        real[odd] = uRe - vRe;
                        imag[odd] = uIm - vIm;

                        double nextWRe = wRe * wlenRe - wIm * wlenIm;
                        wIm = wRe * wlenIm + wIm * wlenRe;
                        wRe = nextWRe;
                    }
                }
            }
        }

        private void ReleaseComObjects()
        {
            if (_audioClient != null)
            {
                try { _audioClient.Stop(); } catch { }
            }
            ReleaseCom(ref _captureClient);
            ReleaseCom(ref _audioClient);
            ReleaseCom(ref _meterInfo);
            ReleaseCom(ref _endpointVolume);
            ReleaseCom(ref _device);
            ReleaseCom(ref _enumerator);
            _loopbackActive = false;
        }

        private static void ReleaseCom<T>(ref T comObj) where T : class
        {
            if (comObj != null)
            {
                try
                {
                    if (Marshal.IsComObject(comObj))
                    {
                        Marshal.ReleaseComObject(comObj);
                    }
                }
                catch
                {
                }
                comObj = null;
            }
        }

        public void Dispose()
        {
            _disposed = true;
            if (_workerThread != null && _workerThread.IsAlive)
            {
                _workerThread.Join(300);
            }
            lock (_comLock)
            {
                ReleaseComObjects();
            }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Management;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace LiquidBridge
{
    internal sealed class SystemControls : IDisposable
    {
        private const int PollIntervalMs = 2500;

        private const int WLAN_API_VERSION_2 = 2;
        private const int WLAN_INTF_OPCODE_RADIO_STATE = 4;
        private const int WLAN_INTF_OPCODE_CURRENT_CONNECTION = 7;
        private const int WLAN_INTERFACE_STATE_CONNECTED = 1;
        private const int DOT11_RADIO_STATE_ON = 1;
        private const int DOT11_RADIO_STATE_OFF = 2;

        private const int CLSCTX_ALL = 23;
        private const int E_RENDER = 0;
        private const int E_MULTIMEDIA = 1;
        private const int STGM_READ = 0;
        private const ushort VT_LPWSTR = 31;

        private const byte VK_LWIN = 0x5B;
        private const byte VK_A = 0x41;
        private const byte VK_N = 0x4E;
        private const uint KEYEVENTF_KEYUP = 0x0002;

        private static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        private static readonly PROPERTYKEY PKEY_Device_FriendlyName = new PROPERTYKEY
        {
            fmtid = new Guid(0xa45c254e, 0xdf1c, 0x4efd, 0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0),
            pid = 14
        };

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
            int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            int GetState(out int pdwState);
        }

        [ComImport]
        [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            int GetCount(out uint cProps);
            int GetAt(uint iProp, out PROPERTYKEY pkey);
            int GetValue([In] ref PROPERTYKEY key, out PROPVARIANT pv);
            int SetValue([In] ref PROPERTYKEY key, [In] ref PROPVARIANT propvar);
            int Commit();
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPERTYKEY
        {
            public Guid fmtid;
            public uint pid;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPVARIANT
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public IntPtr p;
            public int p2;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WAVEOUTCAPS
        {
            public ushort wMid;
            public ushort wPid;
            public uint vDriverVersion;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
            public string szPname;
            public uint dwFormats;
            public ushort wChannels;
            public ushort wReserved1;
            public uint dwSupport;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WLAN_INTERFACE_INFO
        {
            public Guid InterfaceGuid;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
            public string strInterfaceDescription;
            public int isState;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct DOT11_SSID
        {
            public uint uSSIDLength;
            [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)]
            public byte[] ucSSID;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WLAN_ASSOCIATION_ATTRIBUTES
        {
            public DOT11_SSID dot11Ssid;
            public int dot11BssType;
            [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)]
            public byte[] dot11Bssid;
            public int dot11PhyType;
            public uint uDot11PhyIndex;
            public uint wlanSignalQuality;
            public uint ulRxRate;
            public uint ulTxRate;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WLAN_SECURITY_ATTRIBUTES
        {
            [MarshalAs(UnmanagedType.Bool)]
            public bool bSecurityEnabled;
            [MarshalAs(UnmanagedType.Bool)]
            public bool bOneXEnabled;
            public int dot11AuthAlgorithm;
            public int dot11CipherAlgorithm;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WLAN_CONNECTION_ATTRIBUTES
        {
            public int isState;
            public int wlanConnectionMode;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
            public string strProfileName;
            public WLAN_ASSOCIATION_ATTRIBUTES wlanAssociationAttributes;
            public WLAN_SECURITY_ATTRIBUTES wlanSecurityAttributes;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BLUETOOTH_FIND_RADIO_PARAMS
        {
            public uint dwSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BLUETOOTH_DEVICE_SEARCH_PARAMS
        {
            public uint dwSize;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fReturnAuthenticated;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fReturnRemembered;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fReturnUnknown;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fReturnConnected;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fIssueInquiry;
            public byte cTimeoutMultiplier;
            public IntPtr hRadio;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SYSTEMTIME
        {
            public ushort wYear;
            public ushort wMonth;
            public ushort wDayOfWeek;
            public ushort wDay;
            public ushort wHour;
            public ushort wMinute;
            public ushort wSecond;
            public ushort wMilliseconds;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct BLUETOOTH_DEVICE_INFO
        {
            public uint dwSize;
            public ulong Address;
            public uint ulClassofDevice;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fConnected;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fRemembered;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fAuthenticated;
            public SYSTEMTIME stLastSeen;
            public SYSTEMTIME stLastUsed;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 248)]
            public string szName;
        }

        [DllImport("wlanapi.dll", SetLastError = true)]
        private static extern uint WlanOpenHandle(
            uint dwClientVersion,
            IntPtr pReserved,
            out uint pdwNegotiatedVersion,
            out IntPtr phClientHandle);

        [DllImport("wlanapi.dll", SetLastError = true)]
        private static extern uint WlanCloseHandle(IntPtr hClientHandle, IntPtr pReserved);

        [DllImport("wlanapi.dll", SetLastError = true)]
        private static extern uint WlanEnumInterfaces(
            IntPtr hClientHandle,
            IntPtr pReserved,
            out IntPtr ppInterfaceList);

        [DllImport("wlanapi.dll", SetLastError = true)]
        private static extern uint WlanQueryInterface(
            IntPtr hClientHandle,
            ref Guid pInterfaceGuid,
            int OpCode,
            IntPtr pReserved,
            out uint pdwDataSize,
            out IntPtr ppData,
            out int pWlanOpcodeValueType);

        [DllImport("wlanapi.dll")]
        private static extern void WlanFreeMemory(IntPtr pMemory);

        [DllImport("BluetoothApis.dll", SetLastError = true)]
        private static extern IntPtr BluetoothFindFirstRadio(
            ref BLUETOOTH_FIND_RADIO_PARAMS pbtfrp,
            out IntPtr phRadio);

        [DllImport("BluetoothApis.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BluetoothFindNextRadio(
            IntPtr hFind,
            out IntPtr phRadio);

        [DllImport("BluetoothApis.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BluetoothFindRadioClose(IntPtr hFind);

        [DllImport("BluetoothApis.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BluetoothIsConnectable(IntPtr hRadio);

        [DllImport("BluetoothApis.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr BluetoothFindFirstDevice(
            ref BLUETOOTH_DEVICE_SEARCH_PARAMS pbtsp,
            ref BLUETOOTH_DEVICE_INFO pbtdi);

        [DllImport("BluetoothApis.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BluetoothFindNextDevice(
            IntPtr hFind,
            ref BLUETOOTH_DEVICE_INFO pbtdi);

        [DllImport("BluetoothApis.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BluetoothFindDeviceClose(IntPtr hFind);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PROPVARIANT pvar);

        [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
        private static extern uint waveOutGetDevCaps(
            IntPtr uDeviceID,
            out WAVEOUTCAPS pwoc,
            uint cbwoc);

        [DllImport("user32.dll")]
        private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        private readonly bool _emitEvents;
        private readonly object _sync = new object();
        private readonly object _brightnessLock = new object();
        private readonly ManualResetEventSlim _shutdownEvent = new ManualResetEventSlim(false);
        private readonly ManualResetEventSlim _wakeEvent = new ManualResetEventSlim(false);

        private Thread _pollThread;
        private volatile bool _pollingEnabled;
        private volatile bool _snapshotRequested;
        private int _pendingBrightness = -1;
        private volatile bool _disposed;

        private bool? _brightnessSupported;
        private int _cachedBrightness = 100;
        private bool? _bluetoothHardwarePresent;
        private string _lastEmittedSignature = "";

        public SystemControls(bool emitEvents)
        {
            _emitEvents = emitEvents;
        }

        public void SetPollingEnabled(bool enabled)
        {
            if (_disposed)
            {
                return;
            }

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                _pollingEnabled = enabled;
                if (enabled)
                {
                    EnsurePollThreadLocked();
                    _snapshotRequested = true;
                }
                _wakeEvent.Set();
            }
        }

        public void RequestSnapshot()
        {
            if (_disposed)
            {
                return;
            }

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                EnsurePollThreadLocked();
                _snapshotRequested = true;
                _wakeEvent.Set();
            }
        }

        public void ExecuteControl(string action, int value, TaskbarManager taskbar)
        {
            if (_disposed || string.IsNullOrWhiteSpace(action))
            {
                return;
            }

            string normalized = action.Trim();
            if (string.Equals(normalized, "setBrightness", StringComparison.OrdinalIgnoreCase))
            {
                int clamped = value;
                if (clamped < 0)
                {
                    clamped = 0;
                }
                else if (clamped > 100)
                {
                    clamped = 100;
                }

                lock (_sync)
                {
                    if (_disposed)
                    {
                        return;
                    }
                    Interlocked.Exchange(ref _pendingBrightness, clamped);
                    EnsurePollThreadLocked();
                    _snapshotRequested = true;
                    _wakeEvent.Set();
                }
                return;
            }

            if (string.Equals(normalized, "openSettings", StringComparison.OrdinalIgnoreCase))
            {
                TryStartUri("ms-settings:");
                return;
            }

            if (string.Equals(normalized, "openQuickSettings", StringComparison.OrdinalIgnoreCase))
            {
                if (taskbar != null && taskbar.IsTaskbarHidden)
                {
                    taskbar.PeekTaskbar(8000);
                    Thread.Sleep(60);
                }
                SendWinShortcut(VK_A);
                return;
            }

            if (string.Equals(normalized, "openNotifications", StringComparison.OrdinalIgnoreCase))
            {
                if (taskbar != null && taskbar.IsTaskbarHidden)
                {
                    taskbar.PeekTaskbar(8000);
                    Thread.Sleep(60);
                }
                SendWinShortcut(VK_N);
                return;
            }

            if (string.Equals(normalized, "openWifi", StringComparison.OrdinalIgnoreCase))
            {
                if (taskbar != null && taskbar.IsTaskbarHidden)
                {
                    TryStartUri("ms-settings:network-wifi");
                    return;
                }
                if (!TryStartUri("ms-availablenetworks:"))
                {
                    TryStartUri("ms-settings:network-wifi");
                }
                return;
            }

            if (string.Equals(normalized, "openBluetooth", StringComparison.OrdinalIgnoreCase))
            {
                TryStartUri("ms-settings:bluetooth");
                return;
            }

            if (string.Equals(normalized, "openSound", StringComparison.OrdinalIgnoreCase))
            {
                TryStartUri("ms-settings:sound");
                return;
            }

            if (string.Equals(normalized, "openTrayOverflow", StringComparison.OrdinalIgnoreCase))
            {
                if (taskbar != null)
                {
                    taskbar.OpenTrayOverflow();
                }
                return;
            }

            if (string.Equals(normalized, "peekTaskbar", StringComparison.OrdinalIgnoreCase))
            {
                if (taskbar != null)
                {
                    taskbar.PeekTaskbar(value > 0 ? value : 8000);
                }
                return;
            }
        }

        public Dictionary<string, object> GetSnapshot()
        {
            bool wifiEnabled;
            bool wifiConnected;
            string wifiSsid;
            int wifiSignal;
            QueryWifiStatus(out wifiEnabled, out wifiConnected, out wifiSsid, out wifiSignal);

            bool ethernetConnected = QueryEthernetConnected();

            bool bluetoothSupported;
            bool bluetoothEnabled;
            int bluetoothConnectedCount;
            string bluetoothDeviceName;
            QueryBluetoothStatus(
                out bluetoothSupported,
                out bluetoothEnabled,
                out bluetoothConnectedCount,
                out bluetoothDeviceName);

            string audioDeviceName = QueryAudioDeviceName();

            bool brightnessSupported;
            int brightness;
            QueryBrightness(out brightnessSupported, out brightness);

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["wifiEnabled"] = wifiEnabled;
            payload["wifiConnected"] = wifiConnected;
            payload["wifiSsid"] = wifiSsid;
            payload["wifiSignal"] = wifiSignal;
            payload["ethernetConnected"] = ethernetConnected;
            payload["bluetoothSupported"] = bluetoothSupported;
            payload["bluetoothEnabled"] = bluetoothEnabled;
            payload["bluetoothConnectedCount"] = bluetoothConnectedCount;
            payload["bluetoothDeviceName"] = bluetoothDeviceName;
            payload["audioDeviceName"] = audioDeviceName;
            payload["brightness"] = brightness;
            payload["brightnessSupported"] = brightnessSupported;
            return payload;
        }

        private void EnsurePollThreadLocked()
        {
            if (_pollThread != null || _disposed)
            {
                return;
            }

            _pollThread = new Thread(PollWorkerLoop);
            _pollThread.IsBackground = true;
            _pollThread.SetApartmentState(ApartmentState.MTA);
            _pollThread.Start();
        }

        private void PollWorkerLoop()
        {
            WaitHandle[] waitHandles = new WaitHandle[]
            {
                _shutdownEvent.WaitHandle,
                _wakeEvent.WaitHandle
            };

            while (!_shutdownEvent.IsSet && !_disposed)
            {
                _wakeEvent.Reset();

                int targetBrightness = Interlocked.Exchange(ref _pendingBrightness, -1);
                bool forceEmit = _snapshotRequested;
                _snapshotRequested = false;

                if (targetBrightness >= 0)
                {
                    ApplyBrightnessWmi(targetBrightness);
                    forceEmit = true;
                }

                if (!_pollingEnabled && !forceEmit)
                {
                    int idleIdx = WaitHandle.WaitAny(waitHandles);
                    if (idleIdx == 0)
                    {
                        break;
                    }
                    continue;
                }

                if (_emitEvents)
                {
                    try
                    {
                        Dictionary<string, object> snap = GetSnapshot();
                        string sig = BuildSignature(snap);
                        if (forceEmit || !string.Equals(sig, _lastEmittedSignature, StringComparison.Ordinal))
                        {
                            _lastEmittedSignature = sig;
                            Program.EmitEnvelope("systemStatus", snap);
                        }
                    }
                    catch (Exception ex)
                    {
                        Program.EmitError("systemControls", ex.Message);
                    }
                }

                if (Volatile.Read(ref _pendingBrightness) >= 0 || _snapshotRequested)
                {
                    continue;
                }

                if (!_pollingEnabled)
                {
                    continue;
                }

                int waitIdx = WaitHandle.WaitAny(waitHandles, PollIntervalMs);
                if (waitIdx == 0)
                {
                    break;
                }
            }
        }

        private static string BuildSignature(Dictionary<string, object> snap)
        {
            StringBuilder sb = new StringBuilder(192);
            sb.Append(Convert.ToBoolean(snap["wifiEnabled"], CultureInfo.InvariantCulture) ? '1' : '0').Append('|');
            sb.Append(Convert.ToBoolean(snap["wifiConnected"], CultureInfo.InvariantCulture) ? '1' : '0').Append('|');
            sb.Append(snap["wifiSsid"] != null ? Convert.ToString(snap["wifiSsid"], CultureInfo.InvariantCulture) : "<null>").Append('|');
            sb.Append(Convert.ToInt32(snap["wifiSignal"], CultureInfo.InvariantCulture)).Append('|');
            sb.Append(Convert.ToBoolean(snap["ethernetConnected"], CultureInfo.InvariantCulture) ? '1' : '0').Append('|');
            sb.Append(Convert.ToBoolean(snap["bluetoothSupported"], CultureInfo.InvariantCulture) ? '1' : '0').Append('|');
            sb.Append(Convert.ToBoolean(snap["bluetoothEnabled"], CultureInfo.InvariantCulture) ? '1' : '0').Append('|');
            sb.Append(Convert.ToInt32(snap["bluetoothConnectedCount"], CultureInfo.InvariantCulture)).Append('|');
            sb.Append(snap["bluetoothDeviceName"] != null ? Convert.ToString(snap["bluetoothDeviceName"], CultureInfo.InvariantCulture) : "<null>").Append('|');
            sb.Append(snap["audioDeviceName"] != null ? Convert.ToString(snap["audioDeviceName"], CultureInfo.InvariantCulture) : "<null>").Append('|');
            sb.Append(Convert.ToInt32(snap["brightness"], CultureInfo.InvariantCulture)).Append('|');
            sb.Append(Convert.ToBoolean(snap["brightnessSupported"], CultureInfo.InvariantCulture) ? '1' : '0');
            return sb.ToString();
        }

        private static void QueryWifiStatus(
            out bool wifiEnabled,
            out bool wifiConnected,
            out string wifiSsid,
            out int wifiSignal)
        {
            wifiEnabled = false;
            wifiConnected = false;
            wifiSsid = null;
            wifiSignal = 0;

            IntPtr clientHandle = IntPtr.Zero;
            IntPtr ifaceListPtr = IntPtr.Zero;

            try
            {
                uint negotiatedVersion;
                uint openRes = WlanOpenHandle(WLAN_API_VERSION_2, IntPtr.Zero, out negotiatedVersion, out clientHandle);
                if (openRes != 0 || clientHandle == IntPtr.Zero)
                {
                    return;
                }

                uint enumRes = WlanEnumInterfaces(clientHandle, IntPtr.Zero, out ifaceListPtr);
                if (enumRes != 0 || ifaceListPtr == IntPtr.Zero)
                {
                    return;
                }

                int count = Marshal.ReadInt32(ifaceListPtr, 0);
                if (count <= 0)
                {
                    return;
                }

                int itemSize = Marshal.SizeOf(typeof(WLAN_INTERFACE_INFO));
                IntPtr itemBase = new IntPtr(ifaceListPtr.ToInt64() + 8);

                for (int i = 0; i < count; i++)
                {
                    IntPtr itemPtr = new IntPtr(itemBase.ToInt64() + (long)i * itemSize);
                    WLAN_INTERFACE_INFO info = (WLAN_INTERFACE_INFO)Marshal.PtrToStructure(itemPtr, typeof(WLAN_INTERFACE_INFO));
                    Guid ifaceGuid = info.InterfaceGuid;

                    bool radioOn = IsWlanInterfaceRadioOn(clientHandle, ref ifaceGuid, info.isState);
                    if (radioOn)
                    {
                        wifiEnabled = true;
                    }

                    if (info.isState == WLAN_INTERFACE_STATE_CONNECTED)
                    {
                        wifiEnabled = true;
                        wifiConnected = true;

                        IntPtr connPtr = IntPtr.Zero;
                        try
                        {
                            uint dataSize;
                            int opcodeType;
                            uint queryRes = WlanQueryInterface(
                                clientHandle,
                                ref ifaceGuid,
                                WLAN_INTF_OPCODE_CURRENT_CONNECTION,
                                IntPtr.Zero,
                                out dataSize,
                                out connPtr,
                                out opcodeType);

                            if (queryRes == 0 && connPtr != IntPtr.Zero && dataSize >= Marshal.SizeOf(typeof(WLAN_CONNECTION_ATTRIBUTES)))
                            {
                                WLAN_CONNECTION_ATTRIBUTES conn = (WLAN_CONNECTION_ATTRIBUTES)Marshal.PtrToStructure(
                                    connPtr,
                                    typeof(WLAN_CONNECTION_ATTRIBUTES));

                                int sig = (int)conn.wlanAssociationAttributes.wlanSignalQuality;
                                if (sig < 0)
                                {
                                    sig = 0;
                                }
                                else if (sig > 100)
                                {
                                    sig = 100;
                                }
                                wifiSignal = sig;

                                string decodedSsid = DecodeSsid(conn.wlanAssociationAttributes.dot11Ssid);
                                if (!string.IsNullOrWhiteSpace(decodedSsid))
                                {
                                    wifiSsid = decodedSsid;
                                }
                                else if (!string.IsNullOrWhiteSpace(conn.strProfileName))
                                {
                                    wifiSsid = conn.strProfileName.Trim();
                                }
                            }
                        }
                        finally
                        {
                            if (connPtr != IntPtr.Zero)
                            {
                                WlanFreeMemory(connPtr);
                            }
                        }

                        break;
                    }
                }
            }
            catch
            {
            }
            finally
            {
                if (ifaceListPtr != IntPtr.Zero)
                {
                    try
                    {
                        WlanFreeMemory(ifaceListPtr);
                    }
                    catch
                    {
                    }
                }
                if (clientHandle != IntPtr.Zero)
                {
                    try
                    {
                        WlanCloseHandle(clientHandle, IntPtr.Zero);
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static bool IsWlanInterfaceRadioOn(IntPtr clientHandle, ref Guid ifaceGuid, int interfaceState)
        {
            if (interfaceState == WLAN_INTERFACE_STATE_CONNECTED)
            {
                return true;
            }

            IntPtr radioPtr = IntPtr.Zero;
            try
            {
                uint dataSize;
                int opcodeType;
                uint res = WlanQueryInterface(
                    clientHandle,
                    ref ifaceGuid,
                    WLAN_INTF_OPCODE_RADIO_STATE,
                    IntPtr.Zero,
                    out dataSize,
                    out radioPtr,
                    out opcodeType);

                if (res == 0 && radioPtr != IntPtr.Zero && dataSize >= 16)
                {
                    int phyCount = Marshal.ReadInt32(radioPtr, 0);
                    if (phyCount > 0)
                    {
                        int maxPhys = (int)((dataSize - 4) / 12);
                        if (phyCount > maxPhys)
                        {
                            phyCount = maxPhys;
                        }
                        for (int p = 0; p < phyCount; p++)
                        {
                            int offset = 4 + (p * 12);
                            int swState = Marshal.ReadInt32(radioPtr, offset + 4);
                            int hwState = Marshal.ReadInt32(radioPtr, offset + 8);
                            if (swState != DOT11_RADIO_STATE_OFF && hwState != DOT11_RADIO_STATE_OFF)
                            {
                                if (swState == DOT11_RADIO_STATE_ON || hwState == DOT11_RADIO_STATE_ON)
                                {
                                    return true;
                                }
                            }
                        }
                        return false;
                    }
                }
            }
            catch
            {
            }
            finally
            {
                if (radioPtr != IntPtr.Zero)
                {
                    WlanFreeMemory(radioPtr);
                }
            }

            return interfaceState != 0;
        }

        private static string DecodeSsid(DOT11_SSID ssid)
        {
            if (ssid.ucSSID == null || ssid.uSSIDLength == 0)
            {
                return null;
            }

            int len = (int)ssid.uSSIDLength;
            if (len > ssid.ucSSID.Length)
            {
                len = ssid.ucSSID.Length;
            }
            if (len <= 0)
            {
                return null;
            }

            try
            {
                string utf8 = Encoding.UTF8.GetString(ssid.ucSSID, 0, len).Trim('\0', ' ');
                if (!string.IsNullOrEmpty(utf8) && utf8.IndexOf('\uFFFD') < 0)
                {
                    return utf8;
                }
            }
            catch
            {
            }

            try
            {
                string ascii = Encoding.ASCII.GetString(ssid.ucSSID, 0, len).Trim('\0', ' ');
                return string.IsNullOrEmpty(ascii) ? null : ascii;
            }
            catch
            {
                return null;
            }
        }

        private static bool QueryEthernetConnected()
        {
            try
            {
                if (!NetworkInterface.GetIsNetworkAvailable())
                {
                    return false;
                }

                NetworkInterface[] interfaces = NetworkInterface.GetAllNetworkInterfaces();
                for (int i = 0; i < interfaces.Length; i++)
                {
                    NetworkInterface nic = interfaces[i];
                    if (nic == null || nic.OperationalStatus != OperationalStatus.Up)
                    {
                        continue;
                    }

                    NetworkInterfaceType t = nic.NetworkInterfaceType;
                    bool isEthernetType = t == NetworkInterfaceType.Ethernet
                        || t == NetworkInterfaceType.GigabitEthernet
                        || t == NetworkInterfaceType.FastEthernetT
                        || t == NetworkInterfaceType.FastEthernetFx
                        || t == NetworkInterfaceType.Ethernet3Megabit;

                    if (!isEthernetType)
                    {
                        continue;
                    }

                    string nameAndDesc = ((nic.Name ?? "") + " " + (nic.Description ?? "")).ToLowerInvariant();
                    if (nameAndDesc.Contains("vethernet")
                        || nameAndDesc.Contains("hyper-v")
                        || nameAndDesc.Contains("wsl")
                        || nameAndDesc.Contains("virtualbox")
                        || nameAndDesc.Contains("vmware")
                        || nameAndDesc.Contains("loopback")
                        || nameAndDesc.Contains("bluetooth"))
                    {
                        continue;
                    }

                    try
                    {
                        IPInterfaceProperties ipProps = nic.GetIPProperties();
                        if (ipProps != null && ipProps.GatewayAddresses != null)
                        {
                            for (int g = 0; g < ipProps.GatewayAddresses.Count; g++)
                            {
                                GatewayIPAddressInformation gw = ipProps.GatewayAddresses[g];
                                if (gw != null
                                    && gw.Address != null
                                    && !IPAddress.Any.Equals(gw.Address)
                                    && !IPAddress.IPv6Any.Equals(gw.Address)
                                    && !IPAddress.IPv6None.Equals(gw.Address))
                                {
                                    return true;
                                }
                            }
                        }
                    }
                    catch
                    {
                    }
                }
            }
            catch
            {
            }
            return false;
        }

        private void QueryBluetoothStatus(
            out bool bluetoothSupported,
            out bool bluetoothEnabled,
            out int bluetoothConnectedCount,
            out string bluetoothDeviceName)
        {
            bluetoothSupported = false;
            bluetoothEnabled = false;
            bluetoothConnectedCount = 0;
            bluetoothDeviceName = null;

            List<IntPtr> radioHandles = new List<IntPtr>();
            IntPtr hFindRadio = IntPtr.Zero;

            try
            {
                BLUETOOTH_FIND_RADIO_PARAMS radioParams = new BLUETOOTH_FIND_RADIO_PARAMS();
                radioParams.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_FIND_RADIO_PARAMS));

                IntPtr hRadio;
                hFindRadio = BluetoothFindFirstRadio(ref radioParams, out hRadio);
                if (hFindRadio != IntPtr.Zero)
                {
                    bluetoothSupported = true;
                    _bluetoothHardwarePresent = true;

                    while (true)
                    {
                        if (hRadio != IntPtr.Zero)
                        {
                            radioHandles.Add(hRadio);
                            bool connectable = false;
                            try
                            {
                                connectable = BluetoothIsConnectable(hRadio);
                            }
                            catch
                            {
                            }
                            // An enumerated Windows radio handle indicates the Bluetooth stack/radio is powered on
                            bluetoothEnabled = connectable || true;
                        }

                        IntPtr nextRadio;
                        if (!BluetoothFindNextRadio(hFindRadio, out nextRadio))
                        {
                            break;
                        }
                        hRadio = nextRadio;
                    }
                }
                else
                {
                    bluetoothSupported = CheckBluetoothHardwarePresentCached();
                    bluetoothEnabled = false;
                }

                if (radioHandles.Count > 0)
                {
                    HashSet<ulong> seenAddresses = new HashSet<ulong>();

                    for (int r = 0; r < radioHandles.Count; r++)
                    {
                        BLUETOOTH_DEVICE_SEARCH_PARAMS search = new BLUETOOTH_DEVICE_SEARCH_PARAMS();
                        search.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_SEARCH_PARAMS));
                        search.fReturnAuthenticated = false;
                        search.fReturnRemembered = false;
                        search.fReturnUnknown = false;
                        search.fReturnConnected = true;
                        search.fIssueInquiry = false;
                        search.cTimeoutMultiplier = 0;
                        search.hRadio = radioHandles[r];

                        BLUETOOTH_DEVICE_INFO devInfo = new BLUETOOTH_DEVICE_INFO();
                        devInfo.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_INFO));

                        IntPtr hFindDev = IntPtr.Zero;
                        try
                        {
                            hFindDev = BluetoothFindFirstDevice(ref search, ref devInfo);
                            if (hFindDev != IntPtr.Zero)
                            {
                                while (true)
                                {
                                    if (devInfo.fConnected && seenAddresses.Add(devInfo.Address))
                                    {
                                        bluetoothConnectedCount++;
                                        if (bluetoothDeviceName == null && !string.IsNullOrWhiteSpace(devInfo.szName))
                                        {
                                            bluetoothDeviceName = devInfo.szName.Trim('\0', ' ');
                                        }
                                    }

                                    devInfo = new BLUETOOTH_DEVICE_INFO();
                                    devInfo.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_INFO));
                                    if (!BluetoothFindNextDevice(hFindDev, ref devInfo))
                                    {
                                        break;
                                    }
                                }
                            }
                        }
                        finally
                        {
                            if (hFindDev != IntPtr.Zero)
                            {
                                try
                                {
                                    BluetoothFindDeviceClose(hFindDev);
                                }
                                catch
                                {
                                }
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            finally
            {
                if (hFindRadio != IntPtr.Zero)
                {
                    try
                    {
                        BluetoothFindRadioClose(hFindRadio);
                    }
                    catch
                    {
                    }
                }

                for (int i = 0; i < radioHandles.Count; i++)
                {
                    if (radioHandles[i] != IntPtr.Zero)
                    {
                        try
                        {
                            CloseHandle(radioHandles[i]);
                        }
                        catch
                        {
                        }
                    }
                }
            }
        }

        private bool CheckBluetoothHardwarePresentCached()
        {
            if (_bluetoothHardwarePresent.HasValue)
            {
                return _bluetoothHardwarePresent.Value;
            }

            bool present = false;
            try
            {
                using (RegistryKey bthKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Radio Support", false))
                {
                    if (bthKey != null)
                    {
                        present = true;
                    }
                }

                if (!present)
                {
                    using (RegistryKey keysRoot = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters", false))
                    {
                        if (keysRoot != null && keysRoot.GetValue("BluetoothServiceInitialized") != null)
                        {
                            present = true;
                        }
                    }
                }
            }
            catch
            {
            }

            _bluetoothHardwarePresent = present;
            return present;
        }

        private static string QueryAudioDeviceName()
        {
            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            IPropertyStore propStore = null;

            try
            {
                Type enumType = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator, false);
                if (enumType != null)
                {
                    enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);
                    if (enumerator != null)
                    {
                        int hr = enumerator.GetDefaultAudioEndpoint(E_RENDER, E_MULTIMEDIA, out device);
                        if (hr == 0 && device != null)
                        {
                            hr = device.OpenPropertyStore(STGM_READ, out propStore);
                            if (hr == 0 && propStore != null)
                            {
                                PROPERTYKEY key = PKEY_Device_FriendlyName;
                                PROPVARIANT pv;
                                hr = propStore.GetValue(ref key, out pv);
                                if (hr == 0)
                                {
                                    try
                                    {
                                        if (pv.vt == VT_LPWSTR && pv.p != IntPtr.Zero)
                                        {
                                            string friendly = Marshal.PtrToStringUni(pv.p);
                                            if (!string.IsNullOrWhiteSpace(friendly))
                                            {
                                                return friendly.Trim();
                                            }
                                        }
                                    }
                                    finally
                                    {
                                        PropVariantClear(ref pv);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            finally
            {
                if (propStore != null)
                {
                    try
                    {
                        Marshal.ReleaseComObject(propStore);
                    }
                    catch
                    {
                    }
                }
                if (device != null)
                {
                    try
                    {
                        Marshal.ReleaseComObject(device);
                    }
                    catch
                    {
                    }
                }
                if (enumerator != null)
                {
                    try
                    {
                        Marshal.ReleaseComObject(enumerator);
                    }
                    catch
                    {
                    }
                }
            }

            try
            {
                WAVEOUTCAPS caps;
                uint mmRes = waveOutGetDevCaps(new IntPtr(-1), out caps, (uint)Marshal.SizeOf(typeof(WAVEOUTCAPS)));
                if (mmRes == 0 && !string.IsNullOrWhiteSpace(caps.szPname))
                {
                    return caps.szPname.Trim();
                }
            }
            catch
            {
            }

            return null;
        }

        private void QueryBrightness(out bool supported, out int level)
        {
            lock (_brightnessLock)
            {
                if (_brightnessSupported.HasValue && !_brightnessSupported.Value)
                {
                    supported = false;
                    level = _cachedBrightness;
                    return;
                }

                try
                {
                    using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                        "root\\WMI",
                        "SELECT CurrentBrightness FROM WmiMonitorBrightness"))
                    using (ManagementObjectCollection results = searcher.Get())
                    {
                        foreach (ManagementBaseObject baseObj in results)
                        {
                            using (baseObj)
                            {
                                object raw = baseObj["CurrentBrightness"];
                                if (raw != null)
                                {
                                    int current = Convert.ToInt32(raw, CultureInfo.InvariantCulture);
                                    if (current < 0)
                                    {
                                        current = 0;
                                    }
                                    else if (current > 100)
                                    {
                                        current = 100;
                                    }
                                    _brightnessSupported = true;
                                    _cachedBrightness = current;
                                    supported = true;
                                    level = current;
                                    return;
                                }
                            }
                        }
                    }

                    _brightnessSupported = false;
                    supported = false;
                    level = _cachedBrightness;
                }
                catch
                {
                    _brightnessSupported = false;
                    supported = false;
                    level = _cachedBrightness;
                }
            }
        }

        private void ApplyBrightnessWmi(int clampedLevel)
        {
            lock (_brightnessLock)
            {
                if (_brightnessSupported.HasValue && !_brightnessSupported.Value)
                {
                    return;
                }

                try
                {
                    using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(
                        "root\\WMI",
                        "SELECT * FROM WmiMonitorBrightnessMethods"))
                    using (ManagementObjectCollection results = searcher.Get())
                    {
                        foreach (ManagementBaseObject baseObj in results)
                        {
                            ManagementObject methodObj = baseObj as ManagementObject;
                            if (methodObj != null)
                            {
                                using (methodObj)
                                {
                                    methodObj.InvokeMethod(
                                        "WmiSetBrightness",
                                        new object[] { (uint)1, (byte)clampedLevel });
                                    _brightnessSupported = true;
                                    _cachedBrightness = clampedLevel;
                                }
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    if (!_brightnessSupported.HasValue)
                    {
                        _brightnessSupported = false;
                    }
                    if (_emitEvents)
                    {
                        Program.EmitError("brightness", ex.Message);
                    }
                }
            }
        }

        private static void SendWinShortcut(byte virtualKey)
        {
            try
            {
                keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
                keybd_event(virtualKey, 0, 0, UIntPtr.Zero);
                keybd_event(virtualKey, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            }
            catch (Exception ex)
            {
                Program.EmitError("systemControls", ex.Message);
            }
        }

        private static bool TryStartUri(string uri)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(uri);
                psi.UseShellExecute = true;
                Process.Start(psi);
                return true;
            }
            catch (Exception ex)
            {
                Program.EmitError("systemControls", string.Format("Failed to open {0}: {1}", uri, ex.Message));
                return false;
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }

            Thread threadToJoin;
            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                _disposed = true;
                _pollingEnabled = false;
                _shutdownEvent.Set();
                _wakeEvent.Set();
                threadToJoin = _pollThread;
                _pollThread = null;
            }

            if (threadToJoin != null && threadToJoin.IsAlive)
            {
                try
                {
                    threadToJoin.Join(600);
                }
                catch
                {
                }
            }

            _shutdownEvent.Dispose();
            _wakeEvent.Dispose();
        }
    }
}

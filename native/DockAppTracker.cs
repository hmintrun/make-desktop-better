using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace LiquidBridge
{
    internal sealed class DockAppTracker : IDisposable
    {
        private const int GWL_STYLE = -16;
        private const int GWL_EXSTYLE = -20;
        private const int GCLP_HICON = -14;
        private const int GCLP_HICONSM = -34;
        private const uint GW_OWNER = 4;

        private const long WS_CAPTION = 0x00C00000L;
        private const long WS_THICKFRAME = 0x00040000L;

        private const long WS_EX_TOOLWINDOW = 0x00000080L;
        private const long WS_EX_APPWINDOW = 0x00040000L;
        private const long WS_EX_NOACTIVATE = 0x08000000L;

        private const int DWMWA_CLOAKED = 14;

        private const int SW_MINIMIZE = 6;
        private const int SW_RESTORE = 9;

        private const uint WM_CLOSE = 0x0010;
        private const uint WM_GETICON = 0x007F;
        private const uint SMTO_ABORTIFHUNG = 0x0002;
        private const uint ICON_BIG = 1;
        private const uint ICON_SMALL2 = 2;

        private const byte VK_LWIN = 0x5B;
        private const uint KEYEVENTF_KEYUP = 0x0002;

        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const uint TH32CS_SNAPPROCESS = 0x00000002;

        private const uint SHGFI_ICON = 0x000000100;
        private const uint SHGFI_LARGEICON = 0x000000000;
        private const uint SHGFI_SYSICONINDEX = 0x000004000;
        private const int SHIL_EXTRALARGE = 0x2;
        private const int ILD_TRANSPARENT = 0x00000001;

        private const int PollIntervalMs = 800;
        private const int MaxIconCacheEntries = 512;

        private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);
        private static readonly Guid IID_IImageList = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");

        private static readonly HashSet<string> IgnoredWindowTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Program Manager",
            "Microsoft Text Input Application",
            "Windows Input Experience",
            "Windows Default Lock Screen"
        };

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [ComImport]
        [Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLink
        {
        }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("000214F9-0000-0000-C000-000000000046")]
        private interface IShellLinkW
        {
            void GetPath(
                [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile,
                int cchMaxPath,
                IntPtr pfd,
                uint fFlags);
            void GetIDList(out IntPtr ppidl);
            void SetIDList(IntPtr pidl);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
            void GetHotkey(out short pwHotkey);
            void SetHotkey(short wHotkey);
            void GetShowCmd(out int piShowCmd);
            void SetShowCmd(int iShowCmd);
            void GetIconLocation(
                [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath,
                int cchIconPath,
                out int piIcon);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
            void Resolve(IntPtr hwnd, uint fFlags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
        }

        [ComImport]
        [Guid("46EB5926-582E-4017-9FDF-E8998DAA0950")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IImageList
        {
            [PreserveSig]
            int Add(IntPtr hbmImage, IntPtr hbmMask, ref int pi);
            [PreserveSig]
            int ReplaceIcon(int i, IntPtr hicon, ref int pi);
            [PreserveSig]
            int SetOverlayImage(int iImage, int iOverlay);
            [PreserveSig]
            int Replace(int i, IntPtr hbmImage, IntPtr hbmMask);
            [PreserveSig]
            int AddMasked(IntPtr hbmImage, int crMask, ref int pi);
            [PreserveSig]
            int Draw(IntPtr pimldp);
            [PreserveSig]
            int Remove(int i);
            [PreserveSig]
            int GetIcon(int i, int flags, out IntPtr picon);
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct SHFILEINFO
        {
            public IntPtr hIcon;
            public int iIcon;
            public uint dwAttributes;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szDisplayName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]
            public string szTypeName;
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
        private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "GetClassLongPtr", SetLastError = true)]
        private static extern IntPtr GetClassLongPtr(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, [MarshalAs(UnmanagedType.Bool)] bool fAttach);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr SendMessageTimeout(
            IntPtr hWnd,
            uint Msg,
            UIntPtr wParam,
            UIntPtr lParam,
            uint fuFlags,
            uint uTimeout,
            out UIntPtr lpdwResult);

        [DllImport("user32.dll")]
        private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern uint PrivateExtractIcons(
            string szFileName,
            int nIconIndex,
            int cxIcon,
            int cyIcon,
            IntPtr[] phicon,
            uint[] piconid,
            uint nIcons,
            uint flags);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr SHGetFileInfo(
            string pszPath,
            uint dwFileAttributes,
            ref SHFILEINFO psfi,
            uint cbFileInfo,
            uint uFlags);

        [DllImport("shell32.dll", EntryPoint = "#727")]
        private static extern int SHGetImageList(
            int iImageList,
            ref Guid riid,
            [MarshalAs(UnmanagedType.Interface)] out IImageList ppv);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, [MarshalAs(UnmanagedType.Bool)] bool bInheritHandle, uint dwProcessId);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool QueryFullProcessImageName(
            IntPtr hProcess,
            uint dwFlags,
            StringBuilder lpExeName,
            ref uint lpdwSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32W
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

        [DllImport("kernel32.dll", EntryPoint = "Process32FirstW", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DllImport("kernel32.dll", EntryPoint = "Process32NextW", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        private readonly WindowPinner _pinner;
        private readonly uint _selfPid;
        private readonly object _sync = new object();
        private readonly object _iconLock = new object();
        private readonly object _uwpLock = new object();
        private readonly object _attentionLock = new object();
        private readonly Dictionary<IntPtr, uint> _attentionByWindow = new Dictionary<IntPtr, uint>();
        private uint _lastAttentionToken;
        private readonly Dictionary<string, string> _iconCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<IntPtr, uint> _uwpPidCache = new Dictionary<IntPtr, uint>();
        private readonly ManualResetEventSlim _shutdownEvent = new ManualResetEventSlim(false);
        private readonly ManualResetEventSlim _wakeEvent = new ManualResetEventSlim(false);

        private Thread _pollThread;
        private volatile bool _trackingEnabled;
        private volatile bool _snapshotRequested;
        private volatile bool _disposed;

        private string _lastPinnedDirSig = "";
        private List<Dictionary<string, object>> _cachedPinned = new List<Dictionary<string, object>>();
        private string _lastEmittedSig = "";

        public DockAppTracker(WindowPinner pinner)
        {
            _pinner = pinner;
            _selfPid = (uint)Process.GetCurrentProcess().Id;
        }

        public void SetTrackingEnabled(bool enabled)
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
                _trackingEnabled = enabled;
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

        public Dictionary<string, object> GetSnapshot()
        {
            if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA)
            {
                string ignoredSig;
                return CollectSnapshotInternal(out ignoredSig);
            }

            Dictionary<string, object> result = null;
            Exception captured = null;
            Thread staThread = new Thread(delegate()
            {
                try
                {
                    string ignoredSig;
                    result = CollectSnapshotInternal(out ignoredSig);
                }
                catch (Exception ex)
                {
                    captured = ex;
                }
            });
            staThread.IsBackground = true;
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();
            staThread.Join(5000);

            if (captured != null)
            {
                throw captured;
            }
            if (result != null)
            {
                return result;
            }

            Dictionary<string, object> empty = new Dictionary<string, object>();
            empty["pinned"] = new List<Dictionary<string, object>>();
            empty["running"] = new List<Dictionary<string, object>>();
            return empty;
        }

        private void EnsurePollThreadLocked()
        {
            if (_pollThread != null || _disposed)
            {
                return;
            }
            _pollThread = new Thread(PollLoop);
            _pollThread.IsBackground = true;
            _pollThread.SetApartmentState(ApartmentState.STA);
            _pollThread.Start();
        }

        private void PollLoop()
        {
            try
            {
                RunPollLoop();
            }
            catch (ObjectDisposedException)
            {
                if (!_disposed) throw;
            }
        }

        private void RunPollLoop()
        {
            WaitHandle[] waitHandles = new WaitHandle[]
            {
                _shutdownEvent.WaitHandle,
                _wakeEvent.WaitHandle
            };

            // Hold the handles open for the native message wait even if shutdown times out joining this thread.
            var shutdownHandle = _shutdownEvent.WaitHandle.SafeWaitHandle;
            var wakeHandle = _wakeEvent.WaitHandle.SafeWaitHandle;
            bool shutdownRef = false;
            bool wakeRef = false;
            try
            {
                shutdownHandle.DangerousAddRef(ref shutdownRef);
                wakeHandle.DangerousAddRef(ref wakeRef);
                IntPtr[] nativeHandles = { shutdownHandle.DangerousGetHandle(), wakeHandle.DangerousGetHandle() };
                using (var shell = new DockAttentionWindow(this))
                {
                    while (!_disposed)
                    {
                        _wakeEvent.Reset();
                        bool tracking = _trackingEnabled;
                        shell.SetEnabled(tracking);

                        bool forceEmit = _snapshotRequested;
                        _snapshotRequested = false;

                        if (tracking || forceEmit)
                        {
                            try
                            {
                                string sig;
                                Dictionary<string, object> snap = CollectSnapshotInternal(out sig);
                                if (forceEmit || !string.Equals(sig, _lastEmittedSig, StringComparison.Ordinal))
                                {
                                    _lastEmittedSig = sig;
                                    Program.EmitEnvelope("dockApps", snap);
                                }
                            }
                            catch (Exception ex)
                            {
                                Program.EmitError("dock", ex.Message);
                            }
                        }

                        if (_disposed) break;

                        if (shell.IsRegistered)
                        {
                            shell.WaitForWork(waitHandles, nativeHandles);
                        }
                        else
                        {
                            WaitHandle.WaitAny(waitHandles, tracking ? PollIntervalMs : Timeout.Infinite);
                        }
                    }
                }
            }
            finally
            {
                if (wakeRef) wakeHandle.DangerousRelease();
                if (shutdownRef) shutdownHandle.DangerousRelease();
            }
        }

        private sealed class DockAttentionWindow : NativeWindow, IDisposable
        {
            private const int ShellFlash = 0x8006;
            private const int ShellWindowActivated = 4;
            private const int ShellRudeAppActivated = 0x8004;
            private const int ShellWindowDestroyed = 2;
            private const uint QsAllInput = 0x04FF;
            private const uint MwmoInputAvailable = 0x0004;
            private const uint PmRemove = 0x0001;
            private const uint WaitFailed = 0xFFFFFFFF;

            [StructLayout(LayoutKind.Sequential)]
            private struct NativeMessage
            {
                public IntPtr Hwnd;
                public uint Message;
                public IntPtr WParam;
                public IntPtr LParam;
                public uint Time;
                public Point Point;
                public uint Private;
            }

            [DllImport("user32.dll", CharSet = CharSet.Unicode)]
            private static extern int RegisterWindowMessage(string message);

            [DllImport("user32.dll")]
            private static extern bool RegisterShellHookWindow(IntPtr hwnd);

            [DllImport("user32.dll")]
            private static extern bool DeregisterShellHookWindow(IntPtr hwnd);

            [DllImport("user32.dll")]
            private static extern uint MsgWaitForMultipleObjectsEx(uint count, IntPtr[] handles, uint milliseconds, uint mask, uint flags);

            [DllImport("user32.dll", CharSet = CharSet.Unicode)]
            private static extern bool PeekMessage(out NativeMessage message, IntPtr hwnd, uint min, uint max, uint remove);

            [DllImport("user32.dll", CharSet = CharSet.Unicode)]
            private static extern IntPtr DispatchMessage(ref NativeMessage message);

            private readonly DockAppTracker _tracker;
            private readonly int _shellMessage = RegisterWindowMessage("SHELLHOOK");
            private bool _attemptedRegistration;
            public bool IsRegistered { get; private set; }

            public DockAttentionWindow(DockAppTracker tracker)
            {
                _tracker = tracker;
            }

            public void SetEnabled(bool enabled)
            {
                if (enabled == _attemptedRegistration) return;
                _attemptedRegistration = enabled;
                if (!enabled)
                {
                    Dispose();
                    lock (_tracker._attentionLock) _tracker._attentionByWindow.Clear();
                    return;
                }
                if (_shellMessage == 0) return;

                try
                {
                    CreateHandle(new CreateParams { ExStyle = (int)(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) });
                    IsRegistered = RegisterShellHookWindow(Handle);
                    if (!IsRegistered) DestroyHandle();
                }
                catch (System.ComponentModel.Win32Exception ex)
                {
                    Program.EmitError("dock", "Shell attention hook: " + ex.Message);
                }
            }

            public void WaitForWork(WaitHandle[] handles, IntPtr[] nativeHandles)
            {
                int started = Environment.TickCount;
                int remaining = PollIntervalMs;
                while (remaining > 0 && !_tracker._disposed)
                {
                    uint result = MsgWaitForMultipleObjectsEx((uint)nativeHandles.Length, nativeHandles,
                        (uint)remaining, QsAllInput, MwmoInputAvailable);
                    if (result == WaitFailed) WaitHandle.WaitAny(handles, remaining);
                    if (result != nativeHandles.Length) return;

                    NativeMessage message;
                    while (!_tracker._disposed && PeekMessage(out message, IntPtr.Zero, 0, 0, PmRemove))
                    {
                        DispatchMessage(ref message);
                    }
                    remaining = PollIntervalMs - unchecked(Environment.TickCount - started);
                }
            }

            protected override void WndProc(ref Message message)
            {
                if (message.Msg == _shellMessage && IsRegistered)
                {
                    switch (message.WParam.ToInt32())
                    {
                        case ShellFlash:
                            _tracker.UpdateAttention(message.LParam, true);
                            break;
                        case ShellWindowActivated:
                        case ShellRudeAppActivated:
                        case ShellWindowDestroyed:
                            _tracker.UpdateAttention(message.LParam, false);
                            break;
                    }
                    return;
                }
                base.WndProc(ref message);
            }

            public void Dispose()
            {
                if (IsRegistered) DeregisterShellHookWindow(Handle);
                IsRegistered = false;
                if (Handle != IntPtr.Zero) DestroyHandle();
            }
        }

        private void UpdateAttention(IntPtr hwnd, bool flashing)
        {
            if (!_trackingEnabled || _disposed) return;
            lock (_attentionLock)
            {
                if (flashing)
                {
                    if (_attentionByWindow.ContainsKey(hwnd) || hwnd == GetForegroundWindow() || !IsWindowVisible(hwnd)) return;
                    _attentionByWindow[hwnd] = unchecked(++_lastAttentionToken);
                }
                else if (!_attentionByWindow.Remove(hwnd))
                {
                    return;
                }
            }
            _wakeEvent.Set();
        }

        public void AcknowledgeAttention(object value)
        {
            IList values = value as IList;
            if (values == null || values.Count == 0) return;

            var tokens = new HashSet<uint>();
            foreach (object item in values)
            {
                uint token;
                if (uint.TryParse(Convert.ToString(item, CultureInfo.InvariantCulture), out token)) tokens.Add(token);
            }
            lock (_attentionLock)
            {
                var acknowledged = new List<IntPtr>();
                foreach (var entry in _attentionByWindow)
                {
                    if (tokens.Contains(entry.Value)) acknowledged.Add(entry.Key);
                }
                foreach (IntPtr hwnd in acknowledged) _attentionByWindow.Remove(hwnd);
                if (acknowledged.Count > 0) _wakeEvent.Set();
            }
        }

        private void ApplyAttention(List<Dictionary<string, object>> running)
        {
            lock (_attentionLock)
            {
                if (_attentionByWindow.Count == 0) return;

                var unused = new HashSet<IntPtr>(_attentionByWindow.Keys);
                foreach (var window in running)
                {
                    IntPtr hwnd = new IntPtr(long.Parse((string)window["hwnd"], CultureInfo.InvariantCulture));
                    uint token;
                    if (!(bool)window["isActive"] && _attentionByWindow.TryGetValue(hwnd, out token))
                    {
                        window["attentionToken"] = token;
                        unused.Remove(hwnd);
                    }
                }
                foreach (IntPtr hwnd in unused) _attentionByWindow.Remove(hwnd);
            }
        }

        private Dictionary<string, object> CollectSnapshotInternal(out string signature)
        {
            List<Dictionary<string, object>> pinned = ScanPinnedShortcuts();
            List<Dictionary<string, object>> running = ScanRunningWindows();
            ApplyAttention(running);

            StringBuilder sig = new StringBuilder(1024);
            sig.Append("P:");
            for (int i = 0; i < pinned.Count; i++)
            {
                Dictionary<string, object> item = pinned[i];
                sig.Append(item["id"]).Append('|')
                   .Append(item["name"]).Append('|')
                   .Append(item["targetPath"]).Append('|')
                   .Append(item["args"]).Append(';');
            }
            sig.Append("R:");
            for (int i = 0; i < running.Count; i++)
            {
                Dictionary<string, object> win = running[i];
                object attention;
                win.TryGetValue("attentionToken", out attention);
                sig.Append(win["hwnd"]).Append('|')
                   .Append(win["pid"]).Append('|')
                   .Append(win["processName"]).Append('|')
                   .Append(win["title"]).Append('|')
                   .Append(win["isActive"]).Append('|')
                   .Append(win["isMinimized"]).Append('|')
                   .Append(attention).Append(';');
            }
            signature = sig.ToString();

            Dictionary<string, object> snapshot = new Dictionary<string, object>();
            snapshot["pinned"] = pinned;
            snapshot["running"] = running;
            return snapshot;
        }

        private List<Dictionary<string, object>> ScanPinnedShortcuts()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (string.IsNullOrWhiteSpace(appData))
            {
                return new List<Dictionary<string, object>>();
            }

            string pinnedDir = Path.Combine(
                appData,
                @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");

            if (!Directory.Exists(pinnedDir))
            {
                return new List<Dictionary<string, object>>();
            }

            string[] files;
            try
            {
                files = Directory.GetFiles(pinnedDir, "*.lnk");
                Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            }
            catch
            {
                return new List<Dictionary<string, object>>();
            }

            StringBuilder dirSigBuilder = new StringBuilder(512);
            for (int i = 0; i < files.Length; i++)
            {
                try
                {
                    FileInfo fi = new FileInfo(files[i]);
                    dirSigBuilder.Append(fi.Name).Append('|').Append(fi.LastWriteTimeUtc.Ticks).Append(';');
                }
                catch
                {
                }
            }

            string dirSig = dirSigBuilder.ToString();
            if (string.Equals(dirSig, _lastPinnedDirSig, StringComparison.Ordinal) && _cachedPinned != null)
            {
                return _cachedPinned;
            }

            List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
            for (int i = 0; i < files.Length; i++)
            {
                Dictionary<string, object> parsed = ParseShortcutFile(files[i]);
                if (parsed != null)
                {
                    items.Add(parsed);
                }
            }

            _lastPinnedDirSig = dirSig;
            _cachedPinned = items;
            return items;
        }

        private Dictionary<string, object> ParseShortcutFile(string lnkPath)
        {
            object shellLinkObj = null;
            try
            {
                shellLinkObj = new ShellLink();
                IPersistFile persistFile = (IPersistFile)shellLinkObj;
                persistFile.Load(lnkPath, 0);

                IShellLinkW link = (IShellLinkW)shellLinkObj;

                StringBuilder pathBuf = new StringBuilder(1024);
                link.GetPath(pathBuf, pathBuf.Capacity, IntPtr.Zero, 0);
                string rawTarget = pathBuf.ToString().Trim();
                string targetPath = string.IsNullOrEmpty(rawTarget)
                    ? ""
                    : Environment.ExpandEnvironmentVariables(rawTarget);

                StringBuilder argsBuf = new StringBuilder(1024);
                link.GetArguments(argsBuf, argsBuf.Capacity);
                string args = argsBuf.ToString().Trim();

                StringBuilder iconBuf = new StringBuilder(1024);
                int iconIndex;
                link.GetIconLocation(iconBuf, iconBuf.Capacity, out iconIndex);
                string rawIconPath = iconBuf.ToString().Trim();
                string iconPath = string.IsNullOrEmpty(rawIconPath)
                    ? ""
                    : Environment.ExpandEnvironmentVariables(rawIconPath);

                string displayName = Path.GetFileNameWithoutExtension(lnkPath);
                if (string.IsNullOrWhiteSpace(displayName))
                {
                    return null;
                }

                if (string.IsNullOrEmpty(targetPath))
                {
                    // Handle shell namespace shortcuts like "File Explorer.lnk" or UWP shortcuts
                    if (displayName.IndexOf("File Explorer", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        targetPath = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                            "explorer.exe");
                    }
                    else
                    {
                        targetPath = lnkPath;
                    }
                }
                else
                {
                    bool looksLikeDrivePath = targetPath.Length >= 3 && targetPath[1] == ':';
                    if (looksLikeDrivePath && !File.Exists(targetPath) && !Directory.Exists(targetPath))
                    {
                        // Broken shortcut target: ignore gracefully
                        return null;
                    }
                }

                string iconKey;
                string iconDataUrl;
                ResolvePinnedIcon(lnkPath, targetPath, iconPath, iconIndex, out iconKey, out iconDataUrl);

                string id = MakeStableId(displayName, targetPath);

                Dictionary<string, object> item = new Dictionary<string, object>();
                item["id"] = id;
                item["name"] = displayName;
                item["targetPath"] = targetPath;
                item["args"] = args;
                item["iconKey"] = iconKey;
                item["iconDataUrl"] = iconDataUrl;
                return item;
            }
            catch
            {
                return null;
            }
            finally
            {
                if (shellLinkObj != null)
                {
                    try
                    {
                        Marshal.FinalReleaseComObject(shellLinkObj);
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static string MakeStableId(string name, string targetPath)
        {
            string seed = (name ?? "").Trim().ToLowerInvariant() + "|" + (targetPath ?? "").Trim().ToLowerInvariant();
            uint hash = 2166136261U;
            for (int i = 0; i < seed.Length; i++)
            {
                hash ^= (uint)seed[i];
                hash *= 16777619U;
            }
            return "pin-" + hash.ToString("x8", CultureInfo.InvariantCulture);
        }

        private void ResolvePinnedIcon(
            string lnkPath,
            string targetPath,
            string iconPath,
            int iconIndex,
            out string iconKey,
            out string iconDataUrl)
        {
            if (!string.IsNullOrEmpty(iconPath) && File.Exists(iconPath))
            {
                iconKey = (iconPath + "#" + iconIndex.ToString(CultureInfo.InvariantCulture)).ToLowerInvariant();
                iconDataUrl = GetOrExtractIcon(iconKey, iconPath, iconIndex, lnkPath, targetPath, IntPtr.Zero);
                return;
            }

            if (!string.IsNullOrEmpty(targetPath) && File.Exists(targetPath))
            {
                string ext = Path.GetExtension(targetPath);
                if (string.Equals(ext, ".exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(ext, ".ico", StringComparison.OrdinalIgnoreCase))
                {
                    iconKey = targetPath.ToLowerInvariant();
                    iconDataUrl = GetOrExtractIcon(iconKey, targetPath, 0, lnkPath, targetPath, IntPtr.Zero);
                    return;
                }
            }

            iconKey = lnkPath.ToLowerInvariant();
            iconDataUrl = GetOrExtractIcon(iconKey, "", 0, lnkPath, targetPath, IntPtr.Zero);
        }

        private static Dictionary<uint, string> BuildProcessExeMap()
        {
            Dictionary<uint, string> map = new Dictionary<uint, string>();
            IntPtr snap = INVALID_HANDLE_VALUE;
            try
            {
                snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
                if (snap == IntPtr.Zero || snap == INVALID_HANDLE_VALUE)
                {
                    return map;
                }

                PROCESSENTRY32W entry = new PROCESSENTRY32W();
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
                if (Process32FirstW(snap, ref entry))
                {
                    do
                    {
                        if (entry.th32ProcessID != 0 && !string.IsNullOrEmpty(entry.szExeFile))
                        {
                            map[entry.th32ProcessID] = entry.szExeFile;
                        }
                    }
                    while (Process32NextW(snap, ref entry));
                }
            }
            catch
            {
            }
            finally
            {
                if (snap != IntPtr.Zero && snap != INVALID_HANDLE_VALUE)
                {
                    CloseHandle(snap);
                }
            }
            return map;
        }

        private static bool HasVisibleOwner(IntPtr owner)
        {
            int depth = 0;
            IntPtr cur = owner;
            while (cur != IntPtr.Zero && depth < 8)
            {
                if (IsWindowVisible(cur))
                {
                    int ownerCloaked = 0;
                    if (DwmGetWindowAttribute(cur, DWMWA_CLOAKED, out ownerCloaked, sizeof(int)) == 0 && ownerCloaked != 0)
                    {
                        // Cloaked owner does not count as a visible main window
                    }
                    else
                    {
                        return true;
                    }
                }
                cur = GetWindow(cur, GW_OWNER);
                depth++;
            }
            return false;
        }

        private void RecordUwpPid(IntPtr hwnd, uint uwpPid)
        {
            if (hwnd == IntPtr.Zero || uwpPid == 0)
            {
                return;
            }
            lock (_uwpLock)
            {
                if (_uwpPidCache.Count >= 256)
                {
                    _uwpPidCache.Clear();
                }
                _uwpPidCache[hwnd] = uwpPid;
            }
        }

        private bool TryGetCachedUwpPid(IntPtr hwnd, Dictionary<uint, string> processExeMap, out uint uwpPid)
        {
            uwpPid = 0;
            lock (_uwpLock)
            {
                uint cached;
                if (_uwpPidCache.TryGetValue(hwnd, out cached) && cached != 0)
                {
                    if (processExeMap == null || processExeMap.Count == 0 || processExeMap.ContainsKey(cached))
                    {
                        uwpPid = cached;
                        return true;
                    }
                    _uwpPidCache.Remove(hwnd);
                }
            }
            return false;
        }

        private static string InferUwpProcessNameFromTitle(string title)
        {
            if (string.IsNullOrWhiteSpace(title))
            {
                return "ApplicationFrameWindow";
            }
            string t = title.Trim();
            if (string.Equals(t, "Settings", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(t, "Cài đặt", StringComparison.OrdinalIgnoreCase))
            {
                return "SystemSettings";
            }
            if (string.Equals(t, "Calculator", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(t, "Máy tính", StringComparison.OrdinalIgnoreCase))
            {
                return "CalculatorApp";
            }
            if (string.Equals(t, "Microsoft Store", StringComparison.OrdinalIgnoreCase))
            {
                return "WinStore.App";
            }
            return t;
        }

        private List<Dictionary<string, object>> ScanRunningWindows()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            Dictionary<uint, string> processExeMap = BuildProcessExeMap();
            IntPtr fgHwnd = GetForegroundWindow();
            uint electronPid = _pinner != null ? _pinner.ElectronPid : 0U;
            StringBuilder classBuf = new StringBuilder(128);
            StringBuilder titleBuf = new StringBuilder(512);

            try
            {
                EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
                {
                    if (hwnd == IntPtr.Zero)
                    {
                        return true;
                    }
                    if (_pinner != null && _pinner.IsOwnHwnd(hwnd))
                    {
                        return true;
                    }
                    if (!IsWindowVisible(hwnd))
                    {
                        return true;
                    }

                    long exStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                    if ((exStyle & WS_EX_TOOLWINDOW) != 0 || (exStyle & WS_EX_NOACTIVATE) != 0)
                    {
                        return true;
                    }

                    IntPtr owner = GetWindow(hwnd, GW_OWNER);
                    if ((exStyle & WS_EX_APPWINDOW) == 0 && owner != IntPtr.Zero)
                    {
                        if (HasVisibleOwner(owner))
                        {
                            return true;
                        }

                        long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
                        bool hasTopLevelFraming = ((style & WS_CAPTION) == WS_CAPTION) || ((style & WS_THICKFRAME) != 0);
                        if (!hasTopLevelFraming)
                        {
                            return true;
                        }
                    }

                    int cloaked = 0;
                    if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0)
                    {
                        return true;
                    }

                    bool isMinimized = IsIconic(hwnd);
                    if (!isMinimized)
                    {
                        RECT winRect;
                        if (GetWindowRect(hwnd, out winRect))
                        {
                            if ((winRect.Right - winRect.Left) <= 1 || (winRect.Bottom - winRect.Top) <= 1)
                            {
                                return true;
                            }
                        }
                    }

                    classBuf.Clear();
                    int classLen = GetClassName(hwnd, classBuf, classBuf.Capacity);
                    string className = classLen > 0 ? classBuf.ToString() : "";
                    if (WindowPinner.IgnoredWindowClasses.Contains(className))
                    {
                        return true;
                    }

                    int titleLen = GetWindowTextLength(hwnd);
                    if (titleLen <= 0)
                    {
                        return true;
                    }

                    titleBuf.Clear();
                    if (titleBuf.Capacity <= titleLen)
                    {
                        titleBuf.Capacity = titleLen + 1;
                    }
                    GetWindowText(hwnd, titleBuf, titleBuf.Capacity);
                    string title = titleBuf.ToString().Trim();
                    if (string.IsNullOrEmpty(title) || IgnoredWindowTitles.Contains(title))
                    {
                        return true;
                    }

                    uint pid;
                    GetWindowThreadProcessId(hwnd, out pid);
                    if (pid == 0 || pid == _selfPid || (electronPid != 0 && pid == electronPid))
                    {
                        return true;
                    }

                    uint effectivePid = pid;
                    bool isAppFrame = string.Equals(className, "ApplicationFrameWindow", StringComparison.OrdinalIgnoreCase);
                    if (isAppFrame)
                    {
                        uint uwpPid = FindChildProcessId(hwnd, pid);
                        if (uwpPid != 0)
                        {
                            effectivePid = uwpPid;
                            RecordUwpPid(hwnd, uwpPid);
                        }
                        else
                        {
                            uint cachedUwpPid;
                            if (TryGetCachedUwpPid(hwnd, processExeMap, out cachedUwpPid))
                            {
                                effectivePid = cachedUwpPid;
                            }
                        }
                    }

                    string snapshotExeFile = null;
                    processExeMap.TryGetValue(effectivePid, out snapshotExeFile);

                    string exePath;
                    string processName;
                    if (isAppFrame && effectivePid == pid)
                    {
                        // Minimized or PLM-suspended UWP frame whose CoreWindow child is temporarily detached
                        exePath = "";
                        processName = InferUwpProcessNameFromTitle(title);
                    }
                    else
                    {
                        exePath = QueryProcessExePath(effectivePid, snapshotExeFile);
                        processName = DeriveProcessName(effectivePid, exePath, snapshotExeFile);
                    }

                    string iconKey = !string.IsNullOrEmpty(exePath)
                        ? exePath.ToLowerInvariant()
                        : ("hwnd:" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture));
                    string iconDataUrl = GetOrExtractIcon(iconKey, exePath, 0, "", exePath, hwnd);

                    Dictionary<string, object> win = new Dictionary<string, object>();
                    win["hwnd"] = hwnd.ToInt64().ToString(CultureInfo.InvariantCulture);
                    win["pid"] = (int)effectivePid;
                    win["processName"] = processName;
                    win["exePath"] = exePath;
                    win["title"] = title;
                    win["isActive"] = (hwnd == fgHwnd);
                    win["isMinimized"] = isMinimized;
                    win["iconDataUrl"] = iconDataUrl;
                    list.Add(win);

                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
            }

            return list;
        }

        private static uint FindChildProcessId(IntPtr parentHwnd, uint parentPid)
        {
            uint foundPid = 0;
            try
            {
                EnumChildWindows(parentHwnd, delegate(IntPtr childHwnd, IntPtr lParam)
                {
                    uint childPid;
                    GetWindowThreadProcessId(childHwnd, out childPid);
                    if (childPid != 0 && childPid != parentPid)
                    {
                        foundPid = childPid;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
            }
            return foundPid;
        }

        private static string QueryProcessExePath(uint pid, string snapshotExeFile)
        {
            IntPtr hProcess = IntPtr.Zero;
            try
            {
                hProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (hProcess != IntPtr.Zero)
                {
                    StringBuilder sb = new StringBuilder(1024);
                    uint size = (uint)sb.Capacity;
                    if (QueryFullProcessImageName(hProcess, 0, sb, ref size) && size > 0)
                    {
                        return sb.ToString();
                    }
                }
            }
            catch
            {
            }
            finally
            {
                if (hProcess != IntPtr.Zero)
                {
                    CloseHandle(hProcess);
                }
            }

            if (!string.IsNullOrEmpty(snapshotExeFile))
            {
                if (string.Equals(snapshotExeFile, "WindowsTerminal.exe", StringComparison.OrdinalIgnoreCase))
                {
                    return "wt.exe";
                }

                try
                {
                    string sysDir = Environment.SystemDirectory;
                    if (!string.IsNullOrEmpty(sysDir))
                    {
                        string sysCandidate = Path.Combine(sysDir, snapshotExeFile);
                        if (File.Exists(sysCandidate))
                        {
                            return sysCandidate;
                        }
                        string psCandidate = Path.Combine(sysDir, @"WindowsPowerShell\v1.0\" + snapshotExeFile);
                        if (File.Exists(psCandidate))
                        {
                            return psCandidate;
                        }
                    }

                    string winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
                    if (!string.IsNullOrEmpty(winDir))
                    {
                        string winCandidate = Path.Combine(winDir, snapshotExeFile);
                        if (File.Exists(winCandidate))
                        {
                            return winCandidate;
                        }
                    }
                }
                catch
                {
                }
            }

            return "";
        }

        private static string DeriveProcessName(uint pid, string exePath, string snapshotExeFile)
        {
            if (!string.IsNullOrEmpty(snapshotExeFile))
            {
                try
                {
                    string snapName = Path.GetFileNameWithoutExtension(snapshotExeFile);
                    if (!string.IsNullOrEmpty(snapName))
                    {
                        return snapName;
                    }
                }
                catch
                {
                }
            }

            if (!string.IsNullOrEmpty(exePath))
            {
                try
                {
                    string name = Path.GetFileNameWithoutExtension(exePath);
                    if (!string.IsNullOrEmpty(name))
                    {
                        return name;
                    }
                }
                catch
                {
                }
            }

            try
            {
                using (Process proc = Process.GetProcessById((int)pid))
                {
                    return proc.ProcessName ?? "";
                }
            }
            catch
            {
                return "";
            }
        }

        private string GetOrExtractIcon(
            string cacheKey,
            string directIconPath,
            int iconIndex,
            string lnkPath,
            string fallbackPath,
            IntPtr windowHwnd)
        {
            if (string.IsNullOrEmpty(cacheKey))
            {
                return null;
            }

            lock (_iconLock)
            {
                string cached;
                if (_iconCache.TryGetValue(cacheKey, out cached))
                {
                    return cached;
                }
            }

            string extracted = ExtractIconDataUrl(directIconPath, iconIndex, lnkPath, fallbackPath, windowHwnd);

            lock (_iconLock)
            {
                if (_iconCache.Count >= MaxIconCacheEntries)
                {
                    _iconCache.Clear();
                }
                _iconCache[cacheKey] = extracted;
            }

            return extracted;
        }

        private static string ExtractIconDataUrl(
            string directIconPath,
            int iconIndex,
            string lnkPath,
            string fallbackPath,
            IntPtr windowHwnd)
        {
            // 1. Primary: 48x48 crisp icon directly from PE/ICO resource via PrivateExtractIcons
            if (!string.IsNullOrEmpty(directIconPath) && File.Exists(directIconPath))
            {
                string fromPrivate = ExtractViaPrivateExtractIcons(directIconPath, iconIndex, 48);
                if (fromPrivate != null)
                {
                    return fromPrivate;
                }
            }

            // 2. Shell 48x48 SHIL_EXTRALARGE image list (works great for .lnk, File Explorer, UWP, EXEs)
            string shellPath = !string.IsNullOrEmpty(lnkPath) && File.Exists(lnkPath)
                ? lnkPath
                : (!string.IsNullOrEmpty(fallbackPath) && File.Exists(fallbackPath) ? fallbackPath : directIconPath);

            if (!string.IsNullOrEmpty(shellPath) && File.Exists(shellPath))
            {
                string fromShell48 = ExtractViaShellExtraLarge(shellPath);
                if (fromShell48 != null)
                {
                    return fromShell48;
                }

                string fromShellLarge = ExtractViaShGetFileInfoLarge(shellPath);
                if (fromShellLarge != null)
                {
                    return fromShellLarge;
                }

                string fromAssociated = ExtractViaAssociatedIcon(shellPath);
                if (fromAssociated != null)
                {
                    return fromAssociated;
                }
            }

            // 3. Window handle icon fallback for running windows without direct exe icon
            if (windowHwnd != IntPtr.Zero && IsWindow(windowHwnd))
            {
                string fromWindow = ExtractFromWindowHandle(windowHwnd);
                if (fromWindow != null)
                {
                    return fromWindow;
                }
            }

            return null;
        }

        private static string ExtractViaPrivateExtractIcons(string filePath, int iconIndex, int size)
        {
            IntPtr[] icons = new IntPtr[1];
            uint[] ids = new uint[1];
            try
            {
                uint count = PrivateExtractIcons(filePath, iconIndex, size, size, icons, ids, 1, 0);
                if (count > 0 && icons[0] != IntPtr.Zero)
                {
                    return ConvertHIconToPngDataUrl(icons[0]);
                }
            }
            catch
            {
            }
            finally
            {
                if (icons[0] != IntPtr.Zero)
                {
                    DestroyIcon(icons[0]);
                }
            }
            return null;
        }

        private static string ExtractViaShellExtraLarge(string filePath)
        {
            IImageList imageList = null;
            IntPtr hIcon = IntPtr.Zero;
            try
            {
                SHFILEINFO shfi = new SHFILEINFO();
                IntPtr res = SHGetFileInfo(
                    filePath,
                    0,
                    ref shfi,
                    (uint)Marshal.SizeOf(typeof(SHFILEINFO)),
                    SHGFI_SYSICONINDEX);
                if (res == IntPtr.Zero)
                {
                    return null;
                }

                Guid iid = IID_IImageList;
                int hr = SHGetImageList(SHIL_EXTRALARGE, ref iid, out imageList);
                if (hr != 0 || imageList == null)
                {
                    return null;
                }

                hr = imageList.GetIcon(shfi.iIcon, ILD_TRANSPARENT, out hIcon);
                if (hr != 0 || hIcon == IntPtr.Zero)
                {
                    return null;
                }

                return ConvertHIconToPngDataUrl(hIcon);
            }
            catch
            {
                return null;
            }
            finally
            {
                if (hIcon != IntPtr.Zero)
                {
                    DestroyIcon(hIcon);
                }
                if (imageList != null)
                {
                    try
                    {
                        Marshal.ReleaseComObject(imageList);
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static string ExtractViaShGetFileInfoLarge(string filePath)
        {
            SHFILEINFO shfi = new SHFILEINFO();
            try
            {
                IntPtr res = SHGetFileInfo(
                    filePath,
                    0,
                    ref shfi,
                    (uint)Marshal.SizeOf(typeof(SHFILEINFO)),
                    SHGFI_ICON | SHGFI_LARGEICON);
                if (res != IntPtr.Zero && shfi.hIcon != IntPtr.Zero)
                {
                    return ConvertHIconToPngDataUrl(shfi.hIcon);
                }
            }
            catch
            {
            }
            finally
            {
                if (shfi.hIcon != IntPtr.Zero)
                {
                    DestroyIcon(shfi.hIcon);
                }
            }
            return null;
        }

        private static string ExtractViaAssociatedIcon(string filePath)
        {
            try
            {
                using (Icon icon = Icon.ExtractAssociatedIcon(filePath))
                {
                    if (icon == null)
                    {
                        return null;
                    }
                    using (Bitmap bmp = icon.ToBitmap())
                    {
                        return BitmapToPngDataUrl(bmp);
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        private static string ExtractFromWindowHandle(IntPtr hwnd)
        {
            try
            {
                IntPtr hIcon = IntPtr.Zero;
                UIntPtr result;
                if (SendMessageTimeout(hwnd, WM_GETICON, new UIntPtr(ICON_BIG), UIntPtr.Zero, SMTO_ABORTIFHUNG, 100, out result) != IntPtr.Zero &&
                    result != UIntPtr.Zero)
                {
                    hIcon = new IntPtr(unchecked((long)result.ToUInt64()));
                }
                if (hIcon == IntPtr.Zero)
                {
                    if (SendMessageTimeout(hwnd, WM_GETICON, new UIntPtr(ICON_SMALL2), UIntPtr.Zero, SMTO_ABORTIFHUNG, 100, out result) != IntPtr.Zero &&
                        result != UIntPtr.Zero)
                    {
                        hIcon = new IntPtr(unchecked((long)result.ToUInt64()));
                    }
                }
                if (hIcon == IntPtr.Zero)
                {
                    hIcon = GetClassLongPtr(hwnd, GCLP_HICON);
                }
                if (hIcon == IntPtr.Zero)
                {
                    hIcon = GetClassLongPtr(hwnd, GCLP_HICONSM);
                }
                if (hIcon != IntPtr.Zero)
                {
                    // Do NOT call DestroyIcon on window-owned HICONs
                    return ConvertHIconToPngDataUrl(hIcon);
                }
            }
            catch
            {
            }
            return null;
        }

        private static string ConvertHIconToPngDataUrl(IntPtr hIcon)
        {
            if (hIcon == IntPtr.Zero)
            {
                return null;
            }
            using (Icon icon = Icon.FromHandle(hIcon))
            using (Bitmap bmp = icon.ToBitmap())
            {
                return BitmapToPngDataUrl(bmp);
            }
        }

        private static string BitmapToPngDataUrl(Bitmap bmp)
        {
            if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0)
            {
                return null;
            }
            using (MemoryStream ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                byte[] bytes = ms.ToArray();
                if (bytes.Length == 0)
                {
                    return null;
                }
                return "data:image/png;base64," + Convert.ToBase64String(bytes);
            }
        }

        private static void RestoreAndForegroundWindow(IntPtr hwnd, IntPtr currentFg)
        {
            if (IsIconic(hwnd))
            {
                ShowWindowAsync(hwnd, SW_RESTORE);
            }

            uint dummyPid;
            uint fgThread = currentFg != IntPtr.Zero ? GetWindowThreadProcessId(currentFg, out dummyPid) : 0U;
            uint targetThread = GetWindowThreadProcessId(hwnd, out dummyPid);
            uint currentThread = GetCurrentThreadId();

            bool attachedFg = false;
            bool attachedTarget = false;
            try
            {
                if (fgThread != 0 && fgThread != currentThread)
                {
                    attachedFg = AttachThreadInput(currentThread, fgThread, true);
                }
                if (targetThread != 0 && targetThread != currentThread && targetThread != fgThread)
                {
                    attachedTarget = AttachThreadInput(currentThread, targetThread, true);
                }
                BringWindowToTop(hwnd);
                SetForegroundWindow(hwnd);
            }
            finally
            {
                if (attachedTarget)
                {
                    AttachThreadInput(currentThread, targetThread, false);
                }
                if (attachedFg)
                {
                    AttachThreadInput(currentThread, fgThread, false);
                }
            }
        }

        public void FocusWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }

            try
            {
                IntPtr fg = GetForegroundWindow();
                RestoreAndForegroundWindow(hwnd, fg);
                if (_trackingEnabled)
                {
                    _wakeEvent.Set();
                }
            }
            catch (Exception ex)
            {
                Program.EmitError("dock", string.Format("FocusWindow failed: {0}", ex.Message));
            }
        }

        public void ActivateWindowOrLaunch(IntPtr hwnd, string exePath, string args)
        {
            if (hwnd != IntPtr.Zero && IsWindow(hwnd))
            {
                try
                {
                    IntPtr fg = GetForegroundWindow();
                    if (hwnd == fg && !IsIconic(hwnd))
                    {
                        ShowWindowAsync(hwnd, SW_MINIMIZE);
                        if (_trackingEnabled)
                        {
                            _wakeEvent.Set();
                        }
                        return;
                    }

                    RestoreAndForegroundWindow(hwnd, fg);
                    if (_trackingEnabled)
                    {
                        _wakeEvent.Set();
                    }
                    return;
                }
                catch (Exception ex)
                {
                    Program.EmitError("dock", string.Format("ActivateWindow failed: {0}", ex.Message));
                }
            }

            LaunchInternal(exePath, args, false);
        }

        public void LaunchNew(string exePath, string args)
        {
            LaunchInternal(exePath, args, true);
        }

        private static bool TryExtractMsixAppUserModelId(string windowsAppsExePath, out string aumid)
        {
            aumid = null;
            if (string.IsNullOrEmpty(windowsAppsExePath))
            {
                return false;
            }

            string marker = @"\WindowsApps\";
            int idx = windowsAppsExePath.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx < 0)
            {
                return false;
            }

            string rest = windowsAppsExePath.Substring(idx + marker.Length);
            int slashIdx = rest.IndexOf('\\');
            string packageFullName = slashIdx > 0 ? rest.Substring(0, slashIdx) : rest;
            int firstUnderscore = packageFullName.IndexOf('_');
            int lastUnderscore = packageFullName.LastIndexOf('_');
            if (firstUnderscore <= 0 || lastUnderscore <= firstUnderscore || lastUnderscore + 1 >= packageFullName.Length)
            {
                return false;
            }

            string pkgName = packageFullName.Substring(0, firstUnderscore);
            string pubId = packageFullName.Substring(lastUnderscore + 1);
            aumid = pkgName + "_" + pubId + "!App";
            return true;
        }

        private void LaunchInternal(string exePath, string args, bool forceNewWindow)
        {
            if (string.IsNullOrWhiteSpace(exePath))
            {
                return;
            }

            try
            {
                string trimmedPath = exePath.Trim();
                if (trimmedPath.IndexOf('%') >= 0)
                {
                    trimmedPath = Environment.ExpandEnvironmentVariables(trimmedPath);
                }
                string effectiveArgs = string.IsNullOrWhiteSpace(args) ? "" : args.Trim();

                string fileName = "";
                string fileStem = "";
                try
                {
                    fileName = Path.GetFileName(trimmedPath) ?? "";
                    fileStem = Path.GetFileNameWithoutExtension(trimmedPath) ?? "";
                }
                catch
                {
                }

                bool isWindowsTerminal =
                    string.Equals(trimmedPath, "wt", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "wt.exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "windowsterminal", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "windowsterminal.exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(fileName, "WindowsTerminal.exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(fileName, "wt.exe", StringComparison.OrdinalIgnoreCase) ||
                    (trimmedPath.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) &&
                     (string.Equals(fileStem, "Windows Terminal", StringComparison.OrdinalIgnoreCase) ||
                      string.Equals(fileStem, "Terminal", StringComparison.OrdinalIgnoreCase)));

                if (isWindowsTerminal)
                {
                    ProcessStartInfo wtPsi = new ProcessStartInfo();
                    wtPsi.FileName = "wt.exe";
                    if (!string.IsNullOrEmpty(effectiveArgs))
                    {
                        wtPsi.Arguments = effectiveArgs;
                    }
                    wtPsi.UseShellExecute = true;
                    try
                    {
                        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                        if (!string.IsNullOrWhiteSpace(userProfile) && Directory.Exists(userProfile))
                        {
                            wtPsi.WorkingDirectory = userProfile;
                        }
                    }
                    catch
                    {
                    }

                    try
                    {
                        Process.Start(wtPsi);
                    }
                    catch
                    {
                        ProcessStartInfo fallbackPsi = new ProcessStartInfo();
                        fallbackPsi.FileName = "explorer.exe";
                        fallbackPsi.Arguments = @"shell:AppsFolder\Microsoft.WindowsTerminal_8wekyb3d8bbwe!App";
                        fallbackPsi.UseShellExecute = true;
                        Process.Start(fallbackPsi);
                    }

                    if (_trackingEnabled)
                    {
                        _wakeEvent.Set();
                    }
                    return;
                }

                bool isSystemSettings =
                    string.Equals(trimmedPath, "ms-settings:", StringComparison.OrdinalIgnoreCase) ||
                    trimmedPath.StartsWith("ms-settings:", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "systemsettings", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "systemsettings.exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(fileName, "SystemSettings.exe", StringComparison.OrdinalIgnoreCase) ||
                    (trimmedPath.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) &&
                     (string.Equals(fileStem, "Settings", StringComparison.OrdinalIgnoreCase) ||
                      string.Equals(fileStem, "Cài đặt", StringComparison.OrdinalIgnoreCase)));

                if (isSystemSettings)
                {
                    ProcessStartInfo setPsi = new ProcessStartInfo();
                    setPsi.FileName = trimmedPath.StartsWith("ms-settings:", StringComparison.OrdinalIgnoreCase)
                        ? trimmedPath
                        : "ms-settings:";
                    setPsi.UseShellExecute = true;
                    Process.Start(setPsi);

                    if (_trackingEnabled)
                    {
                        _wakeEvent.Set();
                    }
                    return;
                }

                bool isExplorer =
                    string.Equals(trimmedPath, "explorer", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(trimmedPath, "explorer.exe", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(fileName, "explorer.exe", StringComparison.OrdinalIgnoreCase);

                if (isExplorer)
                {
                    ProcessStartInfo expPsi = new ProcessStartInfo();
                    expPsi.FileName = "explorer.exe";
                    expPsi.Arguments = string.IsNullOrEmpty(effectiveArgs)
                        ? "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"
                        : effectiveArgs;
                    expPsi.UseShellExecute = true;
                    Process.Start(expPsi);

                    if (_trackingEnabled)
                    {
                        _wakeEvent.Set();
                    }
                    return;
                }

                if (forceNewWindow && string.IsNullOrEmpty(effectiveArgs))
                {
                    if (string.Equals(fileStem, "chrome", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(fileStem, "msedge", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(fileStem, "brave", StringComparison.OrdinalIgnoreCase))
                    {
                        effectiveArgs = "--new-window";
                    }
                    else if (string.Equals(fileStem, "code", StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(fileStem, "code - insiders", StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(fileStem, "codium", StringComparison.OrdinalIgnoreCase))
                    {
                        effectiveArgs = "-n";
                    }
                }

                bool isWindowsAppsPath = trimmedPath.IndexOf(@"\WindowsApps\", StringComparison.OrdinalIgnoreCase) >= 0;
                string launchFileName = trimmedPath;

                // Ensure bare process names (e.g. "chrome", "msedge", "powershell") resolve via App Paths
                if (!launchFileName.Contains(@"\") &&
                    !launchFileName.Contains("/") &&
                    !launchFileName.Contains(":") &&
                    string.IsNullOrEmpty(Path.GetExtension(launchFileName)))
                {
                    launchFileName = launchFileName + ".exe";
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = launchFileName;
                if (!string.IsNullOrEmpty(effectiveArgs))
                {
                    psi.Arguments = effectiveArgs;
                }
                psi.UseShellExecute = true;

                if (!isWindowsAppsPath)
                {
                    try
                    {
                        string dir = Path.GetDirectoryName(trimmedPath);
                        if (!string.IsNullOrWhiteSpace(dir) && Directory.Exists(dir))
                        {
                            psi.WorkingDirectory = dir;
                        }
                    }
                    catch
                    {
                    }
                }

                try
                {
                    Process.Start(psi);
                }
                catch
                {
                    string aumid;
                    if (isWindowsAppsPath && TryExtractMsixAppUserModelId(trimmedPath, out aumid))
                    {
                        ProcessStartInfo msixFallback = new ProcessStartInfo();
                        msixFallback.FileName = "explorer.exe";
                        msixFallback.Arguments = @"shell:AppsFolder\" + aumid;
                        msixFallback.UseShellExecute = true;
                        Process.Start(msixFallback);
                    }
                    else
                    {
                        throw;
                    }
                }

                if (_trackingEnabled)
                {
                    _wakeEvent.Set();
                }
            }
            catch (Exception ex)
            {
                Program.EmitError("dock", string.Format("Launch failed: {0}", ex.Message));
            }
        }

        public void CloseWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }
            try
            {
                PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                if (_trackingEnabled)
                {
                    _wakeEvent.Set();
                }
            }
            catch (Exception ex)
            {
                Program.EmitError("dock", string.Format("CloseWindow failed: {0}", ex.Message));
            }
        }

        public void OpenStartMenu()
        {
            try
            {
                keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
                keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            }
            catch (Exception ex)
            {
                Program.EmitError("dock", string.Format("OpenStartMenu failed: {0}", ex.Message));
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _trackingEnabled = false;
            _shutdownEvent.Set();
            _wakeEvent.Set();

            Thread poll = _pollThread;
            if (poll != null && poll.IsAlive)
            {
                poll.Join(400);
            }

            _shutdownEvent.Dispose();
            _wakeEvent.Dispose();
        }
    }
}

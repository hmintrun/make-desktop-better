using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace LiquidBridge
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    internal sealed class WindowPinner : IDisposable
    {
        private const int GWL_STYLE = -16;
        private const int GWL_EXSTYLE = -20;
        private const int GWLP_HWNDPARENT = -8;

        private const long WS_CAPTION = 0x00C00000L;
        private const long WS_THICKFRAME = 0x00040000L;

        private const long WS_EX_TRANSPARENT = 0x00000020L;
        private const long WS_EX_TOOLWINDOW = 0x00000080L;
        private const long WS_EX_APPWINDOW = 0x00040000L;
        private const long WS_EX_LAYERED = 0x00080000L;
        private const uint LWA_ALPHA = 0x00000002;

        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const int SW_SHOWNOACTIVATE = 4;

        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        private const int DWMWA_CLOAKED = 14;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_DONOTROUND = 1;
        private const int DWMWA_BORDER_COLOR = 34;
        private const int DWMWA_COLOR_NONE = unchecked((int)0xFFFFFFFE);

        private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
        private const uint EVENT_SYSTEM_MOVESIZEEND = 0x000B;
        private const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
        private const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
        private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        private const uint WM_QUIT = 0x0012;
        private const uint WM_TIMER = 0x0113;

        private static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        internal static readonly HashSet<string> IgnoredWindowClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "Windows.UI.Core.CoreWindow",
            "EdgeUiInputTopWndClass",
            "NativeHWNDHost",
            "DummyDWMListenerWindow",
            "ForegroundStaging",
            "ApplicationManager_DesktopShellWindow",
            "TaskListThumbnailWnd",
            "NotifyIconOverflowWindow",
            "TopLevelWindowForOverflowXamlIsland",
            "Xaml_WindowedPopupClass",
        };

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        private delegate void WinEventDelegate(
            IntPtr hWinEventHook,
            uint eventType,
            IntPtr hwnd,
            int idObject,
            int idChild,
            uint dwEventThread,
            uint dwmsEventTime);

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int x;
            public int y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public POINT pt;
        }

        private struct WorkspaceVisibilitySnapshot
        {
            public bool IslandObstructed;
            public bool DockObstructed;
            public bool DesktopOccluded;
            public bool FullscreenActive;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(
            IntPtr hwndParent,
            IntPtr hwndChildAfter,
            string lpszClass,
            string lpszWindow);

        [DllImport("user32.dll")]
        private static extern IntPtr GetShellWindow();

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetLayeredWindowAttributes(
            IntPtr hwnd,
            out uint crKey,
            out byte bAlpha,
            out uint dwFlags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
        private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
        private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetWindowPos(
            IntPtr hWnd,
            IntPtr hWndInsertAfter,
            int X,
            int Y,
            int cx,
            int cy,
            uint uFlags);

        [DllImport("user32.dll")]
        private static extern IntPtr SetWinEventHook(
            uint eventMin,
            uint eventMax,
            IntPtr hmodWinEventProc,
            WinEventDelegate lpfnWinEventProc,
            uint idProcess,
            uint idThread,
            uint dwFlags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

        [DllImport("user32.dll")]
        private static extern IntPtr SetTimer(IntPtr hWnd, IntPtr nIDEvent, uint uElapse, IntPtr lpTimerFunc);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool KillTimer(IntPtr hWnd, IntPtr uIDEvent);

        [DllImport("user32.dll")]
        private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool TranslateMessage(ref MSG lpMsg);

        [DllImport("user32.dll")]
        private static extern IntPtr DispatchMessage(ref MSG lpMsg);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        private readonly object _sync = new object();
        private IntPtr _pinnedHwnd = IntPtr.Zero;
        private IntPtr _islandHwnd = IntPtr.Zero;
        private IntPtr _dockHwnd = IntPtr.Zero;
        private uint _electronPid;
        private RECT _displayBounds;
        private bool _hasDisplayBounds;
        private RECT _islandZone;
        private bool _hasIslandZone;
        private RECT _dockZone;
        private bool _hasDockZone;
        private bool _hasWorkspaceZones;
        private bool? _lastObstructed;
        private bool _hasLastWorkspace;
        private WorkspaceVisibilitySnapshot _lastWorkspace;
        private Thread _hookThread;
        private uint _hookThreadId;
        private WinEventDelegate _winEventProc;
        private IntPtr _hookForeground = IntPtr.Zero;
        private IntPtr _hookMinimize = IntPtr.Zero;
        private IntPtr _hookMoveSize = IntPtr.Zero;
        private volatile bool _disposed;

        public uint ElectronPid
        {
            get
            {
                lock (_sync)
                {
                    return _electronPid;
                }
            }
        }

        public bool IsOwnHwnd(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero)
            {
                return false;
            }
            lock (_sync)
            {
                return hwnd == _pinnedHwnd || hwnd == _islandHwnd || hwnd == _dockHwnd;
            }
        }

        private void CapturePidFromHwndLocked(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }
            uint pid;
            if (GetWindowThreadProcessId(hwnd, out pid) != 0 && pid != 0)
            {
                _electronPid = pid;
            }
        }

        private static bool IsValidRect(RECT r)
        {
            return r.Right > r.Left && r.Bottom > r.Top;
        }

        private static bool RectsIntersect(RECT a, RECT b)
        {
            return a.Left < b.Right &&
                   a.Right > b.Left &&
                   a.Top < b.Bottom &&
                   a.Bottom > b.Top;
        }

        public void StripChrome(IntPtr hwnd, bool keepTopMost)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }

            lock (_sync)
            {
                if (_electronPid == 0)
                {
                    CapturePidFromHwndLocked(hwnd);
                }
            }

            try
            {
                long exStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                exStyle |= WS_EX_TOOLWINDOW;
                exStyle &= ~WS_EX_APPWINDOW;
                SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(exStyle));

                int cornerPref = DWMWCP_DONOTROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref cornerPref, sizeof(int));

                int borderColor = DWMWA_COLOR_NONE;
                DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref borderColor, sizeof(int));

                SetWindowPos(
                    hwnd,
                    keepTopMost ? HWND_TOPMOST : HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            catch (Exception ex)
            {
                Program.EmitError("pinner", ex.Message);
            }
        }

        public void SetWindowRect(IntPtr hwnd, int x, int y, int w, int h, bool topMost)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }

            lock (_sync)
            {
                if (_electronPid == 0)
                {
                    CapturePidFromHwndLocked(hwnd);
                }
            }

            try
            {
                SetWindowPos(
                    hwnd,
                    topMost ? HWND_TOPMOST : HWND_BOTTOM,
                    x,
                    y,
                    w,
                    h,
                    SWP_NOACTIVATE);
            }
            catch (Exception ex)
            {
                Program.EmitError("pinner", ex.Message);
            }
        }

        public void PinDesktop(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                return;
            }

            lock (_sync)
            {
                _pinnedHwnd = hwnd;
                CapturePidFromHwndLocked(hwnd);

                try
                {
                    IntPtr owner = FindWindow("Progman", null);
                    if (owner == IntPtr.Zero)
                    {
                        owner = GetShellWindow();
                    }
                    if (owner != IntPtr.Zero && owner != hwnd)
                    {
                        SetWindowLongPtr(hwnd, GWLP_HWNDPARENT, owner);
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("pinner", ex.Message);
                }

                StripChrome(hwnd, false);
                EnsureHookThreadLocked();
            }
        }

        public void SetIslandZone(IntPtr islandHwnd, int left, int top, int right, int bottom)
        {
            if (right <= left || bottom <= top)
            {
                return;
            }

            lock (_sync)
            {
                if (islandHwnd != IntPtr.Zero && IsWindow(islandHwnd))
                {
                    _islandHwnd = islandHwnd;
                    CapturePidFromHwndLocked(islandHwnd);
                }
                _islandZone = new RECT
                {
                    Left = left,
                    Top = top,
                    Right = right,
                    Bottom = bottom
                };
                _hasIslandZone = true;
                EnsureHookThreadLocked();
            }

            EvaluateObstruction(true);
        }

        public void SetWorkspaceZones(
            IntPtr desktopHwnd,
            IntPtr islandHwnd,
            IntPtr dockHwnd,
            RECT displayBounds,
            RECT islandZone,
            RECT dockZone)
        {
            lock (_sync)
            {
                if (desktopHwnd != IntPtr.Zero && IsWindow(desktopHwnd))
                {
                    _pinnedHwnd = desktopHwnd;
                    CapturePidFromHwndLocked(desktopHwnd);
                }
                if (islandHwnd != IntPtr.Zero && IsWindow(islandHwnd))
                {
                    _islandHwnd = islandHwnd;
                    CapturePidFromHwndLocked(islandHwnd);
                }
                if (dockHwnd != IntPtr.Zero && IsWindow(dockHwnd))
                {
                    _dockHwnd = dockHwnd;
                    CapturePidFromHwndLocked(dockHwnd);
                }
                else
                {
                    _dockHwnd = IntPtr.Zero;
                }

                _displayBounds = displayBounds;
                _hasDisplayBounds = IsValidRect(displayBounds);

                _islandZone = islandZone;
                _hasIslandZone = IsValidRect(islandZone);

                _dockZone = dockZone;
                _hasDockZone = IsValidRect(dockZone);

                _hasWorkspaceZones = _hasDisplayBounds || _hasIslandZone || _hasDockZone;
                if (_hasWorkspaceZones)
                {
                    EnsureHookThreadLocked();
                }
            }

            EvaluateObstruction(true);
        }

        public void EvaluateObstruction(bool forceEmit)
        {
            if (_disposed)
            {
                return;
            }

            RECT displayBounds;
            bool hasDisplayBounds;
            RECT islandZone;
            bool hasIslandZone;
            RECT dockZone;
            bool hasDockZone;
            bool hasWorkspaceZones;
            IntPtr pinnedHwnd;
            IntPtr islandHwnd;
            IntPtr dockHwnd;
            uint electronPid;

            lock (_sync)
            {
                if (!_hasIslandZone && !_hasDockZone && !_hasDisplayBounds)
                {
                    return;
                }
                displayBounds = _displayBounds;
                hasDisplayBounds = _hasDisplayBounds;
                islandZone = _islandZone;
                hasIslandZone = _hasIslandZone;
                dockZone = _dockZone;
                hasDockZone = _hasDockZone;
                hasWorkspaceZones = _hasWorkspaceZones;
                pinnedHwnd = _pinnedHwnd;
                islandHwnd = _islandHwnd;
                dockHwnd = _dockHwnd;
                electronPid = _electronPid;
            }

            WorkspaceVisibilitySnapshot snap = ScanWorkspaceVisibility(
                displayBounds,
                hasDisplayBounds,
                islandZone,
                hasIslandZone,
                dockZone,
                hasDockZone,
                pinnedHwnd,
                islandHwnd,
                dockHwnd,
                electronPid);

            bool shouldEmitIsland = false;
            bool shouldEmitWorkspace = false;

            lock (_sync)
            {
                if (hasIslandZone && (forceEmit || !_lastObstructed.HasValue || _lastObstructed.Value != snap.IslandObstructed))
                {
                    _lastObstructed = snap.IslandObstructed;
                    shouldEmitIsland = true;
                }

                if (hasWorkspaceZones)
                {
                    bool changed = !_hasLastWorkspace ||
                        _lastWorkspace.IslandObstructed != snap.IslandObstructed ||
                        _lastWorkspace.DockObstructed != snap.DockObstructed ||
                        _lastWorkspace.DesktopOccluded != snap.DesktopOccluded ||
                        _lastWorkspace.FullscreenActive != snap.FullscreenActive;

                    if (forceEmit || changed)
                    {
                        _lastWorkspace = snap;
                        _hasLastWorkspace = true;
                        shouldEmitWorkspace = true;
                    }
                }
            }

            if (shouldEmitIsland)
            {
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["obstructed"] = snap.IslandObstructed;
                Program.EmitEnvelope("islandObstruction", payload);
            }

            if (shouldEmitWorkspace)
            {
                Dictionary<string, object> wsPayload = new Dictionary<string, object>();
                wsPayload["islandObstructed"] = snap.IslandObstructed;
                wsPayload["dockObstructed"] = snap.DockObstructed;
                wsPayload["desktopOccluded"] = snap.DesktopOccluded;
                wsPayload["fullscreenActive"] = snap.FullscreenActive;
                Program.EmitEnvelope("workspaceVisibility", wsPayload);
            }
        }

        private static WorkspaceVisibilitySnapshot ScanWorkspaceVisibility(
            RECT displayBounds,
            bool hasDisplayBounds,
            RECT islandZone,
            bool hasIslandZone,
            RECT dockZone,
            bool hasDockZone,
            IntPtr pinnedHwnd,
            IntPtr islandHwnd,
            IntPtr dockHwnd,
            uint electronPid)
        {
            WorkspaceVisibilitySnapshot result = new WorkspaceVisibilitySnapshot();
            StringBuilder classBuf = new StringBuilder(128);
            IntPtr fgHwnd = GetForegroundWindow();
            bool seenTopNormalOnDisplay = false;

            int displayWidth = hasDisplayBounds ? (displayBounds.Right - displayBounds.Left) : 0;
            int displayHeight = hasDisplayBounds ? (displayBounds.Bottom - displayBounds.Top) : 0;
            long displayArea = hasDisplayBounds ? ((long)displayWidth * (long)displayHeight) : 0L;
            if (displayArea <= 0)
            {
                hasDisplayBounds = false;
            }

            try
            {
                EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
                {
                    if (hwnd == IntPtr.Zero || hwnd == pinnedHwnd || hwnd == islandHwnd || hwnd == dockHwnd)
                    {
                        return true;
                    }

                    if (!IsWindowVisible(hwnd) || IsIconic(hwnd))
                    {
                        return true;
                    }

                    classBuf.Clear();
                    int classLen = GetClassName(hwnd, classBuf, classBuf.Capacity);
                    string className = classLen > 0 ? classBuf.ToString() : "";

                    // Stop Z-order walk when reaching the Desktop host (handles Win+D cleanly)
                    if (string.Equals(className, "WorkerW", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(className, "Progman", StringComparison.OrdinalIgnoreCase))
                    {
                        if (FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
                        {
                            return false;
                        }
                        return true;
                    }

                    if (IgnoredWindowClasses.Contains(className))
                    {
                        return true;
                    }

                    if (electronPid != 0)
                    {
                        uint pid;
                        GetWindowThreadProcessId(hwnd, out pid);
                        if (pid == electronPid)
                        {
                            return true;
                        }
                    }

                    long exStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                    if ((exStyle & WS_EX_TOOLWINDOW) != 0)
                    {
                        return true;
                    }
                    if ((exStyle & WS_EX_LAYERED) != 0)
                    {
                        if ((exStyle & WS_EX_TRANSPARENT) != 0)
                        {
                            return true;
                        }
                        uint crKey;
                        byte alpha;
                        uint flags;
                        if (GetLayeredWindowAttributes(hwnd, out crKey, out alpha, out flags) &&
                            (flags & LWA_ALPHA) != 0 &&
                            alpha == 0)
                        {
                            return true;
                        }
                    }

                    int cloaked = 0;
                    if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0)
                    {
                        return true;
                    }

                    if (GetWindowTextLength(hwnd) <= 0)
                    {
                        return true;
                    }

                    RECT rect;
                    if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) != 0)
                    {
                        if (!GetWindowRect(hwnd, out rect))
                        {
                            return true;
                        }
                    }

                    int width = rect.Right - rect.Left;
                    int height = rect.Bottom - rect.Top;
                    if (width < 120 || height < 80)
                    {
                        return true;
                    }

                    if (hasIslandZone && !result.IslandObstructed && RectsIntersect(rect, islandZone))
                    {
                        result.IslandObstructed = true;
                    }

                    if (hasDockZone && !result.DockObstructed && RectsIntersect(rect, dockZone))
                    {
                        result.DockObstructed = true;
                    }

                    if (hasDisplayBounds)
                    {
                        int ix1 = Math.Max(rect.Left, displayBounds.Left);
                        int iy1 = Math.Max(rect.Top, displayBounds.Top);
                        int ix2 = Math.Min(rect.Right, displayBounds.Right);
                        int iy2 = Math.Min(rect.Bottom, displayBounds.Bottom);
                        int iw = ix2 - ix1;
                        int ih = iy2 - iy1;

                        if (iw > 0 && ih > 0)
                        {
                            long overlapArea = (long)iw * (long)ih;
                            double areaRatio = (double)overlapArea / (double)displayArea;
                            bool isZoomed = IsZoomed(hwnd);

                            if (!result.DesktopOccluded)
                            {
                                if (areaRatio >= 0.72)
                                {
                                    result.DesktopOccluded = true;
                                }
                                else if (isZoomed)
                                {
                                    int centerX = (rect.Left + rect.Right) / 2;
                                    int centerY = (rect.Top + rect.Bottom) / 2;
                                    bool centerOnDisplay =
                                        centerX >= displayBounds.Left &&
                                        centerX < displayBounds.Right &&
                                        centerY >= displayBounds.Top &&
                                        centerY < displayBounds.Bottom;
                                    if (centerOnDisplay || areaRatio >= 0.40)
                                    {
                                        result.DesktopOccluded = true;
                                    }
                                }
                            }

                            if (!result.FullscreenActive && (hwnd == fgHwnd || !seenTopNormalOnDisplay))
                            {
                                double widthRatio = (double)iw / (double)displayWidth;
                                double heightRatio = (double)ih / (double)displayHeight;
                                if (widthRatio >= 0.99 && heightRatio >= 0.99)
                                {
                                    long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
                                    bool isMaximizedWithChrome = isZoomed &&
                                        (((style & WS_CAPTION) == WS_CAPTION) || ((style & WS_THICKFRAME) != 0));
                                    if (!isMaximizedWithChrome)
                                    {
                                        result.FullscreenActive = true;
                                        result.DesktopOccluded = true;
                                    }
                                }
                            }

                            seenTopNormalOnDisplay = true;
                        }
                    }

                    bool islandDone = !hasIslandZone || result.IslandObstructed;
                    bool dockDone = !hasDockZone || result.DockObstructed;
                    bool displayDone = !hasDisplayBounds || (result.DesktopOccluded && result.FullscreenActive);
                    if (islandDone && dockDone && displayDone)
                    {
                        return false;
                    }

                    return true;
                }, IntPtr.Zero);
            }
            catch
            {
            }

            return result;
        }

        public void KeepBottom(IntPtr hwnd)
        {
            IntPtr target = hwnd != IntPtr.Zero ? hwnd : _pinnedHwnd;
            if (target == IntPtr.Zero || !IsWindow(target))
            {
                return;
            }

            try
            {
                if (IsIconic(target) || !IsWindowVisible(target))
                {
                    ShowWindowAsync(target, SW_SHOWNOACTIVATE);
                }
                SetWindowPos(target, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            catch
            {
            }
        }

        private void EnsureHookThreadLocked()
        {
            if (_hookThread != null || _disposed)
            {
                return;
            }

            _winEventProc = new WinEventDelegate(OnWinEvent);
            _hookThread = new Thread(HookMessageLoop);
            _hookThread.IsBackground = true;
            _hookThread.SetApartmentState(ApartmentState.STA);
            _hookThread.Start();
        }

        private void HookMessageLoop()
        {
            _hookThreadId = GetCurrentThreadId();
            _hookForeground = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                IntPtr.Zero,
                _winEventProc,
                0,
                0,
                WINEVENT_OUTOFCONTEXT);

            _hookMinimize = SetWinEventHook(
                EVENT_SYSTEM_MINIMIZESTART,
                EVENT_SYSTEM_MINIMIZEEND,
                IntPtr.Zero,
                _winEventProc,
                0,
                0,
                WINEVENT_OUTOFCONTEXT);

            _hookMoveSize = SetWinEventHook(
                EVENT_SYSTEM_MOVESIZEEND,
                EVENT_SYSTEM_MOVESIZEEND,
                IntPtr.Zero,
                _winEventProc,
                0,
                0,
                WINEVENT_OUTOFCONTEXT);

            IntPtr timerId = SetTimer(IntPtr.Zero, IntPtr.Zero, 350, IntPtr.Zero);

            MSG msg;
            while (!_disposed && GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message == WM_TIMER)
                {
                    EvaluateObstruction(false);
                }
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }

            if (timerId != IntPtr.Zero)
            {
                KillTimer(IntPtr.Zero, timerId);
            }
            if (_hookForeground != IntPtr.Zero)
            {
                UnhookWinEvent(_hookForeground);
                _hookForeground = IntPtr.Zero;
            }
            if (_hookMinimize != IntPtr.Zero)
            {
                UnhookWinEvent(_hookMinimize);
                _hookMinimize = IntPtr.Zero;
            }
            if (_hookMoveSize != IntPtr.Zero)
            {
                UnhookWinEvent(_hookMoveSize);
                _hookMoveSize = IntPtr.Zero;
            }
        }

        private void OnWinEvent(
            IntPtr hWinEventHook,
            uint eventType,
            IntPtr hwnd,
            int idObject,
            int idChild,
            uint dwEventThread,
            uint dwmsEventTime)
        {
            if (_disposed)
            {
                return;
            }

            IntPtr target = _pinnedHwnd;
            if (target != IntPtr.Zero && IsWindow(target))
            {
                if (eventType == EVENT_SYSTEM_MINIMIZESTART ||
                    eventType == EVENT_SYSTEM_MINIMIZEEND ||
                    eventType == EVENT_SYSTEM_FOREGROUND)
                {
                    if (IsIconic(target) || !IsWindowVisible(target))
                    {
                        ShowWindowAsync(target, SW_SHOWNOACTIVATE);
                    }
                    SetWindowPos(target, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                }
            }

            EvaluateObstruction(false);
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;

            if (_hookThreadId != 0)
            {
                PostThreadMessage(_hookThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
            }
            if (_hookThread != null && _hookThread.IsAlive)
            {
                _hookThread.Join(300);
            }
            _winEventProc = null;
        }
    }
}

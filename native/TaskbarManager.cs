using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using Microsoft.Win32;

namespace LiquidBridge
{
    internal sealed class TaskbarManager : IDisposable
    {
        private const uint ABM_GETSTATE = 0x00000004;
        private const uint ABM_SETSTATE = 0x0000000A;
        private const int ABS_AUTOHIDE = 0x00000001;

        private const int SW_HIDE = 0;
        private const int SW_SHOWNOACTIVATE = 4;
        private const int SW_SHOW = 5;

        private const int WCA_ACCENT_POLICY = 19;
        private const int ACCENT_DISABLED = 0;
        private const int ACCENT_ENABLE_TRANSPARENTGRADIENT = 2;
        private const int ACCENT_ENABLE_BLURBEHIND = 3;
        private const int ACCENT_ENABLE_ACRYLICBLURBEHIND = 4;

        private const uint WM_SETTINGCHANGE = 0x001A;
        private const uint SMTO_ABORTIFHUNG = 0x0002;
        private static readonly IntPtr HWND_BROADCAST = new IntPtr(0xFFFF);

        private const string RegistryPathAdvanced = @"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
        private const string RegistryPathSearch = @"Software\Microsoft\Windows\CurrentVersion\Search";
        private const string ValueTaskbarAl = "TaskbarAl";
        private const string ValueSearchboxMode = "SearchboxTaskbarMode";

        private const int RefreshIntervalMs = 800;
        private const int DefaultPeekDurationMs = 8000;

        [StructLayout(LayoutKind.Sequential)]
        private struct APPBARDATA
        {
            public int cbSize;
            public IntPtr hWnd;
            public uint uCallbackMessage;
            public uint uEdge;
            public RECT rc;
            public IntPtr lParam;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct AccentPolicy
        {
            public int AccentState;
            public int AccentFlags;
            public uint GradientColor;
            public int AnimationId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowCompositionAttributeData
        {
            public int Attribute;
            public IntPtr Data;
            public IntPtr SizeOfData;
        }

        [DllImport("shell32.dll", CallingConvention = CallingConvention.StdCall)]
        private static extern UIntPtr SHAppBarMessage(uint dwMessage, ref APPBARDATA pData);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(
            IntPtr hwndParent,
            IntPtr hwndChildAfter,
            string lpszClass,
            string lpszWindow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern int SetWindowCompositionAttribute(IntPtr hwnd, ref WindowCompositionAttributeData data);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr SendMessageTimeout(
            IntPtr hWnd,
            uint Msg,
            UIntPtr wParam,
            string lParam,
            uint fuFlags,
            uint uTimeout,
            out UIntPtr lpdwResult);

        [DllImport("kernel32.dll")]
        private static extern ulong GetTickCount64();

        private readonly object _sync = new object();
        private readonly bool _originalAutoHide;
        private readonly int? _originalTaskbarAl;
        private readonly int? _originalSearchMode;

        private bool _desiredAutoHide;
        private bool _autoHideModified;
        private bool _trayHidden;
        private bool _peekActive;
        private ulong _peekUntilTick;
        private bool _accentModified;
        private bool _taskbarAlModified;
        private bool _searchModeModified;
        private string _currentStyle = "default";
        private Timer _refreshTimer;
        private volatile bool _disposed;

        public TaskbarManager()
        {
            _originalAutoHide = QueryAutoHide();
            _originalTaskbarAl = ReadRegDword(RegistryPathAdvanced, ValueTaskbarAl);
            _originalSearchMode = ReadRegDword(RegistryPathSearch, ValueSearchboxMode);
        }

        public bool IsTaskbarHidden
        {
            get
            {
                lock (_sync)
                {
                    return _trayHidden && !_peekActive;
                }
            }
        }

        public void Configure(bool autoHide, string style, bool centerAlign, bool compactSearch)
        {
            if (_disposed)
            {
                return;
            }

            string normalizedStyle = NormalizeStyle(style);
            bool effectiveAutoHide = autoHide ? true : _originalAutoHide;
            bool regChanged = false;

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }

                _desiredAutoHide = autoHide;
                _peekActive = false;
                _peekUntilTick = 0;

                if (autoHide)
                {
                    try
                    {
                        _autoHideModified = true;
                        SetAutoHide(true);
                    }
                    catch (Exception ex)
                    {
                        Program.EmitError("taskbar", string.Format("AutoHide failed: {0}", ex.Message));
                    }

                    try
                    {
                        _trayHidden = true;
                        HideAllTaskbars();
                    }
                    catch (Exception ex)
                    {
                        Program.EmitError("taskbar", string.Format("Taskbar hide failed: {0}", ex.Message));
                    }
                }
                else
                {
                    if (_trayHidden)
                    {
                        try
                        {
                            EnsureAllTaskbarsVisible();
                        }
                        catch (Exception ex)
                        {
                            Program.EmitError("taskbar", string.Format("Taskbar show failed: {0}", ex.Message));
                        }
                        _trayHidden = false;
                    }

                    try
                    {
                        if (_autoHideModified || QueryAutoHide() != _originalAutoHide)
                        {
                            SetAutoHide(_originalAutoHide);
                        }
                        _autoHideModified = false;
                    }
                    catch (Exception ex)
                    {
                        Program.EmitError("taskbar", string.Format("AutoHide restore failed: {0}", ex.Message));
                    }

                    if (!_originalAutoHide)
                    {
                        try
                        {
                            EnsureAllTaskbarsVisible();
                        }
                        catch
                        {
                        }
                    }
                }

                try
                {
                    _currentStyle = normalizedStyle;
                    if (!string.Equals(normalizedStyle, "default", StringComparison.OrdinalIgnoreCase))
                    {
                        _accentModified = true;
                        ApplyAccentToAllTaskbars(normalizedStyle);
                    }
                    else if (_accentModified)
                    {
                        ApplyAccentToAllTaskbars("default");
                        _accentModified = false;
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("Accent failed: {0}", ex.Message));
                }

                UpdateRefreshTimerLocked();

                try
                {
                    int desiredAl = centerAlign ? 1 : (_originalTaskbarAl.HasValue ? _originalTaskbarAl.Value : 0);
                    int? currentAl = ReadRegDword(RegistryPathAdvanced, ValueTaskbarAl);
                    if (!currentAl.HasValue || currentAl.Value != desiredAl)
                    {
                        WriteRegDword(RegistryPathAdvanced, ValueTaskbarAl, desiredAl);
                        _taskbarAlModified = true;
                        regChanged = true;
                    }

                    int desiredSearch = compactSearch ? 1 : (_originalSearchMode.HasValue ? _originalSearchMode.Value : 2);
                    int? currentSearch = ReadRegDword(RegistryPathSearch, ValueSearchboxMode);
                    if (!currentSearch.HasValue || currentSearch.Value != desiredSearch)
                    {
                        WriteRegDword(RegistryPathSearch, ValueSearchboxMode, desiredSearch);
                        _searchModeModified = true;
                        regChanged = true;
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("Registry update failed: {0}", ex.Message));
                }
            }

            if (regChanged)
            {
                BroadcastSettingChange();
            }

            EmitTaskbarState(true, effectiveAutoHide, normalizedStyle, centerAlign, compactSearch);
        }

        public void OpenTrayOverflow()
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                if (_disposed)
                {
                    return;
                }
                if (IsTaskbarHidden || QueryAutoHide())
                {
                    PeekTaskbar(DefaultPeekDurationMs);
                }

                try
                {
                    IntPtr taskbar = FindWindow("Shell_TrayWnd", null);
                    if (taskbar == IntPtr.Zero)
                    {
                        return;
                    }
                    AutomationElement root = AutomationElement.FromHandle(taskbar);
                    Condition chevron = new AndCondition(
                        new PropertyCondition(AutomationElement.AutomationIdProperty, "SystemTrayIcon"),
                        new PropertyCondition(AutomationElement.ClassNameProperty, "SystemTray.NormalButton"));
                    for (int attempt = 0; attempt < 3 && !_disposed; attempt++)
                    {
                        if (attempt > 0)
                        {
                            Thread.Sleep(100);
                        }
                        AutomationElementCollection matches = root.FindAll(TreeScope.Descendants, chevron);
                        object pattern;
                        if (matches.Count == 1 && !matches[0].Current.IsOffscreen &&
                            matches[0].TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                        {
                            ((InvokePattern)pattern).Invoke();
                            return;
                        }
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", "OpenTrayOverflow failed: " + ex.Message);
                }
            });
        }

        public void PeekTaskbar(int durationMs)
        {
            if (_disposed)
            {
                return;
            }

            int clampedMs = durationMs > 0 ? durationMs : DefaultPeekDurationMs;
            if (clampedMs < 1000)
            {
                clampedMs = 1000;
            }
            else if (clampedMs > 60000)
            {
                clampedMs = 60000;
            }

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }

                _peekUntilTick = GetTickCount64() + (ulong)clampedMs;
                _peekActive = true;

                try
                {
                    EnsureAllTaskbarsVisible();
                    SetAutoHide(false);
                    _autoHideModified = true;
                    EnsureAllTaskbarsVisible();

                    IntPtr primaryTray = FindWindow("Shell_TrayWnd", null);
                    if (primaryTray != IntPtr.Zero && IsWindow(primaryTray))
                    {
                        SetForegroundWindow(primaryTray);
                    }

                    if (!string.Equals(_currentStyle, "default", StringComparison.OrdinalIgnoreCase))
                    {
                        ApplyAccentToAllTaskbars(_currentStyle);
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("PeekTaskbar failed: {0}", ex.Message));
                }

                UpdateRefreshTimerLocked();
            }
        }

        public void RestoreOriginal()
        {
            if (_disposed)
            {
                return;
            }

            bool regChanged = false;
            bool restoredCenter;
            bool restoredCompact;

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }

                StopRefreshTimerLocked();
                _desiredAutoHide = false;
                _peekActive = false;
                _peekUntilTick = 0;
                _trayHidden = false;
                _currentStyle = "default";

                EnsureAllTaskbarsVisible();

                try
                {
                    SetAutoHide(_originalAutoHide);
                    _autoHideModified = false;
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("Restore AutoHide failed: {0}", ex.Message));
                }

                EnsureAllTaskbarsVisible();

                try
                {
                    ApplyAccentToAllTaskbars("default");
                    _accentModified = false;
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("Restore Accent failed: {0}", ex.Message));
                }

                try
                {
                    if (_taskbarAlModified)
                    {
                        RestoreRegDword(RegistryPathAdvanced, ValueTaskbarAl, _originalTaskbarAl);
                        _taskbarAlModified = false;
                        regChanged = true;
                    }
                    if (_searchModeModified)
                    {
                        RestoreRegDword(RegistryPathSearch, ValueSearchboxMode, _originalSearchMode);
                        _searchModeModified = false;
                        regChanged = true;
                    }
                }
                catch (Exception ex)
                {
                    Program.EmitError("taskbar", string.Format("Restore Registry failed: {0}", ex.Message));
                }

                restoredCenter = _originalTaskbarAl.HasValue && _originalTaskbarAl.Value == 1;
                restoredCompact = _originalSearchMode.HasValue && _originalSearchMode.Value == 1;
            }

            if (regChanged)
            {
                BroadcastSettingChange();
            }

            EmitTaskbarState(false, _originalAutoHide, "default", restoredCenter, restoredCompact);
        }

        private static void EmitTaskbarState(
            bool applied,
            bool autoHide,
            string style,
            bool centerAlign,
            bool compactSearch)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["applied"] = applied;
            payload["autoHide"] = autoHide;
            payload["style"] = style;
            payload["centerAlign"] = centerAlign;
            payload["compactSearch"] = compactSearch;
            Program.EmitEnvelope("taskbarState", payload);
        }

        private static string NormalizeStyle(string style)
        {
            if (string.IsNullOrWhiteSpace(style))
            {
                return "default";
            }
            string s = style.Trim().ToLowerInvariant();
            if (s == "clear" || s == "acrylic" || s == "blur" || s == "default")
            {
                return s;
            }
            return "default";
        }

        private static bool QueryAutoHide()
        {
            try
            {
                APPBARDATA abd = new APPBARDATA();
                abd.cbSize = Marshal.SizeOf(typeof(APPBARDATA));
                abd.hWnd = FindWindow("Shell_TrayWnd", null);
                ulong state = SHAppBarMessage(ABM_GETSTATE, ref abd).ToUInt64();
                return (state & (ulong)ABS_AUTOHIDE) != 0;
            }
            catch
            {
                return false;
            }
        }

        private static void SetAutoHide(bool enable)
        {
            APPBARDATA abd = new APPBARDATA();
            abd.cbSize = Marshal.SizeOf(typeof(APPBARDATA));
            abd.hWnd = FindWindow("Shell_TrayWnd", null);
            abd.lParam = new IntPtr(enable ? ABS_AUTOHIDE : 0);
            SHAppBarMessage(ABM_SETSTATE, ref abd);
        }

        private static List<IntPtr> GetAllTaskbarHwnds()
        {
            List<IntPtr> handles = new List<IntPtr>();
            IntPtr primary = FindWindow("Shell_TrayWnd", null);
            if (primary != IntPtr.Zero && IsWindow(primary))
            {
                handles.Add(primary);
            }

            IntPtr secondary = IntPtr.Zero;
            int guard = 0;
            while (guard < 32)
            {
                guard++;
                secondary = FindWindowEx(IntPtr.Zero, secondary, "Shell_SecondaryTrayWnd", null);
                if (secondary == IntPtr.Zero)
                {
                    break;
                }
                if (IsWindow(secondary))
                {
                    handles.Add(secondary);
                }
            }
            return handles;
        }

        private static void HideAllTaskbars()
        {
            List<IntPtr> hwnds = GetAllTaskbarHwnds();
            for (int i = 0; i < hwnds.Count; i++)
            {
                IntPtr hwnd = hwnds[i];
                if (hwnd != IntPtr.Zero)
                {
                    try
                    {
                        ShowWindow(hwnd, SW_HIDE);
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static void EnsureAllTaskbarsVisible()
        {
            List<IntPtr> hwnds = GetAllTaskbarHwnds();
            for (int i = 0; i < hwnds.Count; i++)
            {
                IntPtr hwnd = hwnds[i];
                if (hwnd == IntPtr.Zero)
                {
                    continue;
                }
                try
                {
                    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    if (!IsWindowVisible(hwnd))
                    {
                        ShowWindow(hwnd, SW_SHOW);
                    }
                }
                catch
                {
                }
            }
        }

        private static void ApplyAccentToAllTaskbars(string style)
        {
            AccentPolicy policy = BuildAccentPolicy(style);
            List<IntPtr> hwnds = GetAllTaskbarHwnds();
            if (hwnds.Count == 0)
            {
                return;
            }

            int policySize = Marshal.SizeOf(typeof(AccentPolicy));
            IntPtr policyPtr = Marshal.AllocHGlobal(policySize);
            try
            {
                Marshal.StructureToPtr(policy, policyPtr, false);
                WindowCompositionAttributeData data = new WindowCompositionAttributeData();
                data.Attribute = WCA_ACCENT_POLICY;
                data.Data = policyPtr;
                data.SizeOfData = new IntPtr(policySize);

                for (int i = 0; i < hwnds.Count; i++)
                {
                    SetWindowCompositionAttribute(hwnds[i], ref data);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(policyPtr);
            }
        }

        private static AccentPolicy BuildAccentPolicy(string style)
        {
            AccentPolicy policy = new AccentPolicy();
            if (string.Equals(style, "clear", StringComparison.OrdinalIgnoreCase))
            {
                policy.AccentState = ACCENT_ENABLE_TRANSPARENTGRADIENT;
                policy.AccentFlags = 2;
                policy.GradientColor = 0x01000000U;
            }
            else if (string.Equals(style, "acrylic", StringComparison.OrdinalIgnoreCase))
            {
                policy.AccentState = ACCENT_ENABLE_ACRYLICBLURBEHIND;
                policy.AccentFlags = 2;
                policy.GradientColor = 0x55121826U;
            }
            else if (string.Equals(style, "blur", StringComparison.OrdinalIgnoreCase))
            {
                policy.AccentState = ACCENT_ENABLE_BLURBEHIND;
                policy.AccentFlags = 0;
                policy.GradientColor = 0U;
            }
            else
            {
                policy.AccentState = ACCENT_DISABLED;
                policy.AccentFlags = 0;
                policy.GradientColor = 0U;
            }
            policy.AnimationId = 0;
            return policy;
        }

        private void UpdateRefreshTimerLocked()
        {
            bool shouldRun = _trayHidden
                || _peekActive
                || !string.Equals(_currentStyle, "default", StringComparison.OrdinalIgnoreCase);

            if (shouldRun)
            {
                StartRefreshTimerLocked();
            }
            else
            {
                StopRefreshTimerLocked();
            }
        }

        private void StartRefreshTimerLocked()
        {
            if (_refreshTimer == null && !_disposed)
            {
                _refreshTimer = new Timer(OnRefreshTimerTick, null, RefreshIntervalMs, RefreshIntervalMs);
            }
        }

        private void StopRefreshTimerLocked()
        {
            if (_refreshTimer != null)
            {
                try
                {
                    _refreshTimer.Dispose();
                }
                catch
                {
                }
                _refreshTimer = null;
            }
        }

        private void OnRefreshTimerTick(object state)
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

                if (_peekActive)
                {
                    if (GetTickCount64() < _peekUntilTick)
                    {
                        if (!string.Equals(_currentStyle, "default", StringComparison.OrdinalIgnoreCase))
                        {
                            try
                            {
                                ApplyAccentToAllTaskbars(_currentStyle);
                            }
                            catch
                            {
                            }
                        }
                        return;
                    }

                    _peekActive = false;
                    _peekUntilTick = 0;

                    if (_desiredAutoHide)
                    {
                        try
                        {
                            SetAutoHide(true);
                            _autoHideModified = true;
                        }
                        catch
                        {
                        }

                        try
                        {
                            HideAllTaskbars();
                            _trayHidden = true;
                        }
                        catch
                        {
                        }
                    }
                    else
                    {
                        try
                        {
                            SetAutoHide(_originalAutoHide);
                            _autoHideModified = false;
                        }
                        catch
                        {
                        }

                        EnsureAllTaskbarsVisible();
                        _trayHidden = false;
                    }

                    UpdateRefreshTimerLocked();
                }

                if (_trayHidden)
                {
                    try
                    {
                        if (!QueryAutoHide())
                        {
                            SetAutoHide(true);
                            _autoHideModified = true;
                        }
                    }
                    catch
                    {
                    }

                    try
                    {
                        List<IntPtr> hwnds = GetAllTaskbarHwnds();
                        for (int i = 0; i < hwnds.Count; i++)
                        {
                            IntPtr hwnd = hwnds[i];
                            if (hwnd != IntPtr.Zero && IsWindowVisible(hwnd))
                            {
                                ShowWindow(hwnd, SW_HIDE);
                            }
                        }
                    }
                    catch
                    {
                    }
                }

                if (!string.Equals(_currentStyle, "default", StringComparison.OrdinalIgnoreCase))
                {
                    try
                    {
                        ApplyAccentToAllTaskbars(_currentStyle);
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static int? ReadRegDword(string subKeyPath, string valueName)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(subKeyPath, false))
                {
                    if (key == null)
                    {
                        return null;
                    }
                    object val = key.GetValue(valueName, null);
                    if (val == null)
                    {
                        return null;
                    }
                    return Convert.ToInt32(val);
                }
            }
            catch
            {
                return null;
            }
        }

        private static void WriteRegDword(string subKeyPath, string valueName, int value)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(subKeyPath))
            {
                if (key != null)
                {
                    key.SetValue(valueName, value, RegistryValueKind.DWord);
                }
            }
        }

        private static void RestoreRegDword(string subKeyPath, string valueName, int? originalValue)
        {
            if (originalValue.HasValue)
            {
                WriteRegDword(subKeyPath, valueName, originalValue.Value);
            }
            else
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(subKeyPath, true))
                {
                    if (key != null)
                    {
                        key.DeleteValue(valueName, false);
                    }
                }
            }
        }

        private static void BroadcastSettingChange()
        {
            try
            {
                UIntPtr result;
                SendMessageTimeout(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    UIntPtr.Zero,
                    "TraySettings",
                    SMTO_ABORTIFHUNG,
                    500,
                    out result);
            }
            catch
            {
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }

            bool restoreAutoHide;
            bool restoreTrayHidden;
            bool restoreAccent;
            bool restoreTaskbarAl;
            bool restoreSearchMode;

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                _disposed = true;
                StopRefreshTimerLocked();
                restoreAutoHide = _autoHideModified;
                restoreTrayHidden = _trayHidden || _peekActive;
                restoreAccent = _accentModified;
                restoreTaskbarAl = _taskbarAlModified;
                restoreSearchMode = _searchModeModified;
                _desiredAutoHide = false;
                _autoHideModified = false;
                _trayHidden = false;
                _peekActive = false;
                _peekUntilTick = 0;
                _accentModified = false;
                _taskbarAlModified = false;
                _searchModeModified = false;
                _currentStyle = "default";
            }

            EnsureAllTaskbarsVisible();

            if (restoreAutoHide || restoreTrayHidden)
            {
                try
                {
                    SetAutoHide(_originalAutoHide);
                }
                catch
                {
                }
            }

            EnsureAllTaskbarsVisible();

            if (restoreAccent)
            {
                try
                {
                    ApplyAccentToAllTaskbars("default");
                }
                catch
                {
                }
            }

            bool regRestored = false;
            if (restoreTaskbarAl)
            {
                try
                {
                    RestoreRegDword(RegistryPathAdvanced, ValueTaskbarAl, _originalTaskbarAl);
                    regRestored = true;
                }
                catch
                {
                }
            }

            if (restoreSearchMode)
            {
                try
                {
                    RestoreRegDword(RegistryPathSearch, ValueSearchboxMode, _originalSearchMode);
                    regRestored = true;
                }
                catch
                {
                }
            }

            if (regRestored)
            {
                BroadcastSettingChange();
            }
        }
    }
}

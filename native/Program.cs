using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace LiquidBridge
{
    internal static class Program
    {
        private const int PROCESS_PER_MONITOR_DPI_AWARE = 2;
        private const uint SYNCHRONIZE = 0x00100000;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x00001000;

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_BASIC_INFORMATION
        {
            public IntPtr Reserved1;
            public IntPtr PebBaseAddress;
            public IntPtr Reserved2_0;
            public IntPtr Reserved2_1;
            public IntPtr UniqueProcessId;
            public IntPtr InheritedFromUniqueProcessId;
        }

        private delegate bool ConsoleCtrlHandlerRoutine(uint ctrlType);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("shcore.dll", SetLastError = true)]
        private static extern int SetProcessDpiAwareness(int awareness);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetProcessDPIAware();

        [DllImport("ntdll.dll")]
        private static extern int NtQueryInformationProcess(
            IntPtr processHandle,
            int processInformationClass,
            ref PROCESS_BASIC_INFORMATION processInformation,
            int processInformationLength,
            out int returnLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(
            uint dwDesiredAccess,
            [MarshalAs(UnmanagedType.Bool)] bool bInheritHandle,
            uint dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetProcessTimes(
            IntPtr hProcess,
            out long lpCreationTime,
            out long lpExitTime,
            out long lpKernelTime,
            out long lpUserTime);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetConsoleCtrlHandler(ConsoleCtrlHandlerRoutine handler, [MarshalAs(UnmanagedType.Bool)] bool add);

        private sealed class NativeProcessWaitHandle : WaitHandle
        {
            public NativeProcessWaitHandle(IntPtr existingHandle)
            {
                SafeWaitHandle = new SafeWaitHandle(existingHandle, true);
            }
        }

        private static readonly object StdoutLock = new object();
        private static readonly JavaScriptSerializer Json = CreateSerializer();
        private static readonly ManualResetEventSlim ShutdownEvent = new ManualResetEventSlim(false);
        private static readonly ManualResetEventSlim TelemetryWakeEvent = new ManualResetEventSlim(false);
        private static volatile bool _suppressErrorsToStdout = false;
        private static volatile int _telemetryIntervalMs = 1200;
        private static volatile bool _telemetryPaused = false;
        private static ConsoleCtrlHandlerRoutine _consoleCtrlDelegate;

        private static void EnablePerMonitorDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    return;
                }
            }
            catch
            {
            }

            try
            {
                int hr = SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE);
                if (hr == 0 || hr == unchecked((int)0x80070005))
                {
                    return;
                }
            }
            catch
            {
            }

            try
            {
                SetProcessDPIAware();
            }
            catch
            {
            }
        }

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = int.MaxValue;
            return serializer;
        }

        internal static long NowUnixMs()
        {
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return (long)(DateTime.UtcNow - epoch).TotalMilliseconds;
        }

        internal static double SafeDouble(double value, int digits)
        {
            if (double.IsNaN(value) || double.IsInfinity(value))
            {
                return 0.0;
            }
            return Math.Round(value, digits);
        }

        internal static void EmitEnvelope(string type, object data)
        {
            Dictionary<string, object> envelope = new Dictionary<string, object>();
            envelope["type"] = type;
            envelope["data"] = data;
            WriteJsonLine(envelope);
        }

        internal static void EmitError(string scope, string message)
        {
            if (_suppressErrorsToStdout)
            {
                return;
            }
            Dictionary<string, object> err = new Dictionary<string, object>();
            err["scope"] = scope ?? "unknown";
            err["message"] = message ?? "";
            EmitEnvelope("error", err);
        }

        private static void WriteJsonLine(object payload)
        {
            string line;
            lock (StdoutLock)
            {
                line = Json.Serialize(payload);
                Console.Out.WriteLine(line);
                Console.Out.Flush();
            }
        }

        private static int QueryParentProcessId()
        {
            try
            {
                PROCESS_BASIC_INFORMATION pbi = new PROCESS_BASIC_INFORMATION();
                int retLen;
                int status = NtQueryInformationProcess(
                    Process.GetCurrentProcess().Handle,
                    0,
                    ref pbi,
                    Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION)),
                    out retLen);
                if (status == 0)
                {
                    long ppid = pbi.InheritedFromUniqueProcessId.ToInt64();
                    if (ppid > 0 && ppid <= int.MaxValue)
                    {
                        return (int)ppid;
                    }
                }
            }
            catch
            {
            }
            return 0;
        }

        private static void StartParentWatchdog(int explicitParentPid)
        {
            int targetPid = explicitParentPid > 0 ? explicitParentPid : QueryParentProcessId();
            if (targetPid <= 0)
            {
                return;
            }

            IntPtr parentHandle = IntPtr.Zero;
            try
            {
                parentHandle = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)targetPid);
                if (parentHandle == IntPtr.Zero)
                {
                    return;
                }

                long parentCreated;
                long parentExit;
                long parentKernel;
                long parentUser;
                long selfCreated;
                long selfExit;
                long selfKernel;
                long selfUser;

                if (GetProcessTimes(parentHandle, out parentCreated, out parentExit, out parentKernel, out parentUser)
                    && GetProcessTimes(Process.GetCurrentProcess().Handle, out selfCreated, out selfExit, out selfKernel, out selfUser))
                {
                    if (parentCreated > selfCreated)
                    {
                        CloseHandle(parentHandle);
                        return;
                    }
                }

                NativeProcessWaitHandle waitHandle = new NativeProcessWaitHandle(parentHandle);
                parentHandle = IntPtr.Zero; // Ownership transferred to SafeWaitHandle

                Thread watchdog = new Thread(delegate()
                {
                    try
                    {
                        using (waitHandle)
                        {
                            WaitHandle[] handles = new WaitHandle[]
                            {
                                ShutdownEvent.WaitHandle,
                                waitHandle
                            };
                            int signaled = WaitHandle.WaitAny(handles);
                            if (signaled == 1)
                            {
                                ShutdownEvent.Set();
                            }
                        }
                    }
                    catch
                    {
                    }
                });
                watchdog.IsBackground = true;
                watchdog.Start();
            }
            catch
            {
                if (parentHandle != IntPtr.Zero)
                {
                    CloseHandle(parentHandle);
                }
            }
        }

        private static int RunOnce()
        {
            _suppressErrorsToStdout = true;
            TelemetryCollector telemetry = null;
            SmtcMonitor smtc = null;
            AudioVisualizer audio = null;
            DockAppTracker dockTracker = null;
            SystemControls systemControls = null;

            try
            {
                telemetry = new TelemetryCollector();
                telemetry.Prime();

                smtc = new SmtcMonitor(false);
                smtc.InitializeSync();

                audio = new AudioVisualizer(false);
                audio.InitializeSync();

                dockTracker = new DockAppTracker(null);
                systemControls = new SystemControls(false);

                // Warm up PDH counters and process CPU delta (~350ms)
                Thread.Sleep(350);

                Dictionary<string, object> result = new Dictionary<string, object>();
                result["media"] = smtc.GetSnapshot();
                result["telemetry"] = telemetry.Collect();
                result["audio"] = audio.SampleOnce();
                result["processes"] = telemetry.GetTopProcesses(5);
                result["dockApps"] = dockTracker.GetSnapshot();
                result["systemStatus"] = systemControls.GetSnapshot();

                WriteJsonLine(result);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(ex.ToString());
                return 1;
            }
            finally
            {
                if (systemControls != null)
                {
                    systemControls.Dispose();
                }
                if (dockTracker != null)
                {
                    dockTracker.Dispose();
                }
                if (audio != null)
                {
                    audio.Dispose();
                }
                if (smtc != null)
                {
                    smtc.Dispose();
                }
                if (telemetry != null)
                {
                    telemetry.Dispose();
                }
            }
        }

        private static IntPtr ParseHwnd(object raw)
        {
            if (raw == null)
            {
                return IntPtr.Zero;
            }
            string s = Convert.ToString(raw, CultureInfo.InvariantCulture);
            if (string.IsNullOrWhiteSpace(s))
            {
                return IntPtr.Zero;
            }
            s = s.Trim();
            long val;
            if (s.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            {
                if (long.TryParse(s.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out val))
                {
                    return new IntPtr(val);
                }
            }
            else if (long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out val))
            {
                return new IntPtr(val);
            }
            return IntPtr.Zero;
        }

        private static int ReadInt(Dictionary<string, object> dict, string key, int fallback)
        {
            if (dict != null && dict.ContainsKey(key) && dict[key] != null)
            {
                try
                {
                    return Convert.ToInt32(dict[key], CultureInfo.InvariantCulture);
                }
                catch
                {
                }
            }
            return fallback;
        }

        private static bool ReadBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            if (dict != null && dict.ContainsKey(key) && dict[key] != null)
            {
                try
                {
                    return Convert.ToBoolean(dict[key], CultureInfo.InvariantCulture);
                }
                catch
                {
                }
            }
            return fallback;
        }

        private static string ReadString(Dictionary<string, object> dict, string key, string fallback)
        {
            if (dict != null && dict.ContainsKey(key) && dict[key] != null)
            {
                return Convert.ToString(dict[key], CultureInfo.InvariantCulture) ?? fallback;
            }
            return fallback;
        }

        private static RECT ParseRect(object raw)
        {
            RECT rect = new RECT();
            Dictionary<string, object> dict = raw as Dictionary<string, object>;
            if (dict == null)
            {
                return rect;
            }

            if (dict.ContainsKey("left") || dict.ContainsKey("right") || dict.ContainsKey("top") || dict.ContainsKey("bottom"))
            {
                rect.Left = ReadInt(dict, "left", 0);
                rect.Top = ReadInt(dict, "top", 0);
                rect.Right = ReadInt(dict, "right", 0);
                rect.Bottom = ReadInt(dict, "bottom", 0);
                return rect;
            }

            int x = ReadInt(dict, "x", 0);
            int y = ReadInt(dict, "y", 0);
            int w = dict.ContainsKey("width") ? ReadInt(dict, "width", 0) : ReadInt(dict, "w", 0);
            int h = dict.ContainsKey("height") ? ReadInt(dict, "height", 0) : ReadInt(dict, "h", 0);
            rect.Left = x;
            rect.Top = y;
            rect.Right = x + w;
            rect.Bottom = y + h;
            return rect;
        }

        private static void HandleCommand(
            string line,
            SmtcMonitor smtc,
            TelemetryCollector telemetry,
            AudioVisualizer audio,
            WindowPinner pinner,
            TaskbarManager taskbarManager,
            DockAppTracker dockTracker,
            SystemControls systemControls)
        {
            line = line.TrimStart('\uFEFF', '\u200B').Trim();
            if (string.IsNullOrWhiteSpace(line))
            {
                return;
            }

            Dictionary<string, object> msg;
            try
            {
                msg = Json.Deserialize<Dictionary<string, object>>(line);
            }
            catch (Exception ex)
            {
                EmitError("stdin", string.Format("Invalid JSON command: {0}", ex.Message));
                return;
            }

            if (msg == null || !msg.ContainsKey("cmd"))
            {
                return;
            }

            string cmd = Convert.ToString(msg["cmd"], CultureInfo.InvariantCulture);
            if (string.Equals(cmd, "shutdown", StringComparison.OrdinalIgnoreCase))
            {
                ShutdownEvent.Set();
                return;
            }
            if (string.Equals(cmd, "media", StringComparison.OrdinalIgnoreCase))
            {
                string action = ReadString(msg, "action", "");
                double positionSec = 0.0;
                if (msg.ContainsKey("positionSec") && msg["positionSec"] != null)
                {
                    positionSec = Convert.ToDouble(msg["positionSec"], CultureInfo.InvariantCulture);
                }
                smtc.ExecuteCommand(action, positionSec);
                return;
            }
            if (string.Equals(cmd, "volume", StringComparison.OrdinalIgnoreCase))
            {
                float? level = null;
                bool? mute = null;
                if (msg.ContainsKey("level") && msg["level"] != null)
                {
                    level = (float)Convert.ToDouble(msg["level"], CultureInfo.InvariantCulture);
                }
                if (msg.ContainsKey("mute") && msg["mute"] != null)
                {
                    mute = Convert.ToBoolean(msg["mute"], CultureInfo.InvariantCulture);
                }
                audio.SetVolume(level, mute);
                return;
            }
            if (string.Equals(cmd, "processes", StringComparison.OrdinalIgnoreCase))
            {
                List<Dictionary<string, object>> procs = telemetry.GetTopProcesses(5);
                EmitEnvelope("processes", procs);
                return;
            }
            if (string.Equals(cmd, "audioStream", StringComparison.OrdinalIgnoreCase))
            {
                bool enabled = ReadBool(msg, "enabled", false);
                audio.SetStreamingEnabled(enabled);
                return;
            }
            if (string.Equals(cmd, "pinDesktop", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                pinner.PinDesktop(hwnd);
                return;
            }
            if (string.Equals(cmd, "keepBottom", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                pinner.KeepBottom(hwnd);
                return;
            }
            if (string.Equals(cmd, "stripChrome", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                bool topMost = ReadBool(msg, "topMost", false);
                pinner.StripChrome(hwnd, topMost);
                return;
            }
            if (string.Equals(cmd, "setBounds", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                int x = ReadInt(msg, "x", 0);
                int y = ReadInt(msg, "y", 0);
                int w = ReadInt(msg, "w", 0);
                int h = ReadInt(msg, "h", 0);
                bool topMost = ReadBool(msg, "topMost", false);
                pinner.SetWindowRect(hwnd, x, y, w, h, topMost);
                return;
            }
            if (string.Equals(cmd, "setIslandZone", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                int left = ReadInt(msg, "left", 0);
                int top = ReadInt(msg, "top", 0);
                int right = ReadInt(msg, "right", 0);
                int bottom = ReadInt(msg, "bottom", 0);
                pinner.SetIslandZone(hwnd, left, top, right, bottom);
                return;
            }
            if (string.Equals(cmd, "setWorkspaceZones", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr desktopHwnd = msg.ContainsKey("desktopHwnd") ? ParseHwnd(msg["desktopHwnd"]) : IntPtr.Zero;
                IntPtr islandHwnd = msg.ContainsKey("islandHwnd") ? ParseHwnd(msg["islandHwnd"]) : IntPtr.Zero;
                IntPtr dockHwnd = msg.ContainsKey("dockHwnd") ? ParseHwnd(msg["dockHwnd"]) : IntPtr.Zero;
                RECT displayBounds = msg.ContainsKey("displayBounds") ? ParseRect(msg["displayBounds"]) : new RECT();
                RECT islandZone = msg.ContainsKey("islandZone") ? ParseRect(msg["islandZone"]) : new RECT();
                RECT dockZone = msg.ContainsKey("dockZone") ? ParseRect(msg["dockZone"]) : new RECT();
                pinner.SetWorkspaceZones(desktopHwnd, islandHwnd, dockHwnd, displayBounds, islandZone, dockZone);
                return;
            }
            if (string.Equals(cmd, "configureTaskbar", StringComparison.OrdinalIgnoreCase))
            {
                bool autoHide = msg.ContainsKey("autoHide")
                    ? ReadBool(msg, "autoHide", false)
                    : ReadBool(msg, "hybridAutoHide", false);
                string style = ReadString(msg, "style", "default");
                bool centerAlign = ReadBool(msg, "centerAlign", false);
                bool compactSearch = ReadBool(msg, "compactSearch", false);
                taskbarManager.Configure(autoHide, style, centerAlign, compactSearch);
                return;
            }
            if (string.Equals(cmd, "restoreTaskbar", StringComparison.OrdinalIgnoreCase))
            {
                taskbarManager.RestoreOriginal();
                return;
            }
            if (string.Equals(cmd, "peekTaskbar", StringComparison.OrdinalIgnoreCase))
            {
                int durationMs = ReadInt(msg, "durationMs", ReadInt(msg, "value", 8000));
                taskbarManager.PeekTaskbar(durationMs > 0 ? durationMs : 8000);
                return;
            }
            if (string.Equals(cmd, "setTelemetryInterval", StringComparison.OrdinalIgnoreCase))
            {
                if (msg.ContainsKey("intervalMs") && msg["intervalMs"] != null)
                {
                    int interval = ReadInt(msg, "intervalMs", _telemetryIntervalMs);
                    if (interval < 600)
                    {
                        interval = 600;
                    }
                    else if (interval > 15000)
                    {
                        interval = 15000;
                    }
                    _telemetryIntervalMs = interval;
                }
                if (msg.ContainsKey("paused") && msg["paused"] != null)
                {
                    _telemetryPaused = ReadBool(msg, "paused", _telemetryPaused);
                }
                TelemetryWakeEvent.Set();
                return;
            }
            if (string.Equals(cmd, "setDockTracking", StringComparison.OrdinalIgnoreCase))
            {
                bool enabled = ReadBool(msg, "enabled", false);
                dockTracker.SetTrackingEnabled(enabled);
                systemControls.SetPollingEnabled(enabled);
                return;
            }
            if (string.Equals(cmd, "requestDockApps", StringComparison.OrdinalIgnoreCase))
            {
                dockTracker.RequestSnapshot();
                return;
            }
            if (string.Equals(cmd, "requestSystemStatus", StringComparison.OrdinalIgnoreCase))
            {
                systemControls.RequestSnapshot();
                return;
            }
            if (string.Equals(cmd, "systemControl", StringComparison.OrdinalIgnoreCase))
            {
                string action = ReadString(msg, "action", "");
                int value = ReadInt(msg, "value", -1);
                if (value < 0 && msg.ContainsKey("level"))
                {
                    value = ReadInt(msg, "level", -1);
                }
                if (value < 0 && msg.ContainsKey("durationMs"))
                {
                    value = ReadInt(msg, "durationMs", -1);
                }
                systemControls.ExecuteControl(action, value, taskbarManager);
                return;
            }
            if (string.Equals(cmd, "dockActivate", StringComparison.OrdinalIgnoreCase))
            {
                object attention;
                if (msg.TryGetValue("acknowledgeAttention", out attention)) dockTracker.AcknowledgeAttention(attention);
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                string exePath = msg.ContainsKey("exePath")
                    ? ReadString(msg, "exePath", "")
                    : ReadString(msg, "targetPath", "");
                string args = ReadString(msg, "args", "");
                dockTracker.ActivateWindowOrLaunch(hwnd, exePath, args);
                return;
            }
            if (string.Equals(cmd, "dockFocus", StringComparison.OrdinalIgnoreCase))
            {
                object attention;
                if (msg.TryGetValue("acknowledgeAttention", out attention)) dockTracker.AcknowledgeAttention(attention);
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                dockTracker.FocusWindow(hwnd);
                return;
            }
            if (string.Equals(cmd, "dockLaunch", StringComparison.OrdinalIgnoreCase))
            {
                string exePath = msg.ContainsKey("exePath")
                    ? ReadString(msg, "exePath", "")
                    : ReadString(msg, "targetPath", "");
                string args = ReadString(msg, "args", "");
                dockTracker.LaunchNew(exePath, args);
                return;
            }
            if (string.Equals(cmd, "dockClose", StringComparison.OrdinalIgnoreCase))
            {
                IntPtr hwnd = msg.ContainsKey("hwnd") ? ParseHwnd(msg["hwnd"]) : IntPtr.Zero;
                dockTracker.CloseWindow(hwnd);
                return;
            }
            if (string.Equals(cmd, "dockOpenStart", StringComparison.OrdinalIgnoreCase))
            {
                dockTracker.OpenStartMenu();
                return;
            }
        }

        public static int Main(string[] args)
        {
            EnablePerMonitorDpiAwareness();

            UTF8Encoding utf8NoBom = new UTF8Encoding(false);
            Console.OutputEncoding = utf8NoBom;
            Console.InputEncoding = utf8NoBom;

            int explicitParentPid = 0;
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--once", StringComparison.OrdinalIgnoreCase))
                {
                    return RunOnce();
                }
                if ((string.Equals(args[i], "--parent-pid", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(args[i], "--ppid", StringComparison.OrdinalIgnoreCase))
                    && i + 1 < args.Length)
                {
                    int parsedPid;
                    if (int.TryParse(args[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedPid) && parsedPid > 0)
                    {
                        explicitParentPid = parsedPid;
                    }
                    i++;
                }
                else if (args[i] != null && args[i].StartsWith("--parent-pid=", StringComparison.OrdinalIgnoreCase))
                {
                    int parsedPid;
                    if (int.TryParse(args[i].Substring("--parent-pid=".Length), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedPid) && parsedPid > 0)
                    {
                        explicitParentPid = parsedPid;
                    }
                }
            }

            TelemetryCollector telemetry = null;
            SmtcMonitor smtc = null;
            AudioVisualizer audio = null;
            WindowPinner pinner = null;
            TaskbarManager taskbarManager = null;
            DockAppTracker dockTracker = null;
            SystemControls systemControls = null;

            ConsoleCancelEventHandler cancelHandler = delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                ShutdownEvent.Set();
            };

            EventHandler processExitHandler = delegate(object sender, EventArgs e)
            {
                ShutdownEvent.Set();
                if (taskbarManager != null)
                {
                    taskbarManager.Dispose();
                }
            };

            UnhandledExceptionEventHandler unhandledHandler = delegate(object sender, UnhandledExceptionEventArgs e)
            {
                ShutdownEvent.Set();
                if (taskbarManager != null)
                {
                    taskbarManager.Dispose();
                }
            };

            _consoleCtrlDelegate = delegate(uint ctrlType)
            {
                ShutdownEvent.Set();
                if (taskbarManager != null)
                {
                    taskbarManager.Dispose();
                }
                return false;
            };

            Console.CancelKeyPress += cancelHandler;
            AppDomain.CurrentDomain.ProcessExit += processExitHandler;
            AppDomain.CurrentDomain.UnhandledException += unhandledHandler;
            try
            {
                SetConsoleCtrlHandler(_consoleCtrlDelegate, true);
            }
            catch
            {
            }

            try
            {
                StartParentWatchdog(explicitParentPid);

                telemetry = new TelemetryCollector();
                smtc = new SmtcMonitor(true);
                audio = new AudioVisualizer(true);
                pinner = new WindowPinner();
                taskbarManager = new TaskbarManager();
                dockTracker = new DockAppTracker(pinner);
                systemControls = new SystemControls(true);

                smtc.Start();
                audio.Start();

                // Background telemetry loop (adjustable 600..15000ms cadence + pause support)
                Thread telemetryThread = new Thread(delegate()
                {
                    try
                    {
                        telemetry.Prime();
                    }
                    catch (Exception ex)
                    {
                        EmitError("telemetry", ex.Message);
                    }
                    if (ShutdownEvent.Wait(350))
                    {
                        return;
                    }

                    WaitHandle[] waitHandles = new WaitHandle[]
                    {
                        ShutdownEvent.WaitHandle,
                        TelemetryWakeEvent.WaitHandle
                    };

                    while (!ShutdownEvent.IsSet)
                    {
                        TelemetryWakeEvent.Reset();

                        if (_telemetryPaused)
                        {
                            int pauseIdx = WaitHandle.WaitAny(waitHandles);
                            if (pauseIdx == 0)
                            {
                                break;
                            }
                            continue;
                        }

                        try
                        {
                            Dictionary<string, object> snap = telemetry.Collect();
                            EmitEnvelope("telemetry", snap);
                        }
                        catch (Exception ex)
                        {
                            EmitError("telemetry", ex.Message);
                        }

                        int sleepMs = _telemetryIntervalMs;
                        int waitIdx = WaitHandle.WaitAny(waitHandles, sleepMs);
                        if (waitIdx == 0)
                        {
                            break;
                        }
                    }
                });
                telemetryThread.IsBackground = true;
                telemetryThread.Start();

                // Stdin reader loop
                Thread stdinThread = new Thread(delegate()
                {
                    try
                    {
                        string line;
                        while (!ShutdownEvent.IsSet && (line = Console.In.ReadLine()) != null)
                        {
                            HandleCommand(
                                line,
                                smtc,
                                telemetry,
                                audio,
                                pinner,
                                taskbarManager,
                                dockTracker,
                                systemControls);
                        }
                    }
                    catch (Exception ex)
                    {
                        EmitError("stdin", ex.Message);
                    }
                    finally
                    {
                        ShutdownEvent.Set();
                    }
                });
                stdinThread.IsBackground = true;
                stdinThread.Start();

                Dictionary<string, object> readyData = new Dictionary<string, object>();
                readyData["version"] = "2.0.0";
                EmitEnvelope("ready", readyData);

                ShutdownEvent.Wait();
                return 0;
            }
            finally
            {
                Console.CancelKeyPress -= cancelHandler;
                AppDomain.CurrentDomain.ProcessExit -= processExitHandler;
                AppDomain.CurrentDomain.UnhandledException -= unhandledHandler;
                try
                {
                    if (_consoleCtrlDelegate != null)
                    {
                        SetConsoleCtrlHandler(_consoleCtrlDelegate, false);
                    }
                }
                catch
                {
                }

                if (taskbarManager != null)
                {
                    taskbarManager.Dispose();
                }
                if (systemControls != null)
                {
                    systemControls.Dispose();
                }
                if (dockTracker != null)
                {
                    dockTracker.Dispose();
                }
                if (pinner != null)
                {
                    pinner.Dispose();
                }
                if (audio != null)
                {
                    audio.Dispose();
                }
                if (smtc != null)
                {
                    smtc.Dispose();
                }
                if (telemetry != null)
                {
                    telemetry.Dispose();
                }
            }
        }
    }
}

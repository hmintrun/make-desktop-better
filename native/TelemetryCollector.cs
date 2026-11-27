using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace LiquidBridge
{
    internal sealed class TelemetryCollector : IDisposable
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        private struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SYSTEM_POWER_STATUS
        {
            public byte ACLineStatus;
            public byte BatteryFlag;
            public byte BatteryLifePercent;
            public byte SystemStatusFlag;
            public uint BatteryLifeTime;
            public uint BatteryFullLifeTime;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESSOR_POWER_INFORMATION
        {
            public uint Number;
            public uint MaxMhz;
            public uint CurrentMhz;
            public uint MhzLimit;
            public uint MaxIdleState;
            public uint CurrentIdleState;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SYSTEM_LOGICAL_PROCESSOR_INFORMATION
        {
            public UIntPtr ProcessorMask;
            public uint Relationship;
            public ulong Reserved1;
            public ulong Reserved2;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS lpSystemPowerStatus);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetLogicalProcessorInformation(IntPtr Buffer, ref uint ReturnLength);

        [DllImport("powrprof.dll")]
        private static extern uint CallNtPowerInformation(
            int InformationLevel,
            IntPtr InputBuffer,
            uint InputBufferLength,
            IntPtr OutputBuffer,
            uint OutputBufferLength);

        private sealed class ProcCpuSample
        {
            public TimeSpan CpuTime;
            public DateTime TimestampUtc;
        }

        private readonly string _cpuName;
        private readonly int _cpuCores;
        private readonly int _cpuThreads;
        private readonly int _regMhz;
        private readonly int _nominalMhz;
        private readonly string _gpuName;

        private PerformanceCounter _cpuTimeCounter;
        private PerformanceCounter _cpuPerfCounter;
        private PerformanceCounter _cpuActualFreqCounter;

        private PerformanceCounterCategory _gpuEngineCat;
        private PerformanceCounterCategory _gpuMemCat;
        private PerformanceCounterCategory _netCat;

        private Dictionary<string, CounterSample> _prevGpuSamples = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);
        private Dictionary<string, CounterSample> _prevNetRxSamples = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);
        private Dictionary<string, CounterSample> _prevNetTxSamples = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);

        private readonly Dictionary<int, ProcCpuSample> _procSamples = new Dictionary<int, ProcCpuSample>();
        private readonly object _procLock = new object();

        private bool _disposed;

        public TelemetryCollector()
        {
            _cpuName = ReadCpuName();
            _cpuThreads = Environment.ProcessorCount;
            _cpuCores = ReadPhysicalCoreCount(_cpuThreads);
            _regMhz = ReadRegistryMhz();
            _nominalMhz = ReadNominalMaxMhz(_regMhz);
            _gpuName = ReadPrimaryGpuName();
        }

        public void Prime()
        {
            InitCpuCounters();
            InitDynamicCategories();
            PrimeDynamicSamples();
            PrimeProcessSamples();
        }

        private void InitDynamicCategories()
        {
            try { _gpuEngineCat = new PerformanceCounterCategory("GPU Engine"); } catch { _gpuEngineCat = null; }
            try { _gpuMemCat = new PerformanceCounterCategory("GPU Adapter Memory"); } catch { _gpuMemCat = null; }
            try { _netCat = new PerformanceCounterCategory("Network Interface"); } catch { _netCat = null; }
        }

        private void PrimeDynamicSamples()
        {
            double dummy3d, dummyDec;
            SampleGpuEngine(out dummy3d, out dummyDec);
            string dummyNet;
            double dummyRx, dummyTx;
            SampleNetwork(out dummyNet, out dummyRx, out dummyTx);
        }

        private void InitCpuCounters()
        {
            try
            {
                _cpuTimeCounter = new PerformanceCounter("Processor Information", "% Processor Time", "_Total", true);
                _cpuTimeCounter.NextValue();
            }
            catch
            {
                SafeDisposeCounter(ref _cpuTimeCounter);
                try
                {
                    _cpuTimeCounter = new PerformanceCounter("Processor", "% Processor Time", "_Total", true);
                    _cpuTimeCounter.NextValue();
                }
                catch
                {
                    SafeDisposeCounter(ref _cpuTimeCounter);
                }
            }

            try
            {
                _cpuActualFreqCounter = new PerformanceCounter("Processor Information", "Actual Frequency", "_Total", true);
                _cpuActualFreqCounter.NextValue();
            }
            catch
            {
                SafeDisposeCounter(ref _cpuActualFreqCounter);
            }

            try
            {
                _cpuPerfCounter = new PerformanceCounter("Processor Information", "% Processor Performance", "_Total", true);
                _cpuPerfCounter.NextValue();
            }
            catch
            {
                SafeDisposeCounter(ref _cpuPerfCounter);
            }
        }

        private void SampleGpuEngine(out double gpu3dPct, out double gpuDecodePct)
        {
            gpu3dPct = 0.0;
            gpuDecodePct = 0.0;
            if (_gpuEngineCat == null)
            {
                return;
            }

            try
            {
                InstanceDataCollectionCollection data = _gpuEngineCat.ReadCategory();
                InstanceDataCollection utilCol = data["Utilization Percentage"];
                if (utilCol == null)
                {
                    return;
                }

                Dictionary<string, CounterSample> next = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);
                foreach (InstanceData inst in utilCol.Values)
                {
                    string name = inst.InstanceName;
                    bool is3d = name.IndexOf("engtype_3D", StringComparison.OrdinalIgnoreCase) >= 0;
                    bool isDec = !is3d && name.IndexOf("engtype_VideoDecode", StringComparison.OrdinalIgnoreCase) >= 0;
                    if (!is3d && !isDec)
                    {
                        continue;
                    }

                    CounterSample curr = inst.Sample;
                    next[name] = curr;

                    CounterSample prev;
                    if (_prevGpuSamples.TryGetValue(name, out prev))
                    {
                        try
                        {
                            float val = CounterSample.Calculate(prev, curr);
                            if (!float.IsNaN(val) && !float.IsInfinity(val) && val > 0f)
                            {
                                if (is3d) gpu3dPct += val;
                                else gpuDecodePct += val;
                            }
                        }
                        catch
                        {
                        }
                    }
                }
                _prevGpuSamples = next;
            }
            catch
            {
            }
        }

        private double SampleGpuMemoryGb()
        {
            if (_gpuMemCat == null)
            {
                return 0.0;
            }

            try
            {
                InstanceDataCollectionCollection data = _gpuMemCat.ReadCategory();
                double totalBytes = 0.0;
                InstanceDataCollection sharedCol = data["Shared Usage"];
                if (sharedCol != null)
                {
                    foreach (InstanceData inst in sharedCol.Values)
                    {
                        long raw = inst.Sample.RawValue;
                        if (raw > 0) totalBytes += raw;
                    }
                }
                InstanceDataCollection dedCol = data["Dedicated Usage"];
                if (dedCol != null)
                {
                    foreach (InstanceData inst in dedCol.Values)
                    {
                        long raw = inst.Sample.RawValue;
                        if (raw > 0) totalBytes += raw;
                    }
                }
                return totalBytes / (1024.0 * 1024.0 * 1024.0);
            }
            catch
            {
                return 0.0;
            }
        }

        private static bool IsExcludedNic(string name)
        {
            if (string.IsNullOrEmpty(name))
            {
                return true;
            }
            return name.IndexOf("loopback", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   name.IndexOf("isatap", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   name.IndexOf("teredo", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        public Dictionary<string, object> Collect()
        {
            double cpuPercent = 0.0;
            if (_cpuTimeCounter != null)
            {
                try
                {
                    cpuPercent = Clamp(_cpuTimeCounter.NextValue(), 0.0, 100.0);
                }
                catch
                {
                }
            }

            double cpuClockGhz = ReadCpuClockGhz();

            // RAM
            double ramTotalGb = 0.0;
            double ramUsedGb = 0.0;
            double ramPercent = 0.0;
            MEMORYSTATUSEX mem = new MEMORYSTATUSEX();
            mem.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
            if (GlobalMemoryStatusEx(ref mem) && mem.ullTotalPhys > 0)
            {
                double bytesPerGb = 1024.0 * 1024.0 * 1024.0;
                double total = mem.ullTotalPhys / bytesPerGb;
                double avail = mem.ullAvailPhys / bytesPerGb;
                double used = Math.Max(0.0, total - avail);
                ramTotalGb = total;
                ramUsedGb = used;
                ramPercent = Clamp((used / total) * 100.0, 0.0, 100.0);
            }

            // GPU
            double gpuRaw, gpuDecodeRaw;
            SampleGpuEngine(out gpuRaw, out gpuDecodeRaw);
            double gpuPercent = Clamp(gpuRaw, 0.0, 100.0);
            double gpuDecodePercent = Clamp(gpuDecodeRaw, 0.0, 100.0);
            double gpuMemUsedGb = SampleGpuMemoryGb();

            // Network
            string netName = "";
            double netRxBps = 0.0;
            double netTxBps = 0.0;
            SampleNetwork(out netName, out netRxBps, out netTxBps);

            // Battery
            int batteryPercent = 100;
            bool batteryCharging = false;
            bool batteryAcOnline = true;
            int batteryLifeSec = -1;
            SYSTEM_POWER_STATUS pwr;
            if (GetSystemPowerStatus(out pwr))
            {
                batteryAcOnline = pwr.ACLineStatus == 1;
                if (pwr.BatteryFlag == 128 || pwr.BatteryFlag == 255)
                {
                    batteryPercent = 100;
                    batteryCharging = false;
                    batteryLifeSec = -1;
                }
                else
                {
                    batteryPercent = pwr.BatteryLifePercent <= 100 ? (int)pwr.BatteryLifePercent : 100;
                    batteryCharging = (pwr.BatteryFlag & 8) != 0;
                    batteryLifeSec = (pwr.BatteryLifeTime == 0xFFFFFFFFu) ? -1 : (int)pwr.BatteryLifeTime;
                }
            }

            Dictionary<string, object> data = new Dictionary<string, object>();
            data["cpuName"] = _cpuName;
            data["cpuCores"] = _cpuCores;
            data["cpuThreads"] = _cpuThreads;
            data["cpuPercent"] = Program.SafeDouble(cpuPercent, 1);
            data["cpuClockGhz"] = Program.SafeDouble(cpuClockGhz, 2);
            data["ramUsedGb"] = Program.SafeDouble(ramUsedGb, 1);
            data["ramTotalGb"] = Program.SafeDouble(ramTotalGb, 1);
            data["ramPercent"] = Program.SafeDouble(ramPercent, 1);
            data["gpuName"] = _gpuName;
            data["gpuPercent"] = Program.SafeDouble(gpuPercent, 1);
            data["gpuDecodePercent"] = Program.SafeDouble(gpuDecodePercent, 1);
            data["gpuMemUsedGb"] = Program.SafeDouble(gpuMemUsedGb, 2);
            data["netName"] = netName;
            data["netRxBps"] = Math.Round(netRxBps);
            data["netTxBps"] = Math.Round(netTxBps);
            data["batteryPercent"] = batteryPercent;
            data["batteryCharging"] = batteryCharging;
            data["batteryAcOnline"] = batteryAcOnline;
            data["batteryLifeSec"] = batteryLifeSec;
            data["timestamp"] = Program.NowUnixMs();
            return data;
        }

        private double ReadCpuClockGhz()
        {
            if (_cpuActualFreqCounter != null)
            {
                try
                {
                    double actualMhz = _cpuActualFreqCounter.NextValue();
                    if (actualMhz > 100.0 && actualMhz < 10000.0)
                    {
                        return actualMhz / 1000.0;
                    }
                }
                catch
                {
                }
            }

            if (_cpuPerfCounter != null && _nominalMhz > 0)
            {
                try
                {
                    double perfPct = _cpuPerfCounter.NextValue();
                    if (perfPct > 0.0)
                    {
                        double baseMhz = perfPct > 150.0 ? _nominalMhz : _regMhz;
                        double estMhz = baseMhz * (perfPct / 100.0);
                        if (estMhz > 100.0 && estMhz < 10000.0)
                        {
                            return estMhz / 1000.0;
                        }
                    }
                }
                catch
                {
                }
            }

            return _regMhz > 0 ? (_regMhz / 1000.0) : 0.0;
        }

        private void SampleNetwork(out string netName, out double totalRx, out double totalTx)
        {
            totalRx = 0.0;
            totalTx = 0.0;
            string busiestName = "";
            double busiestBytes = -1.0;

            if (_netCat != null)
            {
                try
                {
                    InstanceDataCollectionCollection data = _netCat.ReadCategory();
                    InstanceDataCollection rxCol = data["Bytes Received/sec"];
                    InstanceDataCollection txCol = data["Bytes Sent/sec"];

                    Dictionary<string, CounterSample> nextRx = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);
                    Dictionary<string, CounterSample> nextTx = new Dictionary<string, CounterSample>(StringComparer.OrdinalIgnoreCase);

                    if (rxCol != null)
                    {
                        foreach (InstanceData inst in rxCol.Values)
                        {
                            string nic = inst.InstanceName;
                            if (IsExcludedNic(nic)) continue;

                            CounterSample currRx = inst.Sample;
                            nextRx[nic] = currRx;

                            double rx = 0.0;
                            CounterSample prevRx;
                            if (_prevNetRxSamples.TryGetValue(nic, out prevRx))
                            {
                                try
                                {
                                    float r = CounterSample.Calculate(prevRx, currRx);
                                    if (!float.IsNaN(r) && !float.IsInfinity(r) && r > 0f) rx = r;
                                }
                                catch { }
                            }

                            double tx = 0.0;
                            if (txCol != null && txCol.Contains(nic))
                            {
                                CounterSample currTx = txCol[nic].Sample;
                                nextTx[nic] = currTx;
                                CounterSample prevTx;
                                if (_prevNetTxSamples.TryGetValue(nic, out prevTx))
                                {
                                    try
                                    {
                                        float t = CounterSample.Calculate(prevTx, currTx);
                                        if (!float.IsNaN(t) && !float.IsInfinity(t) && t > 0f) tx = t;
                                    }
                                    catch { }
                                }
                            }

                            totalRx += rx;
                            totalTx += tx;
                            if (rx + tx > busiestBytes && (rx + tx) > 0.0)
                            {
                                busiestBytes = rx + tx;
                                busiestName = nic;
                            }
                        }
                    }

                    _prevNetRxSamples = nextRx;
                    _prevNetTxSamples = nextTx;
                }
                catch
                {
                }
            }

            if (!string.IsNullOrEmpty(busiestName))
            {
                netName = busiestName.Replace('[', '(').Replace(']', ')');
                return;
            }

            netName = DetectActiveNicName();
        }

        private static string DetectActiveNicName()
        {
            try
            {
                NetworkInterface[] nics = NetworkInterface.GetAllNetworkInterfaces();
                for (int i = 0; i < nics.Length; i++)
                {
                    NetworkInterface nic = nics[i];
                    if (nic.OperationalStatus == OperationalStatus.Up &&
                        nic.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
                        nic.NetworkInterfaceType != NetworkInterfaceType.Tunnel)
                    {
                        return nic.Description ?? nic.Name ?? "Network";
                    }
                }
                for (int i = 0; i < nics.Length; i++)
                {
                    NetworkInterface nic = nics[i];
                    if (nic.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                    {
                        return nic.Description ?? nic.Name ?? "Network";
                    }
                }
            }
            catch
            {
            }
            return "Network";
        }

        private void PrimeProcessSamples()
        {
            lock (_procLock)
            {
                _procSamples.Clear();
                DateTime now = DateTime.UtcNow;
                Process[] procs = Process.GetProcesses();
                for (int i = 0; i < procs.Length; i++)
                {
                    using (Process p = procs[i])
                    {
                        try
                        {
                            if (p.Id <= 0)
                            {
                                continue;
                            }
                            ProcCpuSample s = new ProcCpuSample();
                            s.CpuTime = p.TotalProcessorTime;
                            s.TimestampUtc = now;
                            _procSamples[p.Id] = s;
                        }
                        catch
                        {
                        }
                    }
                }
            }
        }

        public List<Dictionary<string, object>> GetTopProcesses(int count)
        {
            lock (_procLock)
            {
                if (_procSamples.Count == 0)
                {
                    PrimeProcessSamples();
                    System.Threading.Thread.Sleep(180);
                }

                DateTime now = DateTime.UtcNow;
                Dictionary<int, ProcCpuSample> nextSamples = new Dictionary<int, ProcCpuSample>();
                List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
                Process[] procs = Process.GetProcesses();

                for (int i = 0; i < procs.Length; i++)
                {
                    using (Process p = procs[i])
                    {
                        try
                        {
                            int pid = p.Id;
                            if (pid <= 0)
                            {
                                continue;
                            }
                            string name = p.ProcessName ?? "";
                            long workingSet = p.WorkingSet64;
                            TimeSpan totalCpu = p.TotalProcessorTime;

                            ProcCpuSample current = new ProcCpuSample();
                            current.CpuTime = totalCpu;
                            current.TimestampUtc = now;
                            nextSamples[pid] = current;

                            double cpuPct = 0.0;
                            ProcCpuSample prev;
                            if (_procSamples.TryGetValue(pid, out prev))
                            {
                                double elapsedMs = (now - prev.TimestampUtc).TotalMilliseconds;
                                if (elapsedMs > 20.0)
                                {
                                    double deltaCpuMs = (totalCpu - prev.CpuTime).TotalMilliseconds;
                                    if (deltaCpuMs > 0.0)
                                    {
                                        cpuPct = Clamp((deltaCpuMs / (elapsedMs * _cpuThreads)) * 100.0, 0.0, 100.0);
                                    }
                                }
                            }

                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["pid"] = pid;
                            item["name"] = name;
                            item["cpuPercent"] = Program.SafeDouble(cpuPct, 1);
                            item["ramMb"] = Program.SafeDouble(workingSet / (1024.0 * 1024.0), 1);
                            list.Add(item);
                        }
                        catch
                        {
                        }
                    }
                }

                _procSamples.Clear();
                foreach (KeyValuePair<int, ProcCpuSample> kv in nextSamples)
                {
                    _procSamples[kv.Key] = kv.Value;
                }

                list.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
                {
                    double ca = Convert.ToDouble(a["cpuPercent"]);
                    double cb = Convert.ToDouble(b["cpuPercent"]);
                    int cmp = cb.CompareTo(ca);
                    if (cmp != 0)
                    {
                        return cmp;
                    }
                    double ra = Convert.ToDouble(a["ramMb"]);
                    double rb = Convert.ToDouble(b["ramMb"]);
                    return rb.CompareTo(ra);
                });

                if (list.Count > count)
                {
                    return list.GetRange(0, count);
                }
                return list;
            }
        }

        private static string ReadCpuName()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("ProcessorNameString");
                        if (val != null)
                        {
                            return val.ToString().Trim();
                        }
                    }
                }
            }
            catch
            {
            }
            return "Unknown CPU";
        }

        private static int ReadRegistryMhz()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("~MHz");
                        if (val != null)
                        {
                            return Convert.ToInt32(val);
                        }
                    }
                }
            }
            catch
            {
            }
            return 2000;
        }

        private static int ReadNominalMaxMhz(int fallbackMhz)
        {
            try
            {
                int count = Environment.ProcessorCount;
                int structSize = Marshal.SizeOf(typeof(PROCESSOR_POWER_INFORMATION));
                int bufSize = count * structSize;
                IntPtr buf = Marshal.AllocHGlobal(bufSize);
                try
                {
                    uint status = CallNtPowerInformation(11, IntPtr.Zero, 0, buf, (uint)bufSize);
                    if (status == 0)
                    {
                        PROCESSOR_POWER_INFORMATION info = (PROCESSOR_POWER_INFORMATION)Marshal.PtrToStructure(
                            buf,
                            typeof(PROCESSOR_POWER_INFORMATION));
                        if (info.MaxMhz > 0)
                        {
                            return (int)info.MaxMhz;
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(buf);
                }
            }
            catch
            {
            }
            return fallbackMhz;
        }

        private static int ReadPhysicalCoreCount(int fallback)
        {
            try
            {
                uint len = 0;
                GetLogicalProcessorInformation(IntPtr.Zero, ref len);
                if (len == 0)
                {
                    return fallback;
                }
                IntPtr buf = Marshal.AllocHGlobal((int)len);
                try
                {
                    if (!GetLogicalProcessorInformation(buf, ref len))
                    {
                        return fallback;
                    }
                    int structSize = Marshal.SizeOf(typeof(SYSTEM_LOGICAL_PROCESSOR_INFORMATION));
                    int count = (int)len / structSize;
                    int cores = 0;
                    for (int i = 0; i < count; i++)
                    {
                        IntPtr ptr = new IntPtr(buf.ToInt64() + (long)i * structSize);
                        SYSTEM_LOGICAL_PROCESSOR_INFORMATION info = (SYSTEM_LOGICAL_PROCESSOR_INFORMATION)Marshal.PtrToStructure(
                            ptr,
                            typeof(SYSTEM_LOGICAL_PROCESSOR_INFORMATION));
                        if (info.Relationship == 0) // RelationProcessorCore
                        {
                            cores++;
                        }
                    }
                    return cores > 0 ? cores : fallback;
                }
                finally
                {
                    Marshal.FreeHGlobal(buf);
                }
            }
            catch
            {
                return fallback;
            }
        }

        private static string ReadPrimaryGpuName()
        {
            string fallbackName = null;
            try
            {
                using (RegistryKey classKey = Registry.LocalMachine.OpenSubKey(
                    @"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"))
                {
                    if (classKey != null)
                    {
                        string[] subKeys = classKey.GetSubKeyNames();
                        for (int i = 0; i < subKeys.Length; i++)
                        {
                            string sub = subKeys[i];
                            if (sub.Length != 4)
                            {
                                continue;
                            }
                            using (RegistryKey devKey = classKey.OpenSubKey(sub))
                            {
                                if (devKey == null)
                                {
                                    continue;
                                }
                                object descObj = devKey.GetValue("DriverDesc");
                                if (descObj == null)
                                {
                                    continue;
                                }
                                string desc = descObj.ToString().Trim();
                                if (string.IsNullOrEmpty(desc))
                                {
                                    continue;
                                }
                                string matchId = Convert.ToString(devKey.GetValue("MatchingDeviceId") ?? "");
                                bool isVirtual =
                                    desc.IndexOf("Virtual", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                    desc.IndexOf("Basic Display", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                    desc.IndexOf("MuMu", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                    desc.IndexOf("Remote", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                    matchId.StartsWith("Root\\", StringComparison.OrdinalIgnoreCase);

                                if (!isVirtual && matchId.StartsWith("PCI\\", StringComparison.OrdinalIgnoreCase))
                                {
                                    return desc;
                                }
                                if (!isVirtual && fallbackName == null)
                                {
                                    fallbackName = desc;
                                }
                                else if (fallbackName == null)
                                {
                                    fallbackName = desc;
                                }
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            return fallbackName ?? "Integrated Graphics";
        }

        private static double Clamp(double v, double min, double max)
        {
            if (double.IsNaN(v) || double.IsInfinity(v))
            {
                return min;
            }
            if (v < min) return min;
            if (v > max) return max;
            return v;
        }

        private static void SafeDisposeCounter(ref PerformanceCounter pc)
        {
            if (pc != null)
            {
                try { pc.Dispose(); } catch { }
                pc = null;
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            SafeDisposeCounter(ref _cpuTimeCounter);
            SafeDisposeCounter(ref _cpuPerfCounter);
            SafeDisposeCounter(ref _cpuActualFreqCounter);
            _prevGpuSamples.Clear();
            _prevNetRxSamples.Clear();
            _prevNetTxSamples.Clear();
        }
    }
}

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Orb.Native
{
    public static class Program
    {
        private static readonly object StdoutLock = new object();
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private static readonly Dictionary<string, NicCounterSample> LastNicSamples = new Dictionary<string, NicCounterSample>();
        private static readonly object NicLock = new object();
        private static readonly DateTime StartUtc = DateTime.UtcNow;

        private class NicCounterSample
        {
            public long BytesSent;
            public long BytesReceived;
            public long TimestampTicks;
        }

        // Win32 IP_OPTION_INFORMATION (64-bit native layout, 16 bytes)
        [StructLayout(LayoutKind.Sequential)]
        private struct IP_OPTION_INFORMATION
        {
            public byte Ttl;
            public byte Tos;
            public byte Flags;
            public byte OptionsSize;
            public IntPtr OptionsData;
        }

        // Win32 ICMP_ECHO_REPLY (64-bit native layout, 40 bytes)
        [StructLayout(LayoutKind.Sequential)]
        private struct ICMP_ECHO_REPLY
        {
            public uint Address;
            public uint Status;
            public uint RoundTripTime;
            public ushort DataSize;
            public ushort Reserved;
            public IntPtr Data;
            public IP_OPTION_INFORMATION Options;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MIB_IPNETROW
        {
            public uint dwIndex;
            public uint dwPhysAddrLen;
            [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)]
            public byte[] bPhysAddr;
            public uint dwAddr;
            public uint dwType;
        }

        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern IntPtr IcmpCreateFile();

        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern bool IcmpCloseHandle(IntPtr icmpHandle);

        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern uint IcmpSendEcho2Ex(
            IntPtr icmpHandle,
            IntPtr eventHandle,
            IntPtr apcRoutine,
            IntPtr apcContext,
            uint sourceAddress,
            uint destinationAddress,
            byte[] requestData,
            ushort requestSize,
            ref IP_OPTION_INFORMATION requestOptions,
            IntPtr replyBuffer,
            uint replySize,
            uint timeout);

        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern uint IcmpSendEcho(
            IntPtr icmpHandle,
            uint destinationAddress,
            byte[] requestData,
            ushort requestSize,
            ref IP_OPTION_INFORMATION requestOptions,
            IntPtr replyBuffer,
            uint replySize,
            uint timeout);

        [DllImport("iphlpapi.dll", ExactSpelling = true)]
        private static extern int SendARP(uint destIp, uint srcIp, byte[] pMacAddr, ref uint phyAddrLen);

        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern int GetIpNetTable(IntPtr pIpNetTable, ref int pdwSize, bool bOrder);

        // Neighbour cache for IPv4 and IPv6 (Vista+). Rows are MIB_IPNET_ROW2, read by offset below.
        [DllImport("iphlpapi.dll")]
        private static extern int GetIpNetTable2(ushort family, out IntPtr table);

        [DllImport("iphlpapi.dll")]
        private static extern void FreeMibTable(IntPtr memory);

        [DllImport("kernel32.dll")]
        private static extern uint SetErrorMode(uint mode);

        [DllImport("kernel32.dll")]
        private static extern uint GetErrorMode();

        // The error mode the engine was started with, which it inherits from the process that started it.
        private static uint StartErrorMode;

        private const uint SEM_FAILCRITICALERRORS = 0x0001;
        private const uint SEM_NOGPFAULTERRORBOX = 0x0002;

        private const ushort AF_UNSPEC = 0;
        private const ushort AF_INET = 2;
        private const ushort AF_INET6 = 23;
        // MIB_IPNET_ROW2 on x64: SOCKADDR_INET(28) IfIndex(4) Luid(8) Phys[32] PhysLen(4) State(4) Flags(1+3) Reach(4) = 88.
        private const int IPNET_ROW2_SIZE = 88;
        private const int IPNET_TABLE2_ROWS_OFFSET = 8;

        private const byte IP_FLAG_DF = 0x02;

        public static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            // The engine has no window and nobody watching it. If Windows has to end it (it did once, with "A new
            // guard page for the stack cannot be created", on a PC short of memory), an error box would hold the
            // dead process open until someone clicked OK, and Orb only starts a new engine once the old one is gone.
            try
            {
                StartErrorMode = GetErrorMode();
                SetErrorMode(StartErrorMode | SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
            }
            catch { }

            // Threads ready for request handlers and small batches, without the pool's slow ramp-up
            ThreadPool.SetMinThreads(128, 128);

            // One-shot CLI mode for quick diagnostics / smoke tests
            if (args != null && args.Length > 0 && args[0] == "--once")
            {
                string input = args.Length > 1 ? args[1] : "{\"id\":\"1\",\"cmd\":\"health\"}";
                var resp = HandleRequestLine(input);
                WriteJson(resp);
                return 0;
            }

            // Persistent JSON-RPC over stdin/stdout with graceful drain on EOF
            var inFlight = new CountdownEvent(1);
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                string captured = line;
                inFlight.AddCount();
                Task.Run(() =>
                {
                    try
                    {
                        var response = HandleRequestLine(captured);
                        WriteJson(response);
                    }
                    finally
                    {
                        inFlight.Signal();
                    }
                });
            }

            inFlight.Signal();
            inFlight.Wait(15000);
            inFlight.Dispose();
            return 0;
        }

        private static void WriteJson(Dictionary<string, object> payload)
        {
            string serialized = Json.Serialize(payload);
            lock (StdoutLock)
            {
                Console.Out.WriteLine(serialized);
                Console.Out.Flush();
            }
        }

        private static Dictionary<string, object> HandleRequestLine(string line)
        {
            string id = "";
            try
            {
                if (line != null) line = line.Trim('\uFEFF', ' ', '\t', '\r', '\n');
                var req = Json.Deserialize<Dictionary<string, object>>(line);
                if (req == null)
                {
                    return MakeError(id, "Empty request");
                }
                id = GetString(req, "id", "");
                string cmd = GetString(req, "cmd", "");
                Dictionary<string, object> p = null;
                if (req.ContainsKey("params") && req["params"] is Dictionary<string, object>)
                {
                    p = (Dictionary<string, object>)req["params"];
                }
                else
                {
                    p = new Dictionary<string, object>();
                }

                object result;
                switch (cmd)
                {
                    case "health":
                        result = CmdHealth();
                        break;
                    case "interfaces":
                        result = CmdInterfaces();
                        break;
                    case "arpTable":
                        result = CmdArpTable();
                        break;
                    case "ping":
                        result = CmdPing(p);
                        break;
                    case "pingBatch":
                        result = CmdPingBatch(p);
                        break;
                    case "arpSweep":
                        result = CmdArpSweep(p);
                        break;
                    case "traceStep":
                        result = CmdTraceStep(p);
                        break;
                    case "pathMtu":
                        result = CmdPathMtu(p);
                        break;
                    case "neighbors":
                        result = CmdNeighbors(p);
                        break;
                    default:
                        return MakeError(id, "Unknown command: " + cmd);
                }

                return new Dictionary<string, object>
                {
                    { "id", id },
                    { "ok", true },
                    { "result", result }
                };
            }
            catch (Exception ex)
            {
                return MakeError(id, ex.Message);
            }
        }

        private static Dictionary<string, object> MakeError(string id, string error)
        {
            return new Dictionary<string, object>
            {
                { "id", id },
                { "ok", false },
                { "error", error }
            };
        }

        private static Dictionary<string, object> CmdHealth()
        {
            // Memory this process has asked Windows to back (its commit charge), and its threads: a thread's stack
            // counts towards the first, so these two show what a wide sweep costs while it runs.
            long committed;
            int threads;
            using (var self = Process.GetCurrentProcess())
            {
                committed = self.PrivateMemorySize64;
                threads = self.Threads.Count;
            }
            return new Dictionary<string, object>
            {
                { "version", "0.1.0" },
                { "committedBytes", committed },
                { "threads", threads },
                { "errorMode", (long)GetErrorMode() },
                { "startErrorMode", (long)StartErrorMode },
                { "pid", Process.GetCurrentProcess().Id },
                { "hostname", Environment.MachineName },
                { "os", Environment.OSVersion.VersionString },
                { "is64Bit", Environment.Is64BitProcess },
                { "uptimeMs", (long)(DateTime.UtcNow - StartUtc).TotalMilliseconds }
            };
        }

        private static List<Dictionary<string, object>> CmdInterfaces()
        {
            var list = new List<Dictionary<string, object>>();
            long nowTicks = Stopwatch.GetTimestamp();
            double freq = (double)Stopwatch.Frequency;

            var nics = NetworkInterface.GetAllNetworkInterfaces();
            foreach (var nic in nics)
            {
                try
                {
                    if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;

                    var props = nic.GetIPProperties();
                    var ipv4List = new List<Dictionary<string, object>>();
                    var ipv6List = new List<string>();
                    int mtu = 1500;
                    int ifIndex = -1;

                    try
                    {
                        var v4Props = props.GetIPv4Properties();
                        if (v4Props != null)
                        {
                            mtu = v4Props.Mtu;
                            ifIndex = v4Props.Index;
                        }
                    }
                    catch { }

                    foreach (var ua in props.UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily == AddressFamily.InterNetwork)
                        {
                            string addrStr = ua.Address.ToString();
                            string maskStr = ua.IPv4Mask != null ? ua.IPv4Mask.ToString() : "255.255.255.0";
                            int prefix = MaskToPrefixLength(ua.IPv4Mask);
                            string netAddr = ComputeNetworkAddress(ua.Address, ua.IPv4Mask);
                            string bcastAddr = ComputeBroadcastAddress(ua.Address, ua.IPv4Mask);
                            ipv4List.Add(new Dictionary<string, object>
                            {
                                { "address", addrStr },
                                { "mask", maskStr },
                                { "prefixLength", prefix },
                                { "cidr", netAddr + "/" + prefix },
                                { "networkAddress", netAddr },
                                { "broadcastAddress", bcastAddr }
                            });
                        }
                        else if (ua.Address.AddressFamily == AddressFamily.InterNetworkV6)
                        {
                            ipv6List.Add(ua.Address.ToString());
                        }
                    }

                    var gateways = new List<string>();
                    foreach (var gw in props.GatewayAddresses)
                    {
                        if (gw.Address != null && gw.Address.AddressFamily == AddressFamily.InterNetwork)
                        {
                            string g = gw.Address.ToString();
                            if (g != "0.0.0.0") gateways.Add(g);
                        }
                    }

                    var dnsList = new List<string>();
                    foreach (var dns in props.DnsAddresses)
                    {
                        if (dns.AddressFamily == AddressFamily.InterNetwork)
                        {
                            dnsList.Add(dns.ToString());
                        }
                    }

                    long bytesSent = 0;
                    long bytesRecv = 0;
                    long pktsSent = 0;
                    long pktsRecv = 0;
                    long errIn = 0;
                    long errOut = 0;
                    double txBps = 0;
                    double rxBps = 0;

                    try
                    {
                        var stats = nic.GetIPStatistics();
                        bytesSent = stats.BytesSent;
                        bytesRecv = stats.BytesReceived;
                        pktsSent = stats.UnicastPacketsSent;
                        pktsRecv = stats.UnicastPacketsReceived;
                        errIn = stats.IncomingPacketsWithErrors;
                        errOut = stats.OutgoingPacketsWithErrors;

                        lock (NicLock)
                        {
                            NicCounterSample prev;
                            if (LastNicSamples.TryGetValue(nic.Id, out prev))
                            {
                                double elapsedSec = (nowTicks - prev.TimestampTicks) / freq;
                                if (elapsedSec > 0.05)
                                {
                                    long dSent = Math.Max(0, bytesSent - prev.BytesSent);
                                    long dRecv = Math.Max(0, bytesRecv - prev.BytesReceived);
                                    txBps = Math.Round((dSent * 8.0) / elapsedSec, 1);
                                    rxBps = Math.Round((dRecv * 8.0) / elapsedSec, 1);
                                }
                            }
                            LastNicSamples[nic.Id] = new NicCounterSample
                            {
                                BytesSent = bytesSent,
                                BytesReceived = bytesRecv,
                                TimestampTicks = nowTicks
                            };
                        }
                    }
                    catch { }

                    string mac = FormatMac(nic.GetPhysicalAddress().GetAddressBytes());

                    list.Add(new Dictionary<string, object>
                    {
                        { "id", nic.Id },
                        { "index", ifIndex },
                        { "name", nic.Name },
                        { "description", nic.Description },
                        { "type", nic.NetworkInterfaceType.ToString() },
                        { "status", nic.OperationalStatus.ToString() },
                        { "mac", mac },
                        { "speedBps", nic.Speed },
                        { "mtu", mtu },
                        { "ipv4", ipv4List },
                        { "ipv6", ipv6List },
                        { "gateways", gateways },
                        { "dnsServers", dnsList },
                        { "bytesSent", bytesSent },
                        { "bytesReceived", bytesRecv },
                        { "txBps", txBps },
                        { "rxBps", rxBps },
                        { "packetsSent", pktsSent },
                        { "packetsReceived", pktsRecv },
                        { "errorsIn", errIn },
                        { "errorsOut", errOut }
                    });
                }
                catch { }
            }

            return list;
        }

        private static List<Dictionary<string, object>> CmdArpTable()
        {
            var entries = new List<Dictionary<string, object>>();
            int size = 0;
            GetIpNetTable(IntPtr.Zero, ref size, false);
            if (size <= 0) return entries;

            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                int res = GetIpNetTable(buffer, ref size, true);
                if (res != 0) return entries;

                int count = Marshal.ReadInt32(buffer);
                IntPtr rowPtr = new IntPtr(buffer.ToInt64() + 4);
                int rowSize = Marshal.SizeOf(typeof(MIB_IPNETROW));

                for (int i = 0; i < count; i++)
                {
                    var row = (MIB_IPNETROW)Marshal.PtrToStructure(rowPtr, typeof(MIB_IPNETROW));
                    rowPtr = new IntPtr(rowPtr.ToInt64() + rowSize);

                    // Skip invalid (2) entries and empty MACs
                    if (row.dwType == 2 || row.dwPhysAddrLen != 6) continue;

                    var ipBytes = BitConverter.GetBytes(row.dwAddr);
                    string ip = new IPAddress(ipBytes).ToString();

                    // Skip multicast/broadcast
                    if (ipBytes[0] >= 224 || ipBytes[3] == 255) continue;

                    byte[] macBytes = new byte[6];
                    Array.Copy(row.bPhysAddr, macBytes, 6);
                    string mac = FormatMac(macBytes);
                    if (mac == "00:00:00:00:00:00" || mac == "FF:FF:FF:FF:FF:FF") continue;

                    string typeName = row.dwType == 3 ? "dynamic" : (row.dwType == 4 ? "static" : "other");

                    entries.Add(new Dictionary<string, object>
                    {
                        { "ip", ip },
                        { "mac", mac },
                        { "interfaceIndex", (int)row.dwIndex },
                        { "type", typeName }
                    });
                }
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }

            return entries;
        }

        private static Dictionary<string, object> ExecuteSinglePing(
            string target,
            string sourceIp,
            int timeoutMs,
            int payloadSize,
            int ttl,
            bool dontFragment,
            int tos)
        {
            IPAddress destAddr = ResolvePingTarget(target);
            if (destAddr != null && destAddr.AddressFamily == AddressFamily.InterNetworkV6)
            {
                return ExecuteSinglePing6(target, destAddr, timeoutMs, payloadSize, ttl);
            }
            if (destAddr == null)
            {
                return new Dictionary<string, object>
                {
                    { "target", target },
                    { "resolvedIp", null },
                    { "alive", false },
                    { "status", "ResolveFailed" },
                    { "statusCode", -1 },
                    { "rttMs", null },
                    { "kernelRttMs", null },
                    { "responderIp", null },
                    { "responderTtl", null },
                    { "bytes", 0 },
                    { "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
                };
            }

            uint destUint = IpToUint(destAddr);
            uint srcUint = 0;
            if (!string.IsNullOrEmpty(sourceIp))
            {
                IPAddress srcAddr;
                if (IPAddress.TryParse(sourceIp, out srcAddr) && srcAddr.AddressFamily == AddressFamily.InterNetwork)
                {
                    srcUint = IpToUint(srcAddr);
                }
            }

            if (payloadSize < 0) payloadSize = 0;
            if (payloadSize > 65000) payloadSize = 65000;
            if (ttl < 1) ttl = 1;
            if (ttl > 255) ttl = 255;
            if (timeoutMs < 50) timeoutMs = 50;
            if (timeoutMs > 15000) timeoutMs = 15000;

            byte[] payload = new byte[payloadSize];
            for (int i = 0; i < payloadSize; i++)
            {
                payload[i] = (byte)('a' + (i % 23));
            }

            var options = new IP_OPTION_INFORMATION
            {
                Ttl = (byte)ttl,
                Tos = (byte)(tos & 0xFF),
                Flags = dontFragment ? IP_FLAG_DF : (byte)0,
                OptionsSize = 0,
                OptionsData = IntPtr.Zero
            };

            int structSize = Marshal.SizeOf(typeof(ICMP_ECHO_REPLY));
            int replySize = structSize + Math.Max(payloadSize, 32) + 64;

            IntPtr icmpHandle = IcmpCreateFile();
            if (icmpHandle == IntPtr.Zero || icmpHandle == new IntPtr(-1))
            {
                return new Dictionary<string, object>
                {
                    { "target", target },
                    { "resolvedIp", destAddr.ToString() },
                    { "alive", false },
                    { "status", "HandleError" },
                    { "statusCode", Marshal.GetLastWin32Error() },
                    { "rttMs", null },
                    { "kernelRttMs", null },
                    { "responderIp", null },
                    { "responderTtl", null },
                    { "bytes", 0 },
                    { "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
                };
            }

            IntPtr replyBuf = Marshal.AllocHGlobal(replySize);
            try
            {
                // Zero-init reply header
                for (int i = 0; i < structSize; i++) Marshal.WriteByte(replyBuf, i, 0);

                long startTicks = Stopwatch.GetTimestamp();
                uint replies;
                if (srcUint != 0)
                {
                    replies = IcmpSendEcho2Ex(
                        icmpHandle,
                        IntPtr.Zero,
                        IntPtr.Zero,
                        IntPtr.Zero,
                        srcUint,
                        destUint,
                        payload,
                        (ushort)payloadSize,
                        ref options,
                        replyBuf,
                        (uint)replySize,
                        (uint)timeoutMs);
                }
                else
                {
                    replies = IcmpSendEcho(
                        icmpHandle,
                        destUint,
                        payload,
                        (ushort)payloadSize,
                        ref options,
                        replyBuf,
                        (uint)replySize,
                        (uint)timeoutMs);
                }
                long elapsedTicks = Stopwatch.GetTimestamp() - startTicks;
                double preciseMs = Math.Round((elapsedTicks * 1000.0) / Stopwatch.Frequency, 2);

                int lastErr = Marshal.GetLastWin32Error();
                var reply = (ICMP_ECHO_REPLY)Marshal.PtrToStructure(replyBuf, typeof(ICMP_ECHO_REPLY));

                uint statusCode = replies > 0 ? reply.Status : (uint)lastErr;
                bool alive = replies > 0 && reply.Status == 0;
                string responderIp = null;
                if (replies > 0 && reply.Address != 0)
                {
                    responderIp = new IPAddress(BitConverter.GetBytes(reply.Address)).ToString();
                }

                // Use precise Stopwatch timing for sub-ms accuracy when alive or TTL-expired; guard anomalies
                double? rttValue = null;
                if (alive || reply.Status == 11013) // Success or TTL Expired in Transit
                {
                    // If kernel reports > 0 and precise is close, keep precise for sub-ms fidelity
                    rttValue = preciseMs;
                }

                return new Dictionary<string, object>
                {
                    { "target", target },
                    { "resolvedIp", destAddr.ToString() },
                    { "alive", alive },
                    { "status", MapIpStatus(statusCode) },
                    { "statusCode", (int)statusCode },
                    { "rttMs", rttValue },
                    { "kernelRttMs", replies > 0 ? (object)(int)reply.RoundTripTime : null },
                    { "responderIp", responderIp },
                    { "responderTtl", replies > 0 ? (object)(int)reply.Options.Ttl : null },
                    { "bytes", replies > 0 ? (int)reply.DataSize : 0 },
                    { "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
                };
            }
            finally
            {
                Marshal.FreeHGlobal(replyBuf);
                IcmpCloseHandle(icmpHandle);
            }
        }

        /// <summary>
        /// IPv6 echo through the managed Ping class (Icmp6SendEcho2 underneath). The source address
        /// cannot be pinned here; Windows picks it by route. Timing still uses the Stopwatch.
        /// </summary>
        private static Dictionary<string, object> ExecuteSinglePing6(string target, IPAddress destAddr, int timeoutMs, int payloadSize, int hopLimit)
        {
            if (payloadSize < 0) payloadSize = 0;
            if (payloadSize > 65000) payloadSize = 65000;
            if (hopLimit < 1) hopLimit = 1;
            if (hopLimit > 255) hopLimit = 255;
            if (timeoutMs < 50) timeoutMs = 50;
            if (timeoutMs > 15000) timeoutMs = 15000;

            byte[] payload = new byte[payloadSize];
            for (int i = 0; i < payloadSize; i++)
            {
                payload[i] = (byte)('a' + (i % 23));
            }

            int statusCode;
            string responderIp = null;
            double? rttValue = null;
            object kernelRtt = null;
            int bytes = 0;
            try
            {
                using (var pinger = new Ping())
                {
                    long startTicks = Stopwatch.GetTimestamp();
                    PingReply reply = pinger.Send(destAddr, timeoutMs, payload, new PingOptions(hopLimit, false));
                    double preciseMs = Math.Round(((Stopwatch.GetTimestamp() - startTicks) * 1000.0) / Stopwatch.Frequency, 2);
                    statusCode = (int)reply.Status;
                    if (reply.Address != null && !reply.Address.Equals(IPAddress.IPv6Any))
                    {
                        responderIp = reply.Address.ToString();
                    }
                    if (reply.Status == IPStatus.Success || IsHopLimitExpired(statusCode))
                    {
                        rttValue = preciseMs;
                        kernelRtt = (int)reply.RoundtripTime;
                    }
                    if (reply.Buffer != null) bytes = reply.Buffer.Length;
                }
            }
            catch (Exception ex)
            {
                // PingException (no route, bad scope) and friends: report a failed probe, never fail the whole batch.
                statusCode = 11050;
                Console.Error.WriteLine("ping6 " + target + ": " + (ex.InnerException != null ? ex.InnerException.Message : ex.Message));
            }

            return new Dictionary<string, object>
            {
                { "target", target },
                { "resolvedIp", destAddr.ToString() },
                { "alive", statusCode == 0 },
                { "status", MapIpStatus((uint)statusCode) },
                { "statusCode", statusCode },
                { "rttMs", rttValue },
                { "kernelRttMs", kernelRtt },
                { "responderIp", responderIp },
                { "responderTtl", null },
                { "bytes", bytes },
                { "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
            };
        }

        /// <summary>IPv4 reports TTL expiry as 11013; IPv6 hop-limit expiry can also surface as TimeExceeded (11041).</summary>
        private static bool IsHopLimitExpired(int statusCode)
        {
            return statusCode == 11013 || statusCode == 11041;
        }

        private static Dictionary<string, object> CmdPing(Dictionary<string, object> p)
        {
            string target = GetString(p, "target", "127.0.0.1");
            string sourceIp = GetString(p, "sourceIp", "");
            int timeoutMs = GetInt(p, "timeoutMs", 1000);
            int payloadSize = GetInt(p, "payloadSize", 32);
            int ttl = GetInt(p, "ttl", 128);
            bool df = GetBool(p, "dontFragment", false);
            int tos = GetInt(p, "tos", 0);

            return ExecuteSinglePing(target, sourceIp, timeoutMs, payloadSize, ttl, df, tos);
        }

        // The pool is warmed to 128 threads and every request line needs one. A batch that takes more than a
        // quarter of them at once could, with a few like it, leave none for the next request.
        private const int PoolBatchLimit = 32;

        /// <summary>
        /// Runs body(0) .. body(count - 1), at most <paramref name="concurrency"/> at a time, and returns when all
        /// are done. Every request line is handled on a thread-pool thread, so work that has to wait its turn must
        /// not wait on one: a sweep of hundreds of addresses used to park a pool thread per queued address, and a
        /// monitoring ping that arrived meanwhile got no thread until the first round of pings had timed out.
        /// A small batch that can start all at once uses the pool's ready threads, well short of exhausting them.
        /// Anything larger runs on the calling thread and threads of this call's own, which take the items in turn.
        /// </summary>
        private static void RunBounded(int count, int concurrency, Action<int> body)
        {
            if (count <= 0) return;
            if (count == 1)
            {
                body(0);
                return;
            }

            if (count <= concurrency && count <= PoolBatchLimit)
            {
                var tasks = new Task[count];
                for (int t = 0; t < count; t++)
                {
                    int idx = t;
                    tasks[t] = Task.Run(() => body(idx));
                }
                Task.WaitAll(tasks);
                return;
            }

            int workers = Math.Max(1, concurrency);
            int next = -1;
            Exception failure = null;
            ThreadStart loop = () =>
            {
                while (true)
                {
                    int i = Interlocked.Increment(ref next);
                    if (i >= count) return;
                    try
                    {
                        body(i);
                    }
                    catch (Exception ex)
                    {
                        Interlocked.CompareExchange(ref failure, ex, null);
                    }
                }
            };

            var extra = new List<Thread>(workers - 1);
            try
            {
                for (int w = 1; w < workers; w++)
                {
                    var thread = new Thread(loop);
                    thread.IsBackground = true;
                    thread.Start();
                    extra.Add(thread);
                }
            }
            catch (Exception ex)
            {
                // Could not start another thread: the ones running finish the work, and the request reports it.
                Interlocked.CompareExchange(ref failure, ex, null);
            }
            loop();
            foreach (var t in extra) t.Join();
            if (failure != null) throw new AggregateException(failure);
        }

        private static List<Dictionary<string, object>> CmdPingBatch(Dictionary<string, object> p)
        {
            var targetsObj = p.ContainsKey("targets") ? p["targets"] as ArrayList : null;
            if (targetsObj == null || targetsObj.Count == 0)
            {
                return new List<Dictionary<string, object>>();
            }

            string defaultSource = GetString(p, "sourceIp", "");
            int defaultTimeout = GetInt(p, "timeoutMs", 1000);
            int defaultSize = GetInt(p, "payloadSize", 32);
            int defaultTtl = GetInt(p, "ttl", 128);
            bool defaultDf = GetBool(p, "dontFragment", false);
            int defaultTos = GetInt(p, "tos", 0);
            int concurrency = Math.Max(1, Math.Min(256, GetInt(p, "concurrency", 64)));

            var results = new Dictionary<string, object>[targetsObj.Count];

            RunBounded(targetsObj.Count, concurrency, idx =>
            {
                object item = targetsObj[idx];
                if (item is string)
                {
                    results[idx] = ExecuteSinglePing((string)item, defaultSource, defaultTimeout, defaultSize, defaultTtl, defaultDf, defaultTos);
                }
                else if (item is Dictionary<string, object>)
                {
                    var spec = (Dictionary<string, object>)item;
                    string t = GetString(spec, "target", "");
                    string src = GetString(spec, "sourceIp", defaultSource);
                    int to = GetInt(spec, "timeoutMs", defaultTimeout);
                    int sz = GetInt(spec, "payloadSize", defaultSize);
                    int tl = GetInt(spec, "ttl", defaultTtl);
                    bool df = GetBool(spec, "dontFragment", defaultDf);
                    int tos = GetInt(spec, "tos", defaultTos);
                    var r = ExecuteSinglePing(t, src, to, sz, tl, df, tos);
                    if (spec.ContainsKey("id")) r["id"] = spec["id"];
                    results[idx] = r;
                }
            });

            var list = new List<Dictionary<string, object>>(results.Length);
            foreach (var r in results)
            {
                if (r != null) list.Add(r);
            }
            return list;
        }

        private static List<Dictionary<string, object>> CmdArpSweep(Dictionary<string, object> p)
        {
            var ipsObj = p.ContainsKey("ips") ? p["ips"] as ArrayList : null;
            if (ipsObj == null || ipsObj.Count == 0)
            {
                return new List<Dictionary<string, object>>();
            }

            string sourceIp = GetString(p, "sourceIp", "");
            uint srcUint = 0;
            if (!string.IsNullOrEmpty(sourceIp))
            {
                IPAddress sa;
                if (IPAddress.TryParse(sourceIp, out sa) && sa.AddressFamily == AddressFamily.InterNetwork)
                {
                    srcUint = IpToUint(sa);
                }
            }

            int concurrency = Math.Max(1, Math.Min(128, GetInt(p, "concurrency", 48)));
            var found = new List<Dictionary<string, object>>();
            var foundLock = new object();

            RunBounded(ipsObj.Count, concurrency, i =>
            {
                string ipStr = ipsObj[i] as string;
                if (string.IsNullOrEmpty(ipStr)) return;

                IPAddress addr;
                if (!IPAddress.TryParse(ipStr, out addr) || addr.AddressFamily != AddressFamily.InterNetwork) return;

                uint destUint = IpToUint(addr);
                byte[] macBytes = new byte[6];
                uint macLen = 6;
                long t0 = Stopwatch.GetTimestamp();
                int rc = SendARP(destUint, srcUint, macBytes, ref macLen);
                double rttMs = Math.Round(((Stopwatch.GetTimestamp() - t0) * 1000.0) / Stopwatch.Frequency, 2);

                if (rc == 0 && macLen == 6)
                {
                    string mac = FormatMac(macBytes);
                    if (mac != "00:00:00:00:00:00")
                    {
                        lock (foundLock)
                        {
                            found.Add(new Dictionary<string, object>
                            {
                                { "ip", ipStr },
                                { "mac", mac },
                                { "rttMs", rttMs }
                            });
                        }
                    }
                }
            });

            return found;
        }

        private static Dictionary<string, object> CmdTraceStep(Dictionary<string, object> p)
        {
            string target = GetString(p, "target", "1.1.1.1");
            string sourceIp = GetString(p, "sourceIp", "");
            int maxHops = Math.Max(1, Math.Min(64, GetInt(p, "maxHops", 30)));
            int timeoutMs = Math.Max(200, Math.Min(5000, GetInt(p, "timeoutMs", 1200)));
            int payloadSize = GetInt(p, "payloadSize", 32);

            IPAddress destAddr = ResolvePingTarget(target);
            if (destAddr == null)
            {
                return new Dictionary<string, object>
                {
                    { "target", target },
                    { "resolvedIp", null },
                    { "reached", false },
                    { "hops", new List<Dictionary<string, object>>() }
                };
            }

            string resolved = destAddr.ToString();
            var rawHops = new Dictionary<string, object>[maxHops];
            // One thread per hop: each waits its turn (18 ms apart) and then for its reply.
            RunBounded(maxHops, maxHops, i =>
            {
                int ttl = i + 1;
                if (ttl > 1) Thread.Sleep((ttl - 1) * 18);
                var res = ExecuteSinglePing(resolved, sourceIp, timeoutMs, payloadSize, ttl, false, 0);
                string responder = res["responderIp"] as string;
                bool reachedDest = ((bool)res["alive"]) || (responder == resolved);
                rawHops[ttl - 1] = new Dictionary<string, object>
                {
                    { "hop", ttl },
                    { "ip", responder },
                    { "rttMs", res["rttMs"] },
                    { "status", res["status"] },
                    { "responderTtl", res["responderTtl"] },
                    { "reached", reachedDest }
                };
            });

            // Trim trailing hops after reaching destination (or trailing timeouts beyond last responsive hop + 2)
            int cutIndex = maxHops - 1;
            bool reached = false;
            for (int i = 0; i < maxHops; i++)
            {
                if ((bool)rawHops[i]["reached"])
                {
                    cutIndex = i;
                    reached = true;
                    break;
                }
            }

            if (!reached)
            {
                int lastResponsive = -1;
                for (int i = 0; i < maxHops; i++)
                {
                    if (rawHops[i]["ip"] != null) lastResponsive = i;
                }
                if (lastResponsive >= 0)
                {
                    cutIndex = Math.Min(maxHops - 1, lastResponsive + 2);
                }
                else
                {
                    cutIndex = Math.Min(maxHops - 1, 5);
                }
            }

            var finalHops = new List<Dictionary<string, object>>();
            for (int i = 0; i <= cutIndex; i++)
            {
                finalHops.Add(rawHops[i]);
            }

            return new Dictionary<string, object>
            {
                { "target", target },
                { "resolvedIp", resolved },
                { "reached", reached },
                { "hops", finalHops },
                { "timestamp", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
            };
        }

        private static Dictionary<string, object> CmdPathMtu(Dictionary<string, object> p)
        {
            string target = GetString(p, "target", "1.1.1.1");
            string sourceIp = GetString(p, "sourceIp", "");
            int maxMtu = Math.Max(576, Math.Min(9000, GetInt(p, "maxMtu", 1500)));
            int minMtu = Math.Max(68, Math.Min(maxMtu, GetInt(p, "minMtu", 576)));
            int timeoutMs = Math.Max(300, Math.Min(5000, GetInt(p, "timeoutMs", 1200)));

            IPAddress destAddr = ResolveIPv4(target);
            if (destAddr == null)
            {
                return new Dictionary<string, object>
                {
                    { "target", target },
                    { "resolvedIp", null },
                    { "mtu", null },
                    { "payloadSize", null },
                    { "mss", null },
                    { "steps", new List<Dictionary<string, object>>() }
                };
            }

            string resolved = destAddr.ToString();
            var steps = new List<Dictionary<string, object>>();

            // IPv4 header (20) + ICMP header (8) = 28 bytes overhead
            int low = minMtu - 28;
            int high = maxMtu - 28;
            int bestPayload = -1;

            // Quick probe of max first (most paths are 1500)
            var topRes = ExecuteSinglePing(resolved, sourceIp, timeoutMs, high, 128, true, 0);
            bool topOk = (bool)topRes["alive"];
            steps.Add(new Dictionary<string, object>
            {
                { "mtu", high + 28 },
                { "payloadSize", high },
                { "ok", topOk },
                { "status", topRes["status"] },
                { "rttMs", topRes["rttMs"] }
            });

            if (topOk)
            {
                bestPayload = high;
            }
            else
            {
                high = high - 1;
                while (low <= high)
                {
                    int mid = (low + high) / 2;
                    var res = ExecuteSinglePing(resolved, sourceIp, timeoutMs, mid, 128, true, 0);
                    bool ok = (bool)res["alive"];
                    steps.Add(new Dictionary<string, object>
                    {
                        { "mtu", mid + 28 },
                        { "payloadSize", mid },
                        { "ok", ok },
                        { "status", res["status"] },
                        { "rttMs", res["rttMs"] }
                    });

                    if (ok)
                    {
                        bestPayload = mid;
                        low = mid + 1;
                    }
                    else
                    {
                        high = mid - 1;
                    }
                }
            }

            int? discoveredMtu = bestPayload >= 0 ? (int?)(bestPayload + 28) : null;
            int? discoveredMss = discoveredMtu.HasValue ? (int?)(discoveredMtu.Value - 40) : null;

            return new Dictionary<string, object>
            {
                { "target", target },
                { "resolvedIp", resolved },
                { "mtu", discoveredMtu },
                { "payloadSize", bestPayload >= 0 ? (int?)bestPayload : null },
                { "mss", discoveredMss },
                { "steps", steps }
            };
        }

        /// <summary>An IPv4 or IPv6 literal (with optional %scope), or a name: IPv4 answers win, IPv6 if that is all there is.</summary>
        private static IPAddress ResolvePingTarget(string target)
        {
            if (string.IsNullOrWhiteSpace(target)) return null;
            string t = target.Trim();
            if (t.StartsWith("[") && t.EndsWith("]")) t = t.Substring(1, t.Length - 2);
            IPAddress parsed;
            if (IPAddress.TryParse(t, out parsed))
            {
                if (parsed.AddressFamily == AddressFamily.InterNetwork || parsed.AddressFamily == AddressFamily.InterNetworkV6) return parsed;
                return null;
            }

            IPAddress v4 = ResolveIPv4(t);
            if (v4 != null) return v4;
            try
            {
                foreach (var a in Dns.GetHostAddresses(t))
                {
                    if (a.AddressFamily == AddressFamily.InterNetworkV6) return a;
                }
            }
            catch { }
            return null;
        }

        private static List<Dictionary<string, object>> CmdNeighbors(Dictionary<string, object> p)
        {
            int familyParam = GetInt(p, "family", 6);
            ushort family = familyParam == 4 ? AF_INET : (familyParam == 6 ? AF_INET6 : AF_UNSPEC);
            var list = new List<Dictionary<string, object>>();
            IntPtr table;
            int rc = GetIpNetTable2(family, out table);
            if (rc != 0)
            {
                throw new InvalidOperationException("GetIpNetTable2 failed with code " + rc);
            }

            try
            {
                int count = Marshal.ReadInt32(table, 0);
                for (int i = 0; i < count; i++)
                {
                    IntPtr row = new IntPtr(table.ToInt64() + IPNET_TABLE2_ROWS_OFFSET + (long)i * IPNET_ROW2_SIZE);
                    ushort rowFamily = (ushort)Marshal.ReadInt16(row, 0);
                    IPAddress ip;
                    if (rowFamily == AF_INET6)
                    {
                        byte[] addr = new byte[16];
                        Marshal.Copy(new IntPtr(row.ToInt64() + 8), addr, 0, 16);
                        long scope = (uint)Marshal.ReadInt32(row, 24);
                        ip = new IPAddress(addr, scope);
                    }
                    else if (rowFamily == AF_INET)
                    {
                        byte[] addr = new byte[4];
                        Marshal.Copy(new IntPtr(row.ToInt64() + 4), addr, 0, 4);
                        ip = new IPAddress(addr);
                    }
                    else
                    {
                        continue;
                    }

                    int ifIndex = Marshal.ReadInt32(row, 28);
                    int physLen = Math.Max(0, Math.Min(32, Marshal.ReadInt32(row, 72)));
                    int state = Marshal.ReadInt32(row, 76);
                    byte flags = Marshal.ReadByte(row, 80);
                    string mac = null;
                    if (physLen == 6)
                    {
                        byte[] phys = new byte[6];
                        Marshal.Copy(new IntPtr(row.ToInt64() + 40), phys, 0, 6);
                        mac = FormatMac(phys);
                        if (mac == "00:00:00:00:00:00") mac = null;
                    }

                    // Without the zone the address is ambiguous for link-local; keep both forms.
                    string ipText = ip.ToString();
                    int pct = ipText.IndexOf('%');
                    list.Add(new Dictionary<string, object>
                    {
                        { "ip", pct >= 0 ? ipText.Substring(0, pct) : ipText },
                        { "scopedIp", ipText },
                        { "family", rowFamily == AF_INET6 ? 6 : 4 },
                        { "mac", mac },
                        { "interfaceIndex", ifIndex },
                        { "state", MapNeighborState(state) },
                        { "isRouter", (flags & 0x01) != 0 }
                    });
                }
            }
            finally
            {
                FreeMibTable(table);
            }
            return list;
        }

        private static string MapNeighborState(int state)
        {
            switch (state)
            {
                case 0: return "unreachable";
                case 1: return "incomplete";
                case 2: return "probe";
                case 3: return "delay";
                case 4: return "stale";
                case 5: return "reachable";
                case 6: return "permanent";
                default: return "unknown";
            }
        }

        private static IPAddress ResolveIPv4(string target)
        {
            if (string.IsNullOrWhiteSpace(target)) return null;
            IPAddress parsed;
            if (IPAddress.TryParse(target.Trim(), out parsed))
            {
                if (parsed.AddressFamily == AddressFamily.InterNetwork) return parsed;
            }

            try
            {
                var addrs = Dns.GetHostAddresses(target.Trim());
                foreach (var a in addrs)
                {
                    if (a.AddressFamily == AddressFamily.InterNetwork) return a;
                }
            }
            catch { }
            return null;
        }

        private static uint IpToUint(IPAddress ip)
        {
            byte[] b = ip.GetAddressBytes();
            return BitConverter.ToUInt32(b, 0);
        }

        private static int MaskToPrefixLength(IPAddress mask)
        {
            if (mask == null) return 24;
            byte[] bytes = mask.GetAddressBytes();
            int bits = 0;
            foreach (byte b in bytes)
            {
                byte v = b;
                while (v != 0)
                {
                    bits += (v & 1);
                    v >>= 1;
                }
            }
            return bits;
        }

        private static string ComputeNetworkAddress(IPAddress ip, IPAddress mask)
        {
            if (mask == null) return ip.ToString();
            byte[] ipB = ip.GetAddressBytes();
            byte[] mB = mask.GetAddressBytes();
            byte[] res = new byte[4];
            for (int i = 0; i < 4; i++) res[i] = (byte)(ipB[i] & mB[i]);
            return new IPAddress(res).ToString();
        }

        private static string ComputeBroadcastAddress(IPAddress ip, IPAddress mask)
        {
            if (mask == null) return ip.ToString();
            byte[] ipB = ip.GetAddressBytes();
            byte[] mB = mask.GetAddressBytes();
            byte[] res = new byte[4];
            for (int i = 0; i < 4; i++) res[i] = (byte)(ipB[i] | (~mB[i] & 0xFF));
            return new IPAddress(res).ToString();
        }

        private static string FormatMac(byte[] bytes)
        {
            if (bytes == null || bytes.Length != 6) return "";
            return string.Format("{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}",
                bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
        }

        private static string MapIpStatus(uint code)
        {
            switch (code)
            {
                case 0: return "Success";
                case 11001: return "BufTooSmall";
                case 11002: return "DestNetUnreachable";
                case 11003: return "DestHostUnreachable";
                case 11004: return "DestProtUnreachable";
                case 11005: return "DestPortUnreachable";
                case 11006: return "NoResources";
                case 11007: return "BadOption";
                case 11008: return "HwError";
                case 11009: return "PacketTooBig";
                case 11010: return "TimedOut";
                case 11011: return "BadReq";
                case 11012: return "BadRoute";
                case 11013: return "TtlExpired";
                case 11014: return "TtlExpiredReassem";
                case 11015: return "ParamProblem";
                case 11016: return "SourceQuench";
                case 11018: return "BadDestination";
                case 11040: return "DestUnreachable";
                case 11041: return "TimeExceeded";
                case 11042: return "BadHeader";
                case 11043: return "UnrecognizedNextHeader";
                case 11044: return "IcmpError";
                case 11045: return "DestScopeMismatch";
                case 11050: return "GeneralFailure";
                default: return "Status_" + code;
            }
        }

        private static string GetString(Dictionary<string, object> d, string key, string fallback)
        {
            if (d != null && d.ContainsKey(key) && d[key] != null) return d[key].ToString();
            return fallback;
        }

        private static int GetInt(Dictionary<string, object> d, string key, int fallback)
        {
            if (d != null && d.ContainsKey(key) && d[key] != null)
            {
                int val;
                if (int.TryParse(d[key].ToString(), out val)) return val;
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> d, string key, bool fallback)
        {
            if (d != null && d.ContainsKey(key) && d[key] != null)
            {
                bool val;
                if (bool.TryParse(d[key].ToString(), out val)) return val;
            }
            return fallback;
        }
    }
}

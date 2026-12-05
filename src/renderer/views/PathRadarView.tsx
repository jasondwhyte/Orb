import React, { useMemo, useState } from 'react';
import { Activity, Gauge, Globe, Play, Route, Server, Square, Zap } from 'lucide-react';
import type {
  DnsBenchmarkEntry,
  HttpTimingResult,
  NativePingResult,
  NetworkAdapterInfo,
  PathMtuResult,
  TraceSessionState,
} from '@shared/types';
import { formatRtt, formatRttShort } from '../utils/format';
import { friendlyIpcError } from '@shared/validation';

interface PathRadarViewProps {
  adapters: NetworkAdapterInfo[];
  traceState: TraceSessionState | null;
}

export const PathRadarView: React.FC<PathRadarViewProps> = ({ adapters, traceState }) => {
  const [tab, setTab] = useState<'mtr' | 'mtu' | 'workbench'>('mtr');

  // Continuous MTR state
  const [traceTarget, setTraceTarget] = useState(traceState?.target || '1.1.1.1');
  const [traceSourceIp, setTraceSourceIp] = useState('');
  const [traceMaxHops, setTraceMaxHops] = useState(24);
  const [tracePayload, setTracePayload] = useState(32);

  // Path MTU state
  const [mtuTarget, setMtuTarget] = useState('1.1.1.1');
  const [mtuMax, setMtuMax] = useState(1500);
  const [mtuRunning, setMtuRunning] = useState(false);
  const [mtuResult, setMtuResult] = useState<PathMtuResult | null>(null);

  // Workbench: Ping Burst + HTTP Timing + DNS Benchmark
  const [pingTarget, setPingTarget] = useState('1.1.1.1');
  const [pingCount, setPingCount] = useState(6);
  const [pingSize, setPingSize] = useState(64);
  const [pingTtl, setPingTtl] = useState(128);
  const [pingDf, setPingDf] = useState(false);
  const [pingRunning, setPingRunning] = useState(false);
  const [pingResults, setPingResults] = useState<NativePingResult[]>([]);

  const [httpUrl, setHttpUrl] = useState('https://github.com');
  const [httpRunning, setHttpRunning] = useState(false);
  const [httpResult, setHttpResult] = useState<HttpTimingResult | null>(null);

  const [dnsDomain, setDnsDomain] = useState('cloudflare.com');
  const [dnsType, setDnsType] = useState<'A' | 'AAAA' | 'TXT' | 'MX'>('A');
  const [dnsRunning, setDnsRunning] = useState(false);
  const [dnsResults, setDnsResults] = useState<DnsBenchmarkEntry[]>([]);

  const [diagError, setDiagError] = useState<string | null>(null);
  const runDiag = async (fn: () => Promise<void>) => {
    setDiagError(null);
    try {
      await fn();
    } catch (err) {
      setDiagError(friendlyIpcError(err));
    }
  };

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  // Find bottleneck hop (highest latency delta or loss)
  const bottleneckHop = useMemo(() => {
    if (!traceState || traceState.hops.length === 0) return null;
    let worstHop: number | null = null;
    let maxJump = 8;
    let prevAvg = 0;
    for (const h of traceState.hops) {
      if (h.avgRttMs !== null) {
        const jump = h.avgRttMs - prevAvg;
        if (jump > maxJump) {
          maxJump = jump;
          worstHop = h.hop;
        }
        prevAvg = h.avgRttMs;
      }
    }
    return worstHop;
  }, [traceState]);

  const maxHopRtt = useMemo(() => {
    if (!traceState) return 50;
    return Math.max(20, ...traceState.hops.map((h) => h.worstRttMs ?? h.avgRttMs ?? 0));
  }, [traceState]);

  const handleStartTrace = (e: React.FormEvent) => {
    e.preventDefault();
    if (!traceTarget.trim()) return;
    void runDiag(async () => {
      await window.orb.startTrace({
        target: traceTarget.trim(),
        sourceIp: traceSourceIp || undefined,
        maxHops: traceMaxHops,
        payloadSize: tracePayload,
        intervalMs: 1800,
      });
    });
  };

  const handleRunMtu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mtuTarget.trim()) return;
    setMtuRunning(true);
    try {
      await runDiag(async () => {
        const res = await window.orb.runPathMtu({
          target: mtuTarget.trim(),
          sourceIp: traceSourceIp || undefined,
          maxMtu: mtuMax,
        });
        setMtuResult(res);
      });
    } finally {
      setMtuRunning(false);
    }
  };

  const handleRunPingBurst = async () => {
    if (!pingTarget.trim()) return;
    setPingRunning(true);
    try {
      await runDiag(async () => {
        const res = await window.orb.runAdhocPing({
          target: pingTarget.trim(),
          sourceIp: traceSourceIp || undefined,
          count: pingCount,
          payloadSize: pingSize,
          ttl: pingTtl,
          dontFragment: pingDf,
        });
        setPingResults(res);
      });
    } finally {
      setPingRunning(false);
    }
  };

  const handleRunHttp = async () => {
    if (!httpUrl.trim()) return;
    setHttpRunning(true);
    try {
      await runDiag(async () => {
        setHttpResult(await window.orb.runHttpProbe(httpUrl.trim(), 5000));
      });
    } finally {
      setHttpRunning(false);
    }
  };

  const handleRunDns = async () => {
    setDnsRunning(true);
    try {
      await runDiag(async () => {
        setDnsResults(await window.orb.runDnsBenchmark(dnsDomain.trim() || 'cloudflare.com', dnsType));
      });
    } finally {
      setDnsRunning(false);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Header + Mode Tabs */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold flex items-center gap-2">
            <Route className="w-5 h-5 text-cyan-400" />
            Path Radar &amp; Deep Network Diagnostics
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
            Live Win32 parallel MTR traceroute, Path MTU binary discovery, HTTP(S)/TLS timing waterfall &amp; DNS resolver benchmark.
          </p>
        </div>

        <div
          className="flex items-center gap-1 p-1 rounded-xl border"
          style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
        >
          {(
            [
              { id: 'mtr', label: 'Continuous MTR', icon: Route },
              { id: 'mtu', label: 'Path MTU Discovery', icon: Gauge },
              { id: 'workbench', label: 'Multi-Probe Workbench', icon: Activity },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: tab === t.id ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
                  color: tab === t.id ? '#38bdf8' : 'var(--orb-text-muted)',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {diagError && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-3"
          style={{ borderColor: 'rgba(248, 113, 113, 0.4)', backgroundColor: 'rgba(248, 113, 113, 0.08)', color: '#fca5a5' }}
        >
          <span>{diagError}</span>
          <button type="button" className="cursor-pointer opacity-80 hover:opacity-100" onClick={() => setDiagError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: LIVE CONTINUOUS MTR */}
      {tab === 'mtr' && (
        <div className="flex-1 min-h-0 flex flex-col gap-3.5">
          <form
            onSubmit={handleStartTrace}
            className="shrink-0 rounded-2xl border p-3.5 flex flex-wrap items-end gap-2.5"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Destination IP or Hostname
              </label>
              <input
                value={traceTarget}
                onChange={(e) => setTraceTarget(e.target.value)}
                placeholder="1.1.1.1, 2606:4700:4700::1111, github.com, or any LAN/VPN target"
                className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>

            <div className="w-48">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Source Adapter
              </label>
              <select
                value={traceSourceIp}
                onChange={(e) => setTraceSourceIp(e.target.value)}
                className="w-full h-9 px-2 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              >
                <option value="">Auto Routing</option>
                {activeIps.map((a) => (
                  <option key={a.ip} value={a.ip}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="w-24">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Max Hops
              </label>
              <input
                type="number"
                min={4}
                max={48}
                value={traceMaxHops}
                onChange={(e) => setTraceMaxHops(Number(e.target.value) || 24)}
                className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>

            <div className="w-24">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Bytes
              </label>
              <input
                type="number"
                min={0}
                max={1472}
                value={tracePayload}
                onChange={(e) => setTracePayload(Number(e.target.value) || 32)}
                className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>

            {traceState?.running ? (
              <button
                type="button"
                onClick={() => void window.orb.stopTrace(traceState.sessionId)}
                className="h-9 px-4 rounded-lg bg-rose-500/20 border border-rose-500/50 text-rose-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" /> Stop ({traceState.cycles})
              </button>
            ) : (
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Start Live MTR
              </button>
            )}
          </form>

          {/* Hop Table + Visual Waterfall */}
          <div
            className="flex-1 min-h-0 rounded-2xl border overflow-hidden flex flex-col"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            {traceState ? (
              <>
                <div
                  className="px-4 py-2.5 border-b flex items-center justify-between text-xs font-mono-tabular"
                  style={{ borderColor: 'var(--orb-border)', backgroundColor: 'var(--orb-surface)' }}
                >
                  <div className="flex items-center gap-3">
                    <span className={`w-2 h-2 rounded-full ${traceState.running ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                    <span>
                      Target: <strong>{traceState.target}</strong> ({traceState.resolvedIp || 'resolving…'})
                    </span>
                    <span className={traceState.reached ? 'text-emerald-400' : 'text-amber-400'}>
                      {traceState.reached ? `REACHED (${traceState.hops.length} hops)` : 'TRACING…'}
                    </span>
                  </div>
                  <span style={{ color: 'var(--orb-text-muted)' }}>Cycles: {traceState.cycles}</span>
                </div>

                <div className="overflow-auto flex-1">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0" style={{ backgroundColor: 'var(--orb-surface)' }}>
                      <tr
                        className="border-b text-[10px] uppercase tracking-wider"
                        style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-dim)' }}
                      >
                        <th className="py-2 px-3 w-12">Hop</th>
                        <th className="py-2 px-3">Router IP / Reverse DNS</th>
                        <th className="py-2 px-2 text-right">Loss %</th>
                        <th className="py-2 px-2 text-right">Sent</th>
                        <th className="py-2 px-2 text-right">Last</th>
                        <th className="py-2 px-2 text-right">Best</th>
                        <th className="py-2 px-2 text-right">Avg</th>
                        <th className="py-2 px-2 text-right">Worst</th>
                        <th className="py-2 px-2 text-right">Jitter</th>
                        <th className="py-2 px-3 w-52">Latency Waterfall</th>
                      </tr>
                    </thead>
                    <tbody>
                      {traceState.hops.map((h) => {
                        const isBottle = bottleneckHop === h.hop;
                        const barPct = h.avgRttMs !== null ? Math.min(100, (h.avgRttMs / maxHopRtt) * 100) : 0;
                        const worstPct = h.worstRttMs !== null ? Math.min(100, (h.worstRttMs / maxHopRtt) * 100) : 0;

                        return (
                          <tr
                            key={h.hop}
                            className="border-b font-mono-tabular"
                            style={{
                              borderColor: 'var(--orb-border)',
                              backgroundColor: isBottle
                                ? 'rgba(245, 158, 11, 0.08)'
                                : h.reached
                                  ? 'rgba(34, 211, 167, 0.06)'
                                  : 'transparent',
                            }}
                          >
                            <td className="py-2 px-3 font-semibold" style={{ color: 'var(--orb-text-dim)' }}>
                              {h.hop}
                            </td>
                            <td className="py-2 px-3">
                              <div className="flex items-center gap-2">
                                <span className={h.ip ? 'text-slate-100' : 'text-slate-500'}>{h.ip || '* * * (No ICMP Reply)'}</span>
                                {h.ip && (
                                  <span
                                    className="px-1.5 py-0.2 rounded text-[9px] uppercase"
                                    style={{
                                      backgroundColor: h.isPrivate ? 'rgba(56,189,248,0.15)' : 'rgba(129,140,248,0.15)',
                                      color: h.isPrivate ? '#38bdf8' : '#a5b4fc',
                                    }}
                                  >
                                    {h.isPrivate ? 'LAN/PRIV' : 'WAN'}
                                  </span>
                                )}
                                {isBottle && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] uppercase bg-amber-500/20 text-amber-300">
                                    Latency Jump
                                  </span>
                                )}
                                {h.reached && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] uppercase bg-emerald-500/20 text-emerald-300">
                                    Target
                                  </span>
                                )}
                              </div>
                              {h.hostname && (
                                <div className="text-[10px] font-sans truncate max-w-md" style={{ color: 'var(--orb-text-dim)' }}>
                                  {h.hostname}
                                </div>
                              )}
                            </td>
                            <td className={`py-2 px-2 text-right font-semibold ${h.lossPct > 5 ? 'text-rose-400' : 'text-emerald-400'}`}>
                              {h.lossPct}%
                            </td>
                            <td className="py-2 px-2 text-right" style={{ color: 'var(--orb-text-muted)' }}>
                              {h.sent}
                            </td>
                            <td className="py-2 px-2 text-right font-semibold text-cyan-300">{formatRttShort(h.lastRttMs)}</td>
                            <td className="py-2 px-2 text-right text-emerald-400/90">{formatRttShort(h.bestRttMs)}</td>
                            <td className="py-2 px-2 text-right">{formatRttShort(h.avgRttMs)}</td>
                            <td className="py-2 px-2 text-right text-amber-300/90">{formatRttShort(h.worstRttMs)}</td>
                            <td className="py-2 px-2 text-right text-sky-400">{formatRttShort(h.jitterMs)}</td>
                            <td className="py-2 px-3">
                              <div className="relative h-4 rounded bg-slate-900/70 overflow-hidden border border-slate-800">
                                <div
                                  className="absolute top-0 bottom-0 left-0 opacity-30"
                                  style={{ width: `${worstPct}%`, backgroundColor: isBottle ? '#f59e0b' : '#38bdf8' }}
                                />
                                <div
                                  className="absolute top-0.5 bottom-0.5 left-0 rounded-r"
                                  style={{
                                    width: `${barPct}%`,
                                    backgroundColor: h.reached ? '#22d3a7' : isBottle ? '#f59e0b' : '#38bdf8',
                                  }}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
                <Route className="w-10 h-10 text-cyan-400/70 mb-2" />
                <div className="text-sm font-semibold">Launch a Continuous MTR Path Trace</div>
                <p className="text-xs mt-1 max-w-md" style={{ color: 'var(--orb-text-muted)' }}>
                  Uses parallel Win32 ICMP TTL probing to illuminate every router hop, detect ISP bottlenecks, and monitor live per-hop
                  jitter &amp; packet loss.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: PATH MTU DISCOVERY */}
      {tab === 'mtu' && (
        <div className="flex-1 overflow-y-auto space-y-4">
          <form
            onSubmit={(e) => void handleRunMtu(e)}
            className="rounded-2xl border p-4 flex flex-wrap items-end gap-3"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex-1 min-w-[220px]">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Target IP or Hostname
              </label>
              <input
                value={mtuTarget}
                onChange={(e) => setMtuTarget(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div className="w-40">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Max MTU Ceiling
              </label>
              <select
                value={mtuMax}
                onChange={(e) => setMtuMax(Number(e.target.value))}
                className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              >
                <option value={1500}>1500 (Standard Ethernet)</option>
                <option value={1492}>1492 (PPPoE)</option>
                <option value={1420}>1420 (WireGuard / VPN)</option>
                <option value={9000}>9000 (Jumbo Frames)</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={mtuRunning}
              className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Gauge className="w-4 h-4" /> {mtuRunning ? 'Probing DF Binary Search…' : 'Discover Path MTU'}
            </button>
          </form>

          {mtuResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
                  <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--orb-text-dim)' }}>
                    Discovered Path MTU
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular text-emerald-400 mt-1">
                    {mtuResult.mtu ?? 'Failed'} <span className="text-xs font-normal text-slate-400">bytes</span>
                  </div>
                </div>
                <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
                  <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--orb-text-dim)' }}>
                    Max ICMP Payload (DF=1)
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular text-cyan-400 mt-1">
                    {mtuResult.payloadSize ?? '—'} <span className="text-xs font-normal text-slate-400">bytes</span>
                  </div>
                </div>
                <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
                  <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--orb-text-dim)' }}>
                    Recommended TCP MSS
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular text-indigo-400 mt-1">
                    {mtuResult.mss ?? '—'} <span className="text-xs font-normal text-slate-400">bytes</span>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border p-4" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
                <div className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--orb-text-muted)' }}>
                  Binary Search DF-Flag Probe Steps ({mtuResult.steps.length})
                </div>
                <div className="space-y-1.5 font-mono-tabular text-xs">
                  {mtuResult.steps.map((s, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between px-3 py-2 rounded-lg border"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <span>
                        Step {idx + 1}: MTU <strong>{s.mtu}</strong> (payload {s.payloadSize}B + 28B hdr)
                      </span>
                      <span className={s.ok ? 'text-emerald-400' : 'text-rose-400'}>
                        {s.ok ? `PASS · ${formatRtt(s.rttMs)}` : `BLOCKED (${s.status})`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MULTI-PROBE WORKBENCH */}
      {tab === 'workbench' && (
        <div className="flex-1 overflow-y-auto grid grid-cols-1 xl:grid-cols-2 gap-4">
          {/* Custom ICMP Burst */}
          <div
            className="rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" /> Custom Win32 ICMP Burst
              </span>
              <button
                onClick={() => void handleRunPingBurst()}
                disabled={pingRunning}
                className="px-3 py-1 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {pingRunning ? 'Firing…' : 'Fire Burst'}
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2 text-xs">
              <input
                value={pingTarget}
                onChange={(e) => setPingTarget(e.target.value)}
                placeholder="IP or Host"
                className="col-span-2 h-8 px-2.5 rounded-lg border font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
              <input
                type="number"
                min={1}
                max={20}
                value={pingCount}
                onChange={(e) => setPingCount(Number(e.target.value) || 4)}
                title="Packet Count"
                className="h-8 px-2 rounded-lg border font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
              <input
                type="number"
                min={0}
                max={65000}
                value={pingSize}
                onChange={(e) => setPingSize(Number(e.target.value) || 32)}
                title="Payload Bytes"
                className="h-8 px-2 rounded-lg border font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div className="flex items-center gap-4 text-xs">
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--orb-text-dim)' }}>TTL:</span>
                <input
                  type="number"
                  min={1}
                  max={255}
                  value={pingTtl}
                  onChange={(e) => setPingTtl(Number(e.target.value) || 128)}
                  className="w-16 h-7 px-2 rounded border font-mono-tabular"
                  style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                />
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={pingDf} onChange={(e) => setPingDf(e.target.checked)} className="accent-emerald-400" />
                <span>Don&apos;t Fragment (DF)</span>
              </label>
            </div>
            {pingResults.length > 0 && (
              <div className="space-y-1 font-mono-tabular text-[11px] max-h-52 overflow-y-auto pt-1">
                {pingResults.map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded bg-slate-900/50 border border-slate-800/80"
                  >
                    <span>
                      #{i + 1} → {r.resolvedIp || r.target} ({r.bytes}B, TTL={r.responderTtl ?? '—'})
                    </span>
                    <span className={r.alive ? 'text-emerald-400 font-semibold' : 'text-rose-400'}>
                      {r.alive ? formatRtt(r.rttMs) : r.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* HTTP(S) Timing Waterfall & TLS Inspector */}
          <div
            className="rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
                <Globe className="w-4 h-4 text-cyan-400" /> HTTP(S) Timing &amp; TLS Inspector
              </span>
              <button
                onClick={() => void handleRunHttp()}
                disabled={httpRunning}
                className="px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {httpRunning ? 'Inspecting…' : 'Probe URL'}
              </button>
            </div>
            <input
              value={httpUrl}
              onChange={(e) => setHttpUrl(e.target.value)}
              placeholder="https://github.com"
              className="w-full h-8 px-2.5 rounded-lg border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
            {httpResult && (
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between font-mono-tabular">
                  <span className={httpResult.ok ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                    {httpResult.statusCode ? `HTTP ${httpResult.statusCode} ${httpResult.statusMessage || ''}` : httpResult.error}
                  </span>
                  <span>
                    Total: <strong>{formatRtt(httpResult.totalMs)}</strong>
                  </span>
                </div>
                {/* Stacked Timing Bar */}
                <div className="h-3 w-full rounded-full overflow-hidden flex bg-slate-900">
                  {[
                    { v: httpResult.dnsMs, c: '#38bdf8' },
                    { v: httpResult.tcpMs, c: '#22d3a7' },
                    { v: httpResult.tlsMs, c: '#a78bfa' },
                    { v: httpResult.ttfbMs, c: '#f59e0b' },
                  ].map((seg, i) => (
                    <div
                      key={i}
                      style={{
                        width: `${httpResult.totalMs > 0 ? Math.max(2, (seg.v / httpResult.totalMs) * 100) : 0}%`,
                        backgroundColor: seg.c,
                      }}
                    />
                  ))}
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-[10.5px] font-mono-tabular text-center">
                  <div className="p-1.5 rounded bg-slate-900/50">
                    <div className="text-sky-400">DNS</div>
                    {formatRttShort(httpResult.dnsMs)}
                  </div>
                  <div className="p-1.5 rounded bg-slate-900/50">
                    <div className="text-emerald-400">TCP</div>
                    {formatRttShort(httpResult.tcpMs)}
                  </div>
                  <div className="p-1.5 rounded bg-slate-900/50">
                    <div className="text-violet-400">TLS</div>
                    {formatRttShort(httpResult.tlsMs)}
                  </div>
                  <div className="p-1.5 rounded bg-slate-900/50">
                    <div className="text-amber-400">TTFB</div>
                    {formatRttShort(httpResult.ttfbMs)}
                  </div>
                </div>
                {httpResult.tlsSubject && (
                  <div
                    className="p-2.5 rounded-lg border text-[11px] space-y-0.5 font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                  >
                    <div>
                      CN: <span className="text-violet-300">{httpResult.tlsSubject}</span> · Issuer: {httpResult.tlsIssuer}
                    </div>
                    <div>
                      Valid Until: {httpResult.tlsValidTo} ({' '}
                      <span className={(httpResult.tlsDaysRemaining ?? 99) < 14 ? 'text-rose-400' : 'text-emerald-400'}>
                        {httpResult.tlsDaysRemaining} days remaining
                      </span>
                      )
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Multi-Resolver DNS Benchmark */}
          <div
            className="xl:col-span-2 rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
                <Server className="w-4 h-4 text-indigo-400" /> Multi-Resolver DNS Latency Benchmark
              </span>
              <div className="flex items-center gap-2">
                <input
                  value={dnsDomain}
                  onChange={(e) => setDnsDomain(e.target.value)}
                  className="h-8 w-48 px-2.5 rounded-lg border text-xs font-mono-tabular"
                  style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                />
                <select
                  value={dnsType}
                  onChange={(e) => setDnsType(e.target.value as 'A' | 'AAAA' | 'TXT' | 'MX')}
                  className="h-8 px-2 rounded-lg border text-xs font-mono-tabular"
                  style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                >
                  <option value="A">A</option>
                  <option value="AAAA">AAAA</option>
                  <option value="TXT">TXT</option>
                  <option value="MX">MX</option>
                </select>
                <button
                  onClick={() => void handleRunDns()}
                  disabled={dnsRunning}
                  className="h-8 px-3.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {dnsRunning ? 'Racing Resolvers…' : 'Run Benchmark'}
                </button>
              </div>
            </div>

            {dnsResults.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {dnsResults.map((d, i) => (
                  <div
                    key={d.serverIp}
                    className="p-3 rounded-xl border font-mono-tabular text-xs"
                    style={{
                      backgroundColor: 'var(--orb-surface)',
                      borderColor: i === 0 && d.ok ? 'rgba(34,211,167,0.45)' : 'var(--orb-border)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-sans font-semibold text-xs">{d.serverName}</span>
                      <span className={d.ok ? 'text-emerald-400 font-semibold' : 'text-rose-400'}>
                        {d.ok ? formatRtt(d.rttMs) : 'FAIL'}
                      </span>
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--orb-text-dim)' }}>
                      {d.serverIp}
                    </div>
                    <div className="text-[10.5px] mt-1.5 truncate text-cyan-300">{d.ok ? d.answers.join(', ') : d.error}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

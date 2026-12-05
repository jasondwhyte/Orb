import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpDown,
  Download,
  Pin,
  Radar,
  Route,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import type { HostRecord, NetworkGroup, ProbeSample } from '@shared/types';
import { compareIpAddresses, formatRttShort, statusColor } from '../utils/format';
import { DeviceIcon } from '../components/DeviceIcon';

const SCOPE_COLORS = ['#22d3a7', '#38bdf8', '#a78bfa', '#f59e0b', '#fb7185', '#34d399'];

const LatencyStrip: React.FC<{ samples: ProbeSample[]; status: HostRecord['status']; lastRtt: number | null }> = ({
  samples,
  status,
  lastRtt,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 132;
    const h = 26;
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const slice = samples.slice(-52);
    if (slice.length === 0) return;

    const rtts = slice.map((s) => s.rttMs).filter((v): v is number => v !== null);
    const maxV = Math.max(15, ...(rtts.length ? rtts : [15])) * 1.15;
    const col = statusColor(status, lastRtt);

    slice.forEach((s, i) => {
      if (!s.ok) {
        const x = (i / Math.max(1, slice.length - 1)) * w;
        ctx.fillStyle = 'rgba(244, 63, 94, 0.55)';
        ctx.fillRect(Math.max(0, x - 1), 2, 2, h - 4);
      }
    });

    ctx.beginPath();
    let started = false;
    slice.forEach((s, i) => {
      if (s.rttMs === null) {
        started = false;
        return;
      }
      const x = (i / Math.max(1, slice.length - 1)) * w;
      const y = h - 3 - (s.rttMs / maxV) * (h - 6);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }, [samples, status, lastRtt]);

  return <canvas ref={ref} className="w-[132px] h-[26px] rounded" style={{ backgroundColor: 'var(--orb-bg)' }} />;
};

interface PulseMatrixViewProps {
  networks: NetworkGroup[];
  hosts: HostRecord[];
  selectedNetworkId: string | null;
  selectedHostId: string | null;
  compareHostIds: string[];
  onSelectHost: (id: string) => void;
  onToggleCompare: (id: string) => void;
  onClearCompare: () => void;
  onTraceHost: (ip: string, sourceIp?: string) => void;
}

type SortKey = 'ip' | 'name' | 'last' | 'avg' | 'p95' | 'jitter' | 'loss' | 'uptime';

export const PulseMatrixView: React.FC<PulseMatrixViewProps> = ({
  networks,
  hosts,
  selectedNetworkId,
  selectedHostId,
  compareHostIds,
  onSelectHost,
  onToggleCompare,
  onClearCompare,
  onTraceHost,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'degraded' | 'offline'>('all');
  const [sortBy, setSortBy] = useState<SortKey>('ip');
  const [sortAsc, setSortAsc] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const netMap = useMemo(() => new Map(networks.map((n) => [n.id, n])), [networks]);

  const filteredHosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = hosts.filter((h) => {
      if (selectedNetworkId && h.networkId !== selectedNetworkId) return false;
      if (statusFilter !== 'all' && h.status !== statusFilter) return false;
      if (q) {
        const hay = [h.ip, ...(h.ipv6Addresses ?? []), h.alias, h.hostname, h.mac, h.vendor, h.probe.mode, ...h.tags]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = sortAsc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === 'ip') return compareIpAddresses(a.ip, b.ip) * dir;
      if (sortBy === 'name') return (a.alias || a.hostname || a.ip).localeCompare(b.alias || b.hostname || b.ip) * dir;
      if (sortBy === 'last') return ((a.stats.lastRttMs ?? 99999) - (b.stats.lastRttMs ?? 99999)) * dir;
      if (sortBy === 'avg') return ((a.stats.avgRttMs ?? 99999) - (b.stats.avgRttMs ?? 99999)) * dir;
      if (sortBy === 'p95') return ((a.stats.p95RttMs ?? 99999) - (b.stats.p95RttMs ?? 99999)) * dir;
      if (sortBy === 'jitter') return ((a.stats.jitterMs ?? 99999) - (b.stats.jitterMs ?? 99999)) * dir;
      if (sortBy === 'loss') return (a.stats.lossPct - b.stats.lossPct) * dir;
      return (a.stats.uptimePct - b.stats.uptimePct) * dir;
    });
  }, [hosts, selectedNetworkId, statusFilter, search, sortBy, sortAsc]);

  // Default oscilloscope targets: pinned/compared hosts or top 3 active hosts
  const scopeHosts = useMemo(() => {
    if (compareHostIds.length > 0) {
      return compareHostIds.map((id) => hosts.find((h) => h.id === id)).filter((h): h is HostRecord => Boolean(h));
    }
    const pinned = filteredHosts.filter((h) => h.pinned);
    return (pinned.length > 0 ? pinned : filteredHosts).slice(0, 4);
  }, [compareHostIds, hosts, filteredHosts]);

  // Draw Multi-Host Synchronized Oscilloscope
  useEffect(() => {
    const canvas = scopeCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = 152;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const windowLen = 70;
    let maxRtt = 20;
    for (const host of scopeHosts) {
      for (const s of host.recentSamples.slice(-windowLen)) {
        if (s.rttMs !== null && s.rttMs > maxRtt) maxRtt = s.rttMs;
      }
    }
    maxRtt *= 1.18;

    scopeHosts.forEach((host, hIdx) => {
      const col = SCOPE_COLORS[hIdx % SCOPE_COLORS.length];
      const slice = host.recentSamples.slice(-windowLen);
      if (slice.length === 0) return;

      const offset = windowLen - slice.length;
      ctx.beginPath();
      let started = false;
      slice.forEach((s, i) => {
        const x = ((offset + i) / (windowLen - 1)) * w;
        if (!s.ok || s.rttMs === null) {
          started = false;
          ctx.fillStyle = `${col}66`;
          ctx.fillRect(x - 1, h - 10, 2, 10);
          return;
        }
        const y = h - 10 - (s.rttMs / maxRtt) * (h - 24);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    });

    // Crosshair scrub line
    if (hoverIdx !== null) {
      const cx = (hoverIdx / (windowLen - 1)) * w;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.font = '10px "Cascadia Code", Consolas, monospace';
    ctx.fillText(`${Math.round(maxRtt)} ms`, 8, 13);
    ctx.fillText(`${Math.round(maxRtt / 2)} ms`, 8, h / 2 - 2);
    ctx.fillText('0 ms', 8, h - 4);
  }, [scopeHosts, hoverIdx]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortAsc((a) => !a);
    else {
      setSortBy(key);
      setSortAsc(key === 'ip' || key === 'name');
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-4 gap-3.5">
      {/* Multi-Host Correlated Oscilloscope Panel */}
      <div
        className="shrink-0 rounded-2xl border p-3.5"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold tracking-wide uppercase">Synchronized Multi-Network Oscilloscope</span>
            <span className="text-[11px]" style={{ color: 'var(--orb-text-dim)' }}>
              {compareHostIds.length > 0 ? 'Custom comparison' : 'Auto-pinned hosts'} — click any host&apos;s waveform icon below to overlay
            </span>
          </div>
          {compareHostIds.length > 0 && (
            <button
              onClick={onClearCompare}
              className="text-[11px] px-2 py-0.5 rounded border hover:border-rose-400/50 text-slate-400 hover:text-rose-300 cursor-pointer"
              style={{ borderColor: 'var(--orb-border)' }}
            >
              Reset Scope
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2 mb-2">
          {scopeHosts.map((h, i) => {
            const col = SCOPE_COLORS[i % SCOPE_COLORS.length];
            const slice = h.recentSamples.slice(-70);
            const offset = 70 - slice.length;
            const scrubbed =
              hoverIdx !== null && hoverIdx >= offset && hoverIdx - offset < slice.length
                ? slice[hoverIdx - offset]
                : null;
            return (
              <div
                key={h.id}
                onClick={() => onSelectHost(h.id)}
                className="flex items-center gap-2 px-2.5 py-1 rounded-lg border text-[11px] font-mono-tabular cursor-pointer"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: `${col}55` }}
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: col }} />
                <span className="font-sans font-medium">{h.alias || h.hostname || h.ip}</span>
                <span style={{ color: col }}>
                  {scrubbed ? (scrubbed.ok ? formatRttShort(scrubbed.rttMs) : 'LOSS') : formatRttShort(h.stats.lastRttMs)}
                </span>
                <span style={{ color: 'var(--orb-text-dim)' }}>J:{formatRttShort(h.stats.jitterMs)}</span>
                {compareHostIds.includes(h.id) && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCompare(h.id);
                    }}
                    className="hover:text-rose-400 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <canvas
          ref={scopeCanvasRef}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
            setHoverIdx(Math.round(frac * 69));
          }}
          onMouseLeave={() => setHoverIdx(null)}
          className="w-full h-[152px] rounded-xl border cursor-crosshair"
          style={{ backgroundColor: 'var(--orb-bg)', borderColor: 'var(--orb-border)' }}
        />
      </div>

      {/* Filter Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-2 px-2.5 h-8 rounded-lg border w-64"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search IP, alias, MAC, vendor, tag…"
              className="w-full bg-transparent text-xs outline-none placeholder:text-slate-500"
            />
          </div>

          <div className="flex items-center gap-1 p-0.5 rounded-lg border" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
            {(['all', 'online', 'degraded', 'offline'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className="px-2.5 py-1 rounded-md text-[11px] capitalize cursor-pointer"
                style={{
                  backgroundColor: statusFilter === s ? 'var(--orb-surface-2)' : 'transparent',
                  color: statusFilter === s ? 'var(--orb-accent)' : 'var(--orb-text-muted)',
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--orb-text-muted)' }}>
            Showing {filteredHosts.length} host{filteredHosts.length === 1 ? '' : 's'}
          </span>
          <button
            onClick={() => void window.orb.exportReport({ format: 'csv', networkId: selectedNetworkId || undefined })}
            className="h-8 px-2.5 rounded-lg border text-[11px] flex items-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" /> Export CSV
          </button>
        </div>
      </div>

      {/* High-Density Telemetry Table */}
      <div
        className="flex-1 min-h-0 rounded-2xl border overflow-hidden flex flex-col"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="overflow-auto flex-1">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--orb-surface)' }}>
              <tr className="border-b text-[10.5px] uppercase tracking-wider" style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-dim)' }}>
                <th className="py-2.5 px-3 font-semibold">
                  <button onClick={() => toggleSort('name')} className="flex items-center gap-1 cursor-pointer">
                    Host / Device <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold">
                  <button onClick={() => toggleSort('ip')} className="flex items-center gap-1 cursor-pointer">
                    IP / Network <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold">Probe</th>
                <th className="py-2.5 px-2.5 font-semibold">Live Waveform</th>
                <th className="py-2.5 px-2.5 font-semibold text-right">
                  <button onClick={() => toggleSort('last')} className="inline-flex items-center gap-1 cursor-pointer">
                    Last <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold text-right">
                  <button onClick={() => toggleSort('avg')} className="inline-flex items-center gap-1 cursor-pointer">
                    Avg / P95 <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold text-right">
                  <button onClick={() => toggleSort('jitter')} className="inline-flex items-center gap-1 cursor-pointer">
                    Jitter <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold text-right">
                  <button onClick={() => toggleSort('loss')} className="inline-flex items-center gap-1 cursor-pointer">
                    Loss <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2.5 font-semibold">Ports</th>
                <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredHosts.map((h) => {
                const net = netMap.get(h.networkId);
                const col = statusColor(h.status, h.stats.lastRttMs);
                const selected = selectedHostId === h.id;
                const compared = compareHostIds.includes(h.id);
                const openPorts = h.ports.filter((p) => p.open);

                return (
                  <tr
                    key={h.id}
                    onClick={() => onSelectHost(h.id)}
                    className="border-b transition-colors cursor-pointer"
                    style={{
                      borderColor: 'var(--orb-border)',
                      backgroundColor: selected ? 'var(--orb-surface-2)' : 'transparent',
                    }}
                  >
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: col, boxShadow: `0 0 8px ${col}88` }}
                        />
                        <span style={{ color: 'var(--orb-text-muted)' }}>
                          <DeviceIcon deviceClass={h.deviceClass} className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="font-medium truncate flex items-center gap-1.5 max-w-[200px]">
                            <span className="truncate">{h.alias || h.hostname || h.ip}</span>
                            {h.pinned && <Pin className="w-3 h-3 text-sky-400 shrink-0" />}
                            {h.trusted ? (
                              <ShieldCheck className="w-3 h-3 text-emerald-500/70 shrink-0" />
                            ) : (
                              <ShieldAlert className="w-3 h-3 text-indigo-400 shrink-0" />
                            )}
                          </div>
                          <div className="text-[10.5px] truncate max-w-[210px]" style={{ color: 'var(--orb-text-dim)' }}>
                            {[h.vendor, h.mac].filter(Boolean).join(' · ') || h.osGuess || '—'}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-2 px-2.5">
                      <div className="font-mono-tabular text-xs">{h.ip}</div>
                      {net && (
                        <div className="text-[10px] flex items-center gap-1 mt-0.5" style={{ color: net.color }}>
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: net.color }} />
                          <span className="truncate max-w-[130px]">{net.name}</span>
                        </div>
                      )}
                    </td>

                    <td className="py-2 px-2.5">
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono-tabular uppercase border"
                        style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}
                      >
                        {h.probe.mode === 'tcp' ? `TCP:${h.probe.tcpPort || 443}` : h.probe.mode}
                      </span>
                    </td>

                    <td className="py-2 px-2.5">
                      <LatencyStrip samples={h.recentSamples} status={h.status} lastRtt={h.stats.lastRttMs} />
                    </td>

                    <td className="py-2 px-2.5 text-right font-mono-tabular font-semibold whitespace-nowrap" style={{ color: col }}>
                      {h.status === 'offline' ? 'DOWN' : formatRttShort(h.stats.lastRttMs)}
                    </td>

                    <td className="py-2 px-2.5 text-right font-mono-tabular whitespace-nowrap" style={{ color: 'var(--orb-text-muted)' }}>
                      {formatRttShort(h.stats.avgRttMs)}
                      <span className="opacity-55"> / {formatRttShort(h.stats.p95RttMs)}</span>
                    </td>

                    <td className="py-2 px-2.5 text-right font-mono-tabular text-sky-400 whitespace-nowrap">
                      {formatRttShort(h.stats.jitterMs)}
                    </td>

                    <td className="py-2 px-2.5 text-right font-mono-tabular whitespace-nowrap">
                      <span className={h.stats.lossPct > 0 ? 'text-rose-400 font-semibold' : 'text-emerald-400'}>
                        {h.stats.lossPct}%
                      </span>
                    </td>

                    <td className="py-2 px-2.5">
                      <div className="flex flex-wrap gap-1 max-w-[130px]">
                        {openPorts.slice(0, 4).map((p) => (
                          <span key={p.port} className="px-1 py-0.5 rounded text-[9.5px] font-mono-tabular bg-cyan-500/15 text-cyan-300">
                            {p.port}
                          </span>
                        ))}
                        {openPorts.length > 4 && (
                          <span className="text-[9.5px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
                            +{openPorts.length - 4}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => onToggleCompare(h.id)}
                          title="Overlay on Oscilloscope"
                          className="p-1.5 rounded hover:bg-slate-500/20 cursor-pointer"
                          style={{ color: compared ? '#a5b4fc' : 'var(--orb-text-dim)' }}
                        >
                          <Activity className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void window.orb.pingHostNow(h.id)}
                          title="Ping Now"
                          className="p-1.5 rounded hover:bg-slate-500/20 text-emerald-400/80 hover:text-emerald-300 cursor-pointer"
                        >
                          <Zap className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => onTraceHost(h.ip, h.probe.sourceIp)}
                          title="Continuous MTR Traceroute"
                          className="p-1.5 rounded hover:bg-slate-500/20 text-cyan-400/80 hover:text-cyan-300 cursor-pointer"
                        >
                          <Route className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void window.orb.deepScanHost(h.id)}
                          title="Deep Port & TLS Scan"
                          className="p-1.5 rounded hover:bg-slate-500/20 text-amber-400/80 hover:text-amber-300 cursor-pointer"
                        >
                          <Radar className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

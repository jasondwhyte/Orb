import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BellOff,
  Check,
  Copy,
  FolderOpen,
  Globe,
  Monitor,
  Pin,
  Power,
  Radar,
  Route,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { DeviceClass, HostRecord, HourlyRollup, NetworkAdapterInfo, NetworkGroup, ProbeMode, ProbeSample } from '@shared/types';
import { formatUptime, summarizeRollups } from '@shared/rollups';
import { isHostSilenced } from '@shared/alerting';
import { deviceClassLabel, formatRelativeTime, formatRtt, statusColor } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';

/** 0 = live; 1/6/24 h use raw samples; 7 and 30 days use hourly summaries. */
const HISTORY_WINDOWS = [0, 1, 6, 24, 168, 720] as const;
type HistoryWindow = (typeof HISTORY_WINDOWS)[number];
type ChartPoint = ProbeSample & { lossPct?: number };

interface HostInspectorProps {
  host: HostRecord | null;
  network?: NetworkGroup;
  adapters: NetworkAdapterInfo[];
  onClose: () => void;
  onTrace: (ip: string, sourceIp?: string) => void;
  onCompareToggle: (hostId: string) => void;
  isCompared: boolean;
  /** Global "degraded above" latency, shown as the default for this host's threshold. */
  defaultSlowMs?: number;
}

const SNOOZE_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: '1 hour', ms: 3600_000 },
  { label: '8 hours', ms: 8 * 3600_000 },
  { label: '24 hours', ms: 24 * 3600_000 },
  { label: '7 days', ms: 7 * 24 * 3600_000 },
];

function formatSnoozeEnd(t: number): string {
  const d = new Date(t);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

const DEVICE_CLASSES: DeviceClass[] = [
  'router',
  'switch',
  'server',
  'windows',
  'apple',
  'linux',
  'mobile',
  'iot',
  'printer',
  'camera',
  'media',
  'nas',
  'vm',
  'vpn',
  'cloud',
  'unknown',
];

export const HostInspector: React.FC<HostInspectorProps> = ({
  host,
  network,
  adapters,
  onClose,
  onTrace,
  onCompareToggle,
  isCompared,
  defaultSlowMs,
}) => {
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [alias, setAlias] = useState('');
  const [notes, setNotes] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [deviceClass, setDeviceClass] = useState<DeviceClass>('unknown');
  const [scanningPorts, setScanningPorts] = useState(false);
  const [wolStatus, setWolStatus] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [historyHours, setHistoryHours] = useState<HistoryWindow>(0);
  const [dbHistory, setDbHistory] = useState<ProbeSample[]>([]);
  const [rollups, setRollups] = useState<HourlyRollup[] | null>(null);
  const [probeOpen, setProbeOpen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!host) return;
    setAlias(host.alias || '');
    setNotes(host.notes || '');
    setTagsInput(host.tags.join(', '));
    setDeviceClass(host.deviceClass);
    setWolStatus(null);
    // Reset the edit fields only when a different host is opened; live updates must not overwrite typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host?.id]);

  const hostId = host?.id;
  useEffect(() => {
    setDbHistory([]);
    setRollups(null);
    if (!hostId || historyHours === 0) return;
    let cancelled = false;
    if (historyHours >= 168) {
      void window.orb.getHostRollups(hostId, historyHours / 24).then((r) => {
        if (!cancelled) setRollups(r);
      });
    } else {
      void window.orb.getHostHistory(hostId, historyHours).then((r) => {
        if (!cancelled) setDbHistory(r);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [hostId, historyHours]);

  const rollupSummary = useMemo(() => summarizeRollups(rollups ?? []), [rollups]);
  const samples: ChartPoint[] = useMemo(() => {
    if (historyHours === 0) return host?.recentSamples || [];
    if (historyHours < 168) return dbHistory;
    return (rollups ?? []).map((r) => ({
      t: r.t,
      ok: r.ok > 0,
      rttMs: r.avgRttMs,
      status: r.ok === r.sent ? 'Success' : 'Loss',
      mode: host?.probe.mode ?? 'icmp',
      lossPct: r.sent > 0 ? (r.sent - r.ok) / r.sent : 0,
    }));
  }, [historyHours, host?.recentSamples, host?.probe.mode, dbHistory, rollups]);

  // Render HiDPI precision oscilloscope waveform for this host
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !host) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = 112;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle horizontal guide lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const gy = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    if (samples.length === 0) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.font = '11px "Segoe UI", sans-serif';
      ctx.fillText('Awaiting telemetry samples…', 12, h / 2);
      return;
    }

    const rtts = samples.map((s) => s.rttMs).filter((v): v is number => v !== null);
    const maxV = Math.max(10, ...(rtts.length ? rtts : [10])) * 1.22;

    // Packet-loss vertical red markers (hourly points shade by how much of the hour was lost)
    const barW = Math.max(1, Math.min(3, w / samples.length));
    samples.forEach((s, i) => {
      const loss = s.lossPct ?? (s.ok ? 0 : 1);
      // In hourly views, a stray lost probe (<1% of the hour) isn't worth a marker.
      if (loss > 0 && (s.lossPct === undefined || loss >= 0.01)) {
        const x = (i / Math.max(1, samples.length - 1)) * w;
        ctx.fillStyle = `rgba(244, 63, 94, ${(0.12 + 0.28 * loss).toFixed(2)})`;
        ctx.fillRect(Math.max(0, x - barW / 2), 0, barW, h);
      }
    });

    // Draw connected RTT path
    const strokeCol = statusColor(host.status, host.stats.lastRttMs);
    ctx.beginPath();
    let started = false;
    samples.forEach((s, i) => {
      if (s.rttMs === null) {
        started = false;
        return;
      }
      const x = (i / Math.max(1, samples.length - 1)) * w;
      const y = h - 8 - (s.rttMs / maxV) * (h - 20);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Soft area fill under last contiguous segment
    if (rtts.length >= 2) {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, `${strokeCol}38`);
      grad.addColorStop(1, `${strokeCol}02`);
      ctx.fillStyle = grad;
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fill();
    }

    // Max scale label
    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.font = '10px "Cascadia Code", Consolas, monospace';
    ctx.fillText(`${Math.round(maxV)}ms`, 6, 12);
    ctx.fillText('0ms', 6, h - 4);
  }, [host, samples]);

  if (!host) return null;

  const copyText = (key: string, val: string) => {
    void navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1300);
  };

  const saveMetadata = () => {
    void window.orb.updateHost(host.id, {
      alias: alias.trim() || undefined,
      notes: notes.trim() || undefined,
      deviceClass,
      tags: tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    });
  };

  const handleDeepScan = async () => {
    setScanningPorts(true);
    try {
      await window.orb.deepScanHost(host.id);
    } finally {
      setScanningPorts(false);
    }
  };

  const handleWol = async () => {
    if (!host.mac) return;
    const res = await window.orb.sendWol(host.mac, network?.broadcastIp);
    setWolStatus(res.ok ? 'Magic Packet dispatched!' : res.error || 'Failed');
    setTimeout(() => setWolStatus(null), 3000);
  };

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  const col = statusColor(host.status, host.stats.lastRttMs);

  return (
    <aside
      className="w-[420px] shrink-0 border-l flex flex-col h-full overflow-hidden shadow-2xl"
      style={{
        backgroundColor: 'var(--orb-panel)',
        borderColor: 'var(--orb-border-strong)',
      }}
    >
      {/* Header */}
      <div className="p-4 border-b flex items-start justify-between gap-2" style={{ borderColor: 'var(--orb-border)' }}>
        <div className="flex items-start gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: `${col}18`,
              borderColor: `${col}45`,
              color: col,
            }}
          >
            <DeviceIcon deviceClass={host.deviceClass} className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold truncate">{host.alias || host.hostname || host.ip}</h3>
              <span
                className="px-1.5 py-0.5 rounded text-[9.5px] font-mono-tabular font-semibold uppercase"
                style={{ backgroundColor: `${col}22`, color: col }}
              >
                {host.status}
              </span>
              {isHostSilenced(host) && (
                <span
                  className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold flex items-center gap-1 bg-amber-500/15 text-amber-300"
                  title="No alerts or notifications for this host"
                >
                  <BellOff className="w-3 h-3" />
                  {host.muted ? 'Muted' : `Snoozed until ${formatSnoozeEnd(host.mutedUntil!)}`}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5 text-xs font-mono-tabular" style={{ color: 'var(--orb-text-muted)' }}>
              <span>{host.ip}</span>
              <button
                onClick={() => copyText('ip', host.ip)}
                className="p-0.5 rounded hover:bg-slate-500/20 cursor-pointer"
                title="Copy IP"
              >
                {copiedKey === 'ip' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
              {network && (
                <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: `${network.color}20`, color: network.color }}>
                  {network.name}
                </span>
              )}
            </div>
          </div>
        </div>
        <button onClick={onClose} className="p-1 rounded hover:bg-slate-500/20 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Quick Flag Bar */}
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => void window.orb.pingHostNow(host.id)}
            className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 hover:border-emerald-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <Zap className="w-3.5 h-3.5 text-emerald-400" /> Ping Now
          </button>
          <button
            onClick={() => onTrace(host.ip, host.probe.sourceIp)}
            className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <Route className="w-3.5 h-3.5 text-cyan-400" /> Trace Path
          </button>
          <button
            onClick={() => onCompareToggle(host.id)}
            className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: isCompared ? 'rgba(129, 140, 248, 0.18)' : 'var(--orb-surface)',
              borderColor: isCompared ? 'rgba(129, 140, 248, 0.5)' : 'var(--orb-border)',
              color: isCompared ? '#a5b4fc' : 'var(--orb-text)',
            }}
          >
            <Activity className="w-3.5 h-3.5" /> {isCompared ? 'In Scope' : 'Oscilloscope'}
          </button>
          <button
            onClick={() => void window.orb.updateHost(host.id, { pinned: !host.pinned })}
            className="px-2 py-1.5 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer"
            style={{
              backgroundColor: host.pinned ? 'rgba(56,189,248,0.16)' : 'var(--orb-surface)',
              borderColor: host.pinned ? 'rgba(56,189,248,0.45)' : 'var(--orb-border)',
              color: host.pinned ? '#38bdf8' : 'var(--orb-text-muted)',
            }}
            title="Pin to Mini-HUD"
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void window.orb.updateHost(host.id, { trusted: !host.trusted })}
            className="px-2 py-1.5 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer"
            style={{
              backgroundColor: host.trusted ? 'rgba(34,211,167,0.16)' : 'var(--orb-surface)',
              borderColor: host.trusted ? 'rgba(34,211,167,0.45)' : 'var(--orb-border)',
              color: host.trusted ? '#22d3a7' : 'var(--orb-text-muted)',
            }}
            title={host.trusted ? 'Trusted device' : 'Mark as trusted'}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
          </button>
          <div className="relative">
            <button
              onClick={() => setSnoozeOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={snoozeOpen}
              className="px-2 py-1.5 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer"
              style={{
                backgroundColor: isHostSilenced(host) ? 'rgba(245,158,11,0.16)' : 'var(--orb-surface)',
                borderColor: isHostSilenced(host) ? 'rgba(245,158,11,0.45)' : 'var(--orb-border)',
                color: isHostSilenced(host) ? '#f59e0b' : 'var(--orb-text-muted)',
              }}
              title={isHostSilenced(host) ? 'Alerts silenced for this host' : 'Snooze or mute alerts for this host'}
            >
              <BellOff className="w-3.5 h-3.5" />
            </button>
            {snoozeOpen && (
              <div
                role="menu"
                className="absolute z-20 mt-1 left-0 w-44 rounded-lg border shadow-xl py-1 text-[11px]"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border-strong)' }}
                onMouseLeave={() => setSnoozeOpen(false)}
              >
                {isHostSilenced(host) && (
                  <button
                    role="menuitem"
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer text-emerald-400"
                    onClick={() => {
                      void window.orb.updateHost(host.id, { muted: false, mutedUntil: null });
                      setSnoozeOpen(false);
                    }}
                  >
                    Turn alerts back on
                  </button>
                )}
                {SNOOZE_OPTIONS.map((o) => (
                  <button
                    key={o.label}
                    role="menuitem"
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer"
                    onClick={() => {
                      void window.orb.updateHost(host.id, { muted: false, mutedUntil: Date.now() + o.ms });
                      setSnoozeOpen(false);
                    }}
                  >
                    Snooze {o.label}
                  </button>
                ))}
                <button
                  role="menuitem"
                  className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer text-amber-300"
                  onClick={() => {
                    void window.orb.updateHost(host.id, { muted: true, mutedUntil: null });
                    setSnoozeOpen(false);
                  }}
                >
                  Mute until I turn it back on
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Live Telemetry Waveform */}
        <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--orb-text-muted)' }}>
              Latency Telemetry ({host.probe.mode.toUpperCase()})
            </span>
            <div className="flex items-center gap-1">
              {HISTORY_WINDOWS.map((hrs) => (
                <button
                  key={hrs}
                  onClick={() => setHistoryHours(hrs)}
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono-tabular cursor-pointer"
                  style={{
                    backgroundColor: historyHours === hrs ? 'var(--orb-surface-2)' : 'transparent',
                    color: historyHours === hrs ? 'var(--orb-accent)' : 'var(--orb-text-dim)',
                  }}
                >
                  {hrs === 0 ? 'LIVE' : hrs >= 168 ? `${hrs / 24}D` : `${hrs}H`}
                </button>
              ))}
            </div>
          </div>

          <canvas ref={canvasRef} className="w-full h-28 rounded-lg" style={{ backgroundColor: 'var(--orb-bg)' }} />

          {historyHours >= 168 && rollups !== null && (
            <div className="mt-2 text-[11px] font-mono-tabular" style={{ color: 'var(--orb-text-muted)' }}>
              {rollupSummary.sent === 0 ? (
                'No hourly history yet. It builds up while Orb runs.'
              ) : (
                <>
                  Uptime{' '}
                  <span
                    className={
                      rollupSummary.uptimePct >= 99.9
                        ? 'text-emerald-400'
                        : rollupSummary.uptimePct >= 99
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }
                  >
                    {formatUptime(rollupSummary.uptimePct)}
                  </span>{' '}
                  over {historyHours / 24} days · {rollupSummary.sent.toLocaleString('en-US')} probes · avg{' '}
                  {formatRtt(rollupSummary.avgRttMs)}
                  {rollupSummary.hours < historyHours && ` · ${rollupSummary.hours} h recorded`}
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-4 gap-2 mt-2.5 text-center font-mono-tabular">
            <div className="rounded-lg p-1.5" style={{ backgroundColor: 'var(--orb-panel)' }}>
              <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                Last
              </div>
              <div className="text-xs font-semibold" style={{ color: col }}>
                {formatRtt(host.stats.lastRttMs)}
              </div>
            </div>
            <div className="rounded-lg p-1.5" style={{ backgroundColor: 'var(--orb-panel)' }}>
              <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                Avg / P95
              </div>
              <div className="text-xs font-semibold">
                {host.stats.avgRttMs ?? '—'}/{host.stats.p95RttMs ?? '—'}
              </div>
            </div>
            <div className="rounded-lg p-1.5" style={{ backgroundColor: 'var(--orb-panel)' }}>
              <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                Jitter
              </div>
              <div className="text-xs font-semibold text-sky-400">{formatRtt(host.stats.jitterMs)}</div>
            </div>
            <div className="rounded-lg p-1.5" style={{ backgroundColor: 'var(--orb-panel)' }}>
              <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                Loss
              </div>
              <div className={`text-xs font-semibold ${host.stats.lossPct > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                {host.stats.lossPct}%
              </div>
            </div>
          </div>
        </div>

        {/* Windows Native Quick Launchers */}
        <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}>
          <div className="text-[11px] font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--orb-text-muted)' }}>
            Windows Quick Actions
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              onClick={() => void window.orb.launchTool({ tool: 'https', target: host.ip })}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <Globe className="w-3.5 h-3.5 text-cyan-400" /> HTTPS
            </button>
            <button
              onClick={() => void window.orb.launchTool({ tool: 'http', target: host.ip })}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <Globe className="w-3.5 h-3.5 text-slate-400" /> HTTP
            </button>
            <button
              onClick={() => void window.orb.launchTool({ tool: 'ssh', target: host.ip })}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-emerald-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400" /> SSH
            </button>
            <button
              onClick={() => void window.orb.launchTool({ tool: 'rdp', target: host.ip })}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-indigo-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <Monitor className="w-3.5 h-3.5 text-indigo-400" /> RDP
            </button>
            <button
              onClick={() => void window.orb.launchTool({ tool: 'smb', target: host.ip })}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-amber-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> SMB
            </button>
            <button
              disabled={!host.mac}
              onClick={() => void handleWol()}
              className="py-1.5 px-2 rounded-lg border text-[11px] flex items-center justify-center gap-1.5 hover:border-emerald-400/50 cursor-pointer disabled:opacity-40"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              title={host.mac ? `Send Wake-on-LAN to ${host.mac}` : 'MAC required for Wake-on-LAN'}
            >
              <Power className="w-3.5 h-3.5 text-emerald-400" /> WoL
            </button>
          </div>
          {wolStatus && <div className="mt-2 text-[11px] text-emerald-400 font-mono-tabular">{wolStatus}</div>}
        </div>

        {/* Identity & Discovery Fingerprint */}
        <div
          className="rounded-xl border p-3 space-y-2 text-xs"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--orb-text-muted)' }}>
            Fingerprint & Identity
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
            <span style={{ color: 'var(--orb-text-dim)' }}>Hostname</span>
            <span className="font-mono-tabular truncate text-right">{host.hostname || '—'}</span>

            <span style={{ color: 'var(--orb-text-dim)' }}>MAC Address</span>
            <span className="font-mono-tabular text-right flex items-center justify-end gap-1">
              {host.mac || '—'}
              {host.mac && (
                <button onClick={() => copyText('mac', host.mac!)} className="p-0.5 hover:bg-slate-500/20 rounded cursor-pointer">
                  {copiedKey === 'mac' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
            </span>

            {host.ipv6Addresses && host.ipv6Addresses.length > 0 && (
              <>
                <span style={{ color: 'var(--orb-text-dim)' }}>IPv6</span>
                <span className="font-mono-tabular text-right flex flex-col items-end gap-0.5 min-w-0">
                  {host.ipv6Addresses.map((ip) => (
                    <span key={ip} className="flex items-center gap-1 max-w-full">
                      <span className="truncate" title={ip}>
                        {ip}
                      </span>
                      <button
                        onClick={() => copyText(`v6-${ip}`, ip)}
                        aria-label={`Copy ${ip}`}
                        className="p-0.5 hover:bg-slate-500/20 rounded cursor-pointer shrink-0"
                      >
                        {copiedKey === `v6-${ip}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </span>
                  ))}
                </span>
              </>
            )}

            <span style={{ color: 'var(--orb-text-dim)' }}>OUI Vendor</span>
            <span className="truncate text-right">{host.vendor || 'Unknown'}</span>

            <span style={{ color: 'var(--orb-text-dim)' }}>OS / TTL Guess</span>
            <span className="truncate text-right">
              {host.osGuess || (host.stats.lastResponderTtl ? `TTL ${host.stats.lastResponderTtl}` : '—')}
            </span>

            <span style={{ color: 'var(--orb-text-dim)' }}>Discovered Via</span>
            <span className="font-mono-tabular text-right uppercase text-[10px] text-cyan-400">{host.discoveredBy.join(' · ')}</span>

            <span style={{ color: 'var(--orb-text-dim)' }}>Last Seen</span>
            <span className="font-mono-tabular text-right">{formatRelativeTime(host.stats.lastSeenAt)}</span>
          </div>

          {host.stale && (
            <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
              Another device now uses {host.ip}. Monitoring is paused until this device&apos;s MAC shows up again.
            </div>
          )}

          {host.previousIps && host.previousIps.length > 0 && (
            <div className="p-2 rounded-lg border text-[11px]" style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}>
              Previously at: <span className="font-mono-tabular">{host.previousIps.join(', ')}</span>
            </div>
          )}

          {host.previousMacs && host.previousMacs.length > 0 && (
            <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
              Previous MAC(s): <span className="font-mono-tabular">{host.previousMacs.join(', ')}</span>
            </div>
          )}

          {host.ssdpInfo && (host.ssdpInfo.friendlyName || host.ssdpInfo.modelName) && (
            <div className="pt-1.5 border-t text-[11px]" style={{ borderColor: 'var(--orb-border)' }}>
              <span style={{ color: 'var(--orb-text-dim)' }}>UPnP/SSDP: </span>
              <span>{[host.ssdpInfo.friendlyName, host.ssdpInfo.manufacturer, host.ssdpInfo.modelName].filter(Boolean).join(' — ')}</span>
            </div>
          )}

          {host.tailscaleInfo && (
            <div className="pt-1.5 border-t text-[11px] flex items-center justify-between" style={{ borderColor: 'var(--orb-border)' }}>
              <span className="text-violet-400">Tailscale Mesh</span>
              <span className="font-mono-tabular">
                {host.tailscaleInfo.direct ? 'Direct P2P' : host.tailscaleInfo.relay ? `DERP (${host.tailscaleInfo.relay})` : 'Mesh'}
                {host.tailscaleInfo.exitNode ? ' · EXIT' : ''}
              </span>
            </div>
          )}

          {host.mdnsServices && host.mdnsServices.length > 0 && (
            <div className="pt-1.5 border-t" style={{ borderColor: 'var(--orb-border)' }}>
              <div className="text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                mDNS / Bonjour Services
              </div>
              <div className="flex flex-wrap gap-1">
                {host.mdnsServices.slice(0, 8).map((s) => (
                  <span key={s} className="px-1.5 py-0.5 rounded text-[10px] font-mono-tabular bg-indigo-500/15 text-indigo-300">
                    {s}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Open Ports, Banners & TLS Certificates */}
        <div
          className="rounded-xl border p-3 space-y-2"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--orb-text-muted)' }}>
              Open Ports & TLS ({host.ports.filter((p) => p.open).length})
            </span>
            <button
              onClick={() => void handleDeepScan()}
              disabled={scanningPorts}
              className="px-2 py-1 rounded-md border text-[10.5px] font-medium flex items-center gap-1 hover:border-cyan-400/50 cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <Radar className={`w-3 h-3 text-cyan-400 ${scanningPorts ? 'animate-spin' : ''}`} />
              {scanningPorts ? 'Scanning…' : 'Deep Scan'}
            </button>
          </div>

          {host.ports.filter((p) => p.open).length === 0 ? (
            <div className="text-[11px] py-2" style={{ color: 'var(--orb-text-dim)' }}>
              No open ports recorded yet. Run Deep Scan to inspect services, banners & TLS certs.
            </div>
          ) : (
            <div className="space-y-1.5">
              {host.ports
                .filter((p) => p.open)
                .map((p) => (
                  <div
                    key={p.port}
                    className="p-2 rounded-lg border text-[11px]"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono-tabular font-semibold text-emerald-400">
                        {p.port}/{p.protocol} <span className="text-slate-300 font-normal ml-1">{p.service}</span>
                      </span>
                      <span className="font-mono-tabular text-[10px]" style={{ color: 'var(--orb-text-dim)' }}>
                        {p.rttMs ? `${p.rttMs}ms` : ''}
                      </span>
                    </div>
                    {p.httpTitle && (
                      <div className="mt-0.5 text-slate-300 truncate">
                        HTTP {p.httpStatus}: {p.httpTitle}
                      </div>
                    )}
                    {p.httpServer && (
                      <div className="text-[10px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
                        Server: {p.httpServer}
                      </div>
                    )}
                    {p.banner && <div className="mt-0.5 text-[10px] font-mono-tabular text-cyan-300 truncate">{p.banner}</div>}
                    {p.tlsSubject && (
                      <div className="mt-1 flex items-center justify-between text-[10px] font-mono-tabular">
                        <span className="truncate text-violet-300">TLS: {p.tlsSubject}</span>
                        {p.tlsDaysRemaining !== undefined && (
                          <span className={p.tlsDaysRemaining < 14 ? 'text-rose-400 font-semibold' : 'text-emerald-400'}>
                            {p.tlsDaysRemaining}d left
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>

        {/* Per-Host Probe Engine Overrides */}
        <div className="rounded-xl border p-3" style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}>
          <button
            onClick={() => setProbeOpen((o) => !o)}
            className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider cursor-pointer"
            style={{ color: 'var(--orb-text-muted)' }}
          >
            <span>Monitor Probe Configuration ({host.probe.mode.toUpperCase()})</span>
            <span>{probeOpen ? '−' : '+'}</span>
          </button>

          {probeOpen && (
            <div className="mt-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    Mode
                  </label>
                  <select
                    value={host.probe.mode}
                    onChange={(e) => void window.orb.updateHost(host.id, { probe: { ...host.probe, mode: e.target.value as ProbeMode } })}
                    className="w-full h-8 px-2 rounded border text-xs uppercase"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  >
                    <option value="icmp">ICMP Echo</option>
                    <option value="tcp">TCP Connect</option>
                    <option value="http">HTTP / HTTPS</option>
                    <option value="dns">DNS Query</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    Interval (ms)
                  </label>
                  <input
                    type="number"
                    min={250}
                    max={60000}
                    step={250}
                    defaultValue={host.probe.intervalMs}
                    onBlur={(e) =>
                      void window.orb.updateHost(host.id, {
                        probe: { ...host.probe, intervalMs: Math.max(250, Number(e.target.value) || 3000) },
                      })
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
                <div className="col-span-2">
                  <label
                    className="block text-[10px] uppercase mb-1"
                    style={{ color: 'var(--orb-text-dim)' }}
                    title="Above this latency the host shows as degraded and the latency alert can fire. Empty uses the global setting."
                  >
                    Slow above (ms){defaultSlowMs ? ` · default ${defaultSlowMs}` : ''}
                  </label>
                  <input
                    key={`slow-${host.id}-${host.latencyThresholdMs ?? ''}`}
                    type="number"
                    min={1}
                    max={60000}
                    placeholder={defaultSlowMs ? String(defaultSlowMs) : 'Global default'}
                    defaultValue={host.latencyThresholdMs ?? ''}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      void window.orb.updateHost(host.id, { latencyThresholdMs: v === '' ? null : Math.max(1, Math.round(Number(v))) });
                    }}
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    Timeout ms
                  </label>
                  <input
                    type="number"
                    defaultValue={host.probe.timeoutMs}
                    onBlur={(e) =>
                      void window.orb.updateHost(host.id, {
                        probe: { ...host.probe, timeoutMs: Math.max(200, Number(e.target.value) || 1000) },
                      })
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    Payload B
                  </label>
                  <input
                    type="number"
                    defaultValue={host.probe.payloadSize}
                    onBlur={(e) =>
                      void window.orb.updateHost(host.id, {
                        probe: { ...host.probe, payloadSize: Math.max(0, Number(e.target.value) || 32) },
                      })
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    TTL
                  </label>
                  <input
                    type="number"
                    defaultValue={host.probe.ttl}
                    onBlur={(e) =>
                      void window.orb.updateHost(host.id, {
                        probe: { ...host.probe, ttl: Math.max(1, Math.min(255, Number(e.target.value) || 128)) },
                      })
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
              </div>

              {host.probe.mode === 'tcp' && (
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    TCP Port
                  </label>
                  <input
                    type="number"
                    defaultValue={host.probe.tcpPort || 443}
                    onBlur={(e) =>
                      void window.orb.updateHost(host.id, { probe: { ...host.probe, tcpPort: Number(e.target.value) || 443 } })
                    }
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
              )}

              {host.probe.mode === 'http' && (
                <div>
                  <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                    HTTP(S) URL
                  </label>
                  <input
                    defaultValue={host.probe.httpUrl || `https://${host.ip}`}
                    onBlur={(e) => void window.orb.updateHost(host.id, { probe: { ...host.probe, httpUrl: e.target.value } })}
                    className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                    style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                  />
                </div>
              )}

              <div>
                <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                  Bind Source Adapter IP
                </label>
                <select
                  value={host.probe.sourceIp || ''}
                  onChange={(e) => void window.orb.updateHost(host.id, { probe: { ...host.probe, sourceIp: e.target.value || undefined } })}
                  className="w-full h-8 px-2 rounded border text-xs"
                  style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
                >
                  <option value="">Automatic</option>
                  {activeIps.map((a) => (
                    <option key={a.ip} value={a.ip}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={host.probe.dontFragment}
                    onChange={(e) => void window.orb.updateHost(host.id, { probe: { ...host.probe, dontFragment: e.target.checked } })}
                    className="accent-emerald-400"
                  />
                  <span>Don&apos;t Fragment (DF)</span>
                </label>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={host.monitoringEnabled}
                    onChange={(e) => void window.orb.updateHost(host.id, { monitoringEnabled: e.target.checked })}
                    className="accent-emerald-400"
                  />
                  <span>Monitor Active</span>
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Custom Alias, Device Class, Tags & Notes */}
        <div
          className="rounded-xl border p-3 space-y-2.5 text-xs"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--orb-text-muted)' }}>
            Annotation & Classification
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Custom Alias
              </label>
              <input
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                onBlur={saveMetadata}
                placeholder="Friendly name"
                className="w-full h-8 px-2 rounded border text-xs"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Device Class
              </label>
              <select
                value={deviceClass}
                onChange={(e) => {
                  const next = e.target.value as DeviceClass;
                  setDeviceClass(next);
                  void window.orb.updateHost(host.id, { deviceClass: next });
                }}
                className="w-full h-8 px-2 rounded border text-xs"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                {DEVICE_CLASSES.map((dc) => (
                  <option key={dc} value={dc}>
                    {deviceClassLabel(dc)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Tags (comma separated)
            </label>
            <input
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              onBlur={saveMetadata}
              placeholder="infra, critical, rack-a"
              className="w-full h-8 px-2 rounded border text-xs"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Operator Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={saveMetadata}
              placeholder="Switch port, rack location, owner…"
              className="w-full p-2 rounded border text-xs resize-none"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            />
          </div>
        </div>

        {/* Danger Zone */}
        <div className="pt-1 flex justify-end">
          <button
            onClick={() => {
              void window.orb.deleteHost(host.id);
              onClose();
            }}
            className="px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-400 hover:bg-rose-500/15 text-[11px] flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Remove Host
          </button>
        </div>
      </div>
    </aside>
  );
};

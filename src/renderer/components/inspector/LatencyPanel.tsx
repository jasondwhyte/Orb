import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { HostRecord, HourlyRollup, ProbeSample } from '@shared/types';
import { formatUptime, summarizeRollups } from '@shared/rollups';
import { formatRtt, statusColor } from '../../utils/format';
import { sectionStyle } from './shared';

/** 0 = live; 1/6/24 h use raw samples; 7 and 30 days use hourly summaries. */
const HISTORY_WINDOWS = [0, 1, 6, 24, 168, 720] as const;
type HistoryWindow = (typeof HISTORY_WINDOWS)[number];
type ChartPoint = ProbeSample & { lossPct?: number };

function drawLatencyChart(canvas: HTMLCanvasElement, host: HostRecord, samples: ChartPoint[]) {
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
}

const StatTile: React.FC<{ label: string; children: React.ReactNode; className?: string; color?: string }> = ({
  label,
  children,
  className = '',
  color,
}) => (
  <div className="rounded-lg p-1.5" style={{ backgroundColor: 'var(--orb-panel)' }}>
    <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
      {label}
    </div>
    <div className={`text-xs font-semibold ${className}`} style={color ? { color } : undefined}>
      {children}
    </div>
  </div>
);

/** Latency chart with live / hourly / daily windows, the uptime line for long windows, and the stat tiles. */
export const LatencyPanel: React.FC<{ host: HostRecord }> = ({ host }) => {
  const [historyHours, setHistoryHours] = useState<HistoryWindow>(0);
  const [dbHistory, setDbHistory] = useState<ProbeSample[]>([]);
  const [rollups, setRollups] = useState<HourlyRollup[] | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const hostId = host.id;
  useEffect(() => {
    setDbHistory([]);
    setRollups(null);
    if (historyHours === 0) return;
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
    if (historyHours === 0) return host.recentSamples || [];
    if (historyHours < 168) return dbHistory;
    return (rollups ?? []).map((r) => ({
      t: r.t,
      ok: r.ok > 0,
      rttMs: r.avgRttMs,
      status: r.ok === r.sent ? 'Success' : 'Loss',
      mode: host.probe.mode,
      lossPct: r.sent > 0 ? (r.sent - r.ok) / r.sent : 0,
    }));
  }, [historyHours, host.recentSamples, host.probe.mode, dbHistory, rollups]);

  useEffect(() => {
    if (canvasRef.current) drawLatencyChart(canvasRef.current, host, samples);
  }, [host, samples]);

  const col = statusColor(host.status, host.stats.lastRttMs);

  return (
    <div className="rounded-xl border p-3" style={sectionStyle}>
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
                  rollupSummary.uptimePct >= 99.9 ? 'text-emerald-400' : rollupSummary.uptimePct >= 99 ? 'text-amber-400' : 'text-rose-400'
                }
              >
                {formatUptime(rollupSummary.uptimePct)}
              </span>{' '}
              over {historyHours / 24} days · {rollupSummary.sent.toLocaleString('en-US')} probes · avg {formatRtt(rollupSummary.avgRttMs)}
              {rollupSummary.hours < historyHours && ` · ${rollupSummary.hours} h recorded`}
            </>
          )}
        </div>
      )}

      <div className="grid grid-cols-4 gap-2 mt-2.5 text-center font-mono-tabular">
        <StatTile label="Last" color={col}>
          {formatRtt(host.stats.lastRttMs)}
        </StatTile>
        <StatTile label="Avg / P95">
          {host.stats.avgRttMs ?? '—'}/{host.stats.p95RttMs ?? '—'}
        </StatTile>
        <StatTile label="Jitter" className="text-sky-400">
          {formatRtt(host.stats.jitterMs)}
        </StatTile>
        <StatTile label="Loss" className={host.stats.lossPct > 0 ? 'text-rose-400' : 'text-emerald-400'}>
          {host.stats.lossPct}%
        </StatTile>
      </div>
    </div>
  );
};

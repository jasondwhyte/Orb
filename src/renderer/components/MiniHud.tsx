import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, X } from 'lucide-react';
import type { GlobalSummary, HostRecord } from '@shared/types';
import { formatBps, formatRttShort, statusColor } from '../utils/format';

export const MiniHud: React.FC = () => {
  const [summary, setSummary] = useState<GlobalSummary | null>(null);
  const [hosts, setHosts] = useState<HostRecord[]>([]);
  const [rttRing, setRttRing] = useState<number[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    document.body.classList.add('hud-mode');
    if (!window.orb) return;

    void window.orb.getBootstrap().then((st) => {
      setSummary(st.summary);
      setHosts(st.hosts);
      if (st.summary.avgRttMs !== null) setRttRing([st.summary.avgRttMs]);
    });

    const u1 = window.orb.onTelemetryTick((tick) => {
      setSummary(tick.summary);
      if (tick.summary.avgRttMs !== null) {
        setRttRing((prev) => [...prev.slice(-47), tick.summary.avgRttMs!]);
      }
      if (tick.hostUpdates.length > 0) {
        const map = new Map(tick.hostUpdates.map((u) => [u.id, u]));
        setHosts((prev) => prev.map((h) => (map.has(h.id) ? { ...h, status: map.get(h.id)!.status, stats: map.get(h.id)!.stats } : h)));
      }
    });

    const u2 = window.orb.onStateSync(({ state }) => {
      setSummary(state.summary);
      setHosts(state.hosts);
    });

    return () => {
      u1();
      u2();
      document.body.classList.remove('hud-mode');
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 324;
    const h = 36;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (rttRing.length < 2) return;
    const maxV = Math.max(25, ...rttRing) * 1.15;

    ctx.beginPath();
    rttRing.forEach((v, idx) => {
      const x = (idx / Math.max(1, rttRing.length - 1)) * w;
      const y = h - 4 - (v / maxV) * (h - 8);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#22d3a7';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(34, 211, 167, 0.28)');
    grad.addColorStop(1, 'rgba(34, 211, 167, 0.0)');
    ctx.fillStyle = grad;
    ctx.fill();
  }, [rttRing]);

  const topHosts = useMemo(() => {
    const pinned = hosts.filter((h) => h.pinned);
    const list = pinned.length >= 3 ? pinned : [...pinned, ...hosts.filter((h) => !h.pinned && h.status !== 'unknown')];
    return list.slice(0, 4);
  }, [hosts]);

  return (
    <div className="w-full h-full p-2 select-none">
      <div
        className="w-full h-full rounded-2xl border flex flex-col justify-between p-3 shadow-2xl"
        style={{
          background: 'linear-gradient(155deg, rgba(12, 16, 24, 0.94), rgba(7, 9, 13, 0.96))',
          borderColor: 'rgba(148, 163, 184, 0.22)',
          backdropFilter: 'blur(18px)',
        }}
      >
        {/* Drag Header */}
        <div className="app-drag flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{
                backgroundColor: (summary?.offlineHosts ?? 0) > 0 ? '#f43f5e' : '#22d3a7',
                boxShadow: '0 0 10px currentColor',
              }}
            />
            <span className="text-xs font-semibold tracking-wider text-slate-100">ORB HUD</span>
            <span className="text-[10px] font-mono-tabular text-slate-400">
              {summary ? `${summary.onlineHosts}/${summary.totalHosts} UP` : '—'}
            </span>
          </div>
          <div className="app-no-drag flex items-center gap-1">
            <button
              onClick={() => void window.orb.focusMainWindow()}
              className="p-1 rounded hover:bg-slate-700/60 text-slate-400 hover:text-cyan-300 cursor-pointer"
              title="Focus Observatory"
            >
              <ExternalLink className="w-3 h-3" />
            </button>
            <button
              onClick={() => void window.orb.toggleMiniHud()}
              className="p-1 rounded hover:bg-rose-500/40 text-slate-400 hover:text-white cursor-pointer"
              title="Close Mini-HUD"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Live RTT Sparkline + Throughput */}
        <div className="my-1.5">
          <div className="flex items-center justify-between text-[10px] font-mono-tabular text-slate-400 mb-1">
            <span>
              AVG RTT <strong className="text-emerald-300">{formatRttShort(summary?.avgRttMs)}</strong>
            </span>
            <span className="flex items-center gap-2">
              <span className="flex items-center gap-0.5 text-emerald-400">
                <ArrowDown className="w-2.5 h-2.5" />
                {formatBps(summary?.totalRxBps)}
              </span>
              <span className="flex items-center gap-0.5 text-sky-400">
                <ArrowUp className="w-2.5 h-2.5" />
                {formatBps(summary?.totalTxBps)}
              </span>
            </span>
          </div>
          <canvas ref={canvasRef} className="w-full h-9 rounded bg-slate-900/50 border border-slate-800/80" />
        </div>

        {/* Pinned Watchlist Hosts */}
        <div className="grid grid-cols-2 gap-1.5 app-no-drag">
          {topHosts.map((h) => (
            <button
              key={h.id}
              onClick={() => void window.orb.focusMainWindow(h.id)}
              className="flex items-center justify-between px-2 py-1 rounded-lg bg-slate-900/70 hover:bg-slate-800/90 border border-slate-800 text-[10.5px] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: statusColor(h.status, h.stats.lastRttMs) }} />
                <span className="truncate text-slate-200">{h.alias || h.hostname || h.ip}</span>
              </span>
              <span className="font-mono-tabular ml-1.5 shrink-0" style={{ color: statusColor(h.status, h.stats.lastRttMs) }}>
                {h.status === 'offline' ? 'DOWN' : formatRttShort(h.stats.lastRttMs)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

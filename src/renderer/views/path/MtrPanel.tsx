import React, { useId, useMemo, useState } from 'react';
import { Play, Route, Square } from 'lucide-react';
import type { NetworkAdapterInfo, TraceHopStats, TraceSessionState } from '@shared/types';
import { formatRttShort } from '../../utils/format';
import { cardStyle, FieldLabel, inputStyle, SourceAdapterSelect, type RunDiag } from './shared';

/** The hop whose average latency jumps most over the previous responding hop (at least 8 ms), if any. */
export function findBottleneckHop(hops: TraceHopStats[]): number | null {
  let worstHop: number | null = null;
  let maxJump = 8;
  let prevAvg = 0;
  for (const h of hops) {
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
}

interface MtrPanelProps {
  adapters: NetworkAdapterInfo[];
  traceState: TraceSessionState | null;
  sourceIp: string;
  onSourceIpChange: (ip: string) => void;
  runDiag: RunDiag;
}

/** Continuous MTR: the trace form and the live hop table with its latency waterfall. */
export const MtrPanel: React.FC<MtrPanelProps> = ({ adapters, traceState, sourceIp, onSourceIpChange, runDiag }) => {
  const ids = useId();
  const [target, setTarget] = useState(traceState?.target || '1.1.1.1');
  const [maxHops, setMaxHops] = useState(24);
  const [payload, setPayload] = useState(32);

  const bottleneckHop = useMemo(() => (traceState ? findBottleneckHop(traceState.hops) : null), [traceState]);
  const maxHopRtt = useMemo(() => {
    if (!traceState) return 50;
    return Math.max(20, ...traceState.hops.map((h) => h.worstRttMs ?? h.avgRttMs ?? 0));
  }, [traceState]);

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;
    void runDiag(async () => {
      await window.orb.startTrace({
        target: target.trim(),
        sourceIp: sourceIp || undefined,
        maxHops,
        payloadSize: payload,
        intervalMs: 1800,
      });
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3.5">
      <form onSubmit={handleStart} className="shrink-0 rounded-2xl border p-3.5 flex flex-wrap items-end gap-2.5" style={cardStyle}>
        <div className="flex-1 min-w-[200px]">
          <FieldLabel htmlFor={`${ids}-target`}>Destination IP or Hostname</FieldLabel>
          <input
            id={`${ids}-target`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="1.1.1.1, 2606:4700:4700::1111, github.com, or any LAN/VPN target"
            className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400"
            style={inputStyle}
          />
        </div>

        <div className="w-48">
          <FieldLabel htmlFor={`${ids}-source`}>Source Adapter</FieldLabel>
          <SourceAdapterSelect id={`${ids}-source`} adapters={adapters} value={sourceIp} onChange={onSourceIpChange} />
        </div>

        <div className="w-24">
          <FieldLabel htmlFor={`${ids}-hops`}>Max Hops</FieldLabel>
          <input
            id={`${ids}-hops`}
            type="number"
            min={4}
            max={48}
            value={maxHops}
            onChange={(e) => setMaxHops(Number(e.target.value) || 24)}
            className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
          />
        </div>

        <div className="w-24">
          <FieldLabel htmlFor={`${ids}-bytes`}>Bytes</FieldLabel>
          <input
            id={`${ids}-bytes`}
            type="number"
            min={0}
            max={1472}
            value={payload}
            onChange={(e) => setPayload(Number(e.target.value) || 32)}
            className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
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

      <div className="flex-1 min-h-0 rounded-2xl border overflow-hidden flex flex-col" style={cardStyle}>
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
                  {traceState.hops.map((h) => (
                    <HopRow key={h.hop} hop={h} isBottleneck={bottleneckHop === h.hop} maxHopRtt={maxHopRtt} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
            <Route className="w-10 h-10 text-cyan-400/70 mb-2" />
            <div className="text-sm font-semibold">Launch a Continuous MTR Path Trace</div>
            <p className="text-xs mt-1 max-w-md" style={{ color: 'var(--orb-text-muted)' }}>
              Uses parallel Win32 ICMP TTL probing to illuminate every router hop, detect ISP bottlenecks, and monitor live per-hop jitter
              &amp; packet loss.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

const HopRow: React.FC<{ hop: TraceHopStats; isBottleneck: boolean; maxHopRtt: number }> = ({ hop: h, isBottleneck, maxHopRtt }) => {
  const barPct = h.avgRttMs !== null ? Math.min(100, (h.avgRttMs / maxHopRtt) * 100) : 0;
  const worstPct = h.worstRttMs !== null ? Math.min(100, (h.worstRttMs / maxHopRtt) * 100) : 0;

  return (
    <tr
      className="border-b font-mono-tabular"
      style={{
        borderColor: 'var(--orb-border)',
        backgroundColor: isBottleneck ? 'rgba(245, 158, 11, 0.08)' : h.reached ? 'rgba(34, 211, 167, 0.06)' : 'transparent',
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
          {isBottleneck && <span className="px-1.5 py-0.2 rounded text-[9px] uppercase bg-amber-500/20 text-amber-300">Latency Jump</span>}
          {h.reached && <span className="px-1.5 py-0.2 rounded text-[9px] uppercase bg-emerald-500/20 text-emerald-300">Target</span>}
        </div>
        {h.hostname && (
          <div className="text-[10px] font-sans truncate max-w-md" style={{ color: 'var(--orb-text-dim)' }}>
            {h.hostname}
          </div>
        )}
      </td>
      <td className={`py-2 px-2 text-right font-semibold ${h.lossPct > 5 ? 'text-rose-400' : 'text-emerald-400'}`}>{h.lossPct}%</td>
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
            style={{ width: `${worstPct}%`, backgroundColor: isBottleneck ? '#f59e0b' : '#38bdf8' }}
          />
          <div
            className="absolute top-0.5 bottom-0.5 left-0 rounded-r"
            style={{ width: `${barPct}%`, backgroundColor: h.reached ? '#22d3a7' : isBottleneck ? '#f59e0b' : '#38bdf8' }}
          />
        </div>
      </td>
    </tr>
  );
};

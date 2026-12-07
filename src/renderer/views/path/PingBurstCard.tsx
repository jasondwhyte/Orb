import React, { useState } from 'react';
import { Zap } from 'lucide-react';
import type { NativePingResult } from '@shared/types';
import { formatRtt } from '../../utils/format';
import { cardStyle, inputStyle, useDiagRunner, type RunDiag } from './shared';

/** Fire a handful of pings with a chosen size, TTL and DF flag, and list each reply. */
export const PingBurstCard: React.FC<{ sourceIp: string; runDiag: RunDiag }> = ({ sourceIp, runDiag }) => {
  const [target, setTarget] = useState('1.1.1.1');
  const [count, setCount] = useState(6);
  const [size, setSize] = useState(64);
  const [ttl, setTtl] = useState(128);
  const [dontFragment, setDontFragment] = useState(false);
  const [results, setResults] = useState<NativePingResult[]>([]);
  const [running, run] = useDiagRunner(runDiag);

  const handleRun = () => {
    if (!target.trim()) return;
    void run(async () => {
      setResults(
        await window.orb.runAdhocPing({
          target: target.trim(),
          sourceIp: sourceIp || undefined,
          count,
          payloadSize: size,
          ttl,
          dontFragment,
        }),
      );
    });
  };

  return (
    <div className="rounded-2xl border p-4 space-y-3" style={cardStyle}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Zap className="w-4 h-4 text-emerald-400" /> Custom Win32 ICMP Burst
        </span>
        <button
          onClick={handleRun}
          disabled={running}
          className="px-3 py-1 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
        >
          {running ? 'Firing…' : 'Fire Burst'}
        </button>
      </div>
      <div className="grid grid-cols-4 gap-2 text-xs">
        <input
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder="IP or Host"
          aria-label="Ping target"
          className="col-span-2 h-8 px-2.5 rounded-lg border font-mono-tabular"
          style={inputStyle}
        />
        <input
          type="number"
          min={1}
          max={20}
          value={count}
          onChange={(e) => setCount(Number(e.target.value) || 4)}
          title="Packet Count"
          aria-label="Packet count"
          className="h-8 px-2 rounded-lg border font-mono-tabular"
          style={inputStyle}
        />
        <input
          type="number"
          min={0}
          max={65000}
          value={size}
          onChange={(e) => setSize(Number(e.target.value) || 32)}
          title="Payload Bytes"
          aria-label="Payload bytes"
          className="h-8 px-2 rounded-lg border font-mono-tabular"
          style={inputStyle}
        />
      </div>
      <div className="flex items-center gap-4 text-xs">
        <label className="flex items-center gap-1.5">
          <span style={{ color: 'var(--orb-text-dim)' }}>TTL:</span>
          <input
            type="number"
            min={1}
            max={255}
            value={ttl}
            onChange={(e) => setTtl(Number(e.target.value) || 128)}
            className="w-16 h-7 px-2 rounded border font-mono-tabular"
            style={inputStyle}
          />
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={dontFragment}
            onChange={(e) => setDontFragment(e.target.checked)}
            className="accent-emerald-400"
          />
          <span>Don&apos;t Fragment (DF)</span>
        </label>
      </div>
      {results.length > 0 && (
        <div className="space-y-1 font-mono-tabular text-[11px] max-h-52 overflow-y-auto pt-1">
          {results.map((r, i) => (
            <div key={i} className="flex items-center justify-between px-2.5 py-1.5 rounded bg-slate-900/50 border border-slate-800/80">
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
  );
};

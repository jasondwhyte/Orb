import React, { useId, useState } from 'react';
import { Gauge } from 'lucide-react';
import type { NetworkAdapterInfo, PathMtuResult } from '@shared/types';
import { formatRtt } from '../../utils/format';
import { cardStyle, FieldLabel, inputStyle, SourceAdapterSelect, useDiagRunner, type RunDiag } from './shared';

const ResultTile: React.FC<{ label: string; value: React.ReactNode; className: string }> = ({ label, value, className }) => (
  <div className="rounded-2xl border p-4" style={cardStyle}>
    <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--orb-text-dim)' }}>
      {label}
    </div>
    <div className={`text-2xl font-bold font-mono-tabular mt-1 ${className}`}>
      {value} <span className="text-xs font-normal text-slate-400">bytes</span>
    </div>
  </div>
);

interface MtuPanelProps {
  adapters: NetworkAdapterInfo[];
  sourceIp: string;
  onSourceIpChange: (ip: string) => void;
  runDiag: RunDiag;
}

/** Path MTU discovery: binary search with Don't Fragment pings, then the MTU, payload and MSS it implies. */
export const MtuPanel: React.FC<MtuPanelProps> = ({ adapters, sourceIp, onSourceIpChange, runDiag }) => {
  const ids = useId();
  const [target, setTarget] = useState('1.1.1.1');
  const [maxMtu, setMaxMtu] = useState(1500);
  const [result, setResult] = useState<PathMtuResult | null>(null);
  const [running, run] = useDiagRunner(runDiag);

  const handleRun = (e: React.FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;
    void run(async () => {
      setResult(await window.orb.runPathMtu({ target: target.trim(), sourceIp: sourceIp || undefined, maxMtu }));
    });
  };

  return (
    <div className="flex-1 overflow-y-auto space-y-4">
      <form onSubmit={handleRun} className="rounded-2xl border p-4 flex flex-wrap items-end gap-3" style={cardStyle}>
        <div className="flex-1 min-w-[220px]">
          <FieldLabel htmlFor={`${ids}-target`}>Target IP or Hostname</FieldLabel>
          <input
            id={`${ids}-target`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
          />
        </div>
        <div className="w-48">
          <FieldLabel htmlFor={`${ids}-source`}>Source Adapter</FieldLabel>
          <SourceAdapterSelect id={`${ids}-source`} adapters={adapters} value={sourceIp} onChange={onSourceIpChange} />
        </div>
        <div className="w-40">
          <FieldLabel htmlFor={`${ids}-max`}>Max MTU Ceiling</FieldLabel>
          <select
            id={`${ids}-max`}
            value={maxMtu}
            onChange={(e) => setMaxMtu(Number(e.target.value))}
            className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
          >
            <option value={1500}>1500 (Standard Ethernet)</option>
            <option value={1492}>1492 (PPPoE)</option>
            <option value={1420}>1420 (WireGuard / VPN)</option>
            <option value={9000}>9000 (Jumbo Frames)</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={running}
          className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          <Gauge className="w-4 h-4" /> {running ? 'Probing DF Binary Search…' : 'Discover Path MTU'}
        </button>
      </form>

      {result && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <ResultTile label="Discovered Path MTU" value={result.mtu ?? 'Failed'} className="text-emerald-400" />
            <ResultTile label="Max ICMP Payload (DF=1)" value={result.payloadSize ?? '—'} className="text-cyan-400" />
            <ResultTile label="Recommended TCP MSS" value={result.mss ?? '—'} className="text-indigo-400" />
          </div>

          <div className="rounded-2xl border p-4" style={cardStyle}>
            <div className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: 'var(--orb-text-muted)' }}>
              Binary Search DF-Flag Probe Steps ({result.steps.length})
            </div>
            <div className="space-y-1.5 font-mono-tabular text-xs">
              {result.steps.map((s, idx) => (
                <div key={idx} className="flex items-center justify-between px-3 py-2 rounded-lg border" style={inputStyle}>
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
  );
};

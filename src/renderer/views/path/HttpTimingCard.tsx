import React, { useState } from 'react';
import { Globe } from 'lucide-react';
import type { HttpTimingResult } from '@shared/types';
import { formatRtt, formatRttShort } from '../../utils/format';
import { cardStyle, inputStyle, useDiagRunner, type RunDiag } from './shared';

const PHASES: Array<{ key: 'dnsMs' | 'tcpMs' | 'tlsMs' | 'ttfbMs'; label: string; color: string; text: string }> = [
  { key: 'dnsMs', label: 'DNS', color: '#38bdf8', text: 'text-sky-400' },
  { key: 'tcpMs', label: 'TCP', color: '#22d3a7', text: 'text-emerald-400' },
  { key: 'tlsMs', label: 'TLS', color: '#a78bfa', text: 'text-violet-400' },
  { key: 'ttfbMs', label: 'TTFB', color: '#f59e0b', text: 'text-amber-400' },
];

/** Time one HTTP(S) request phase by phase, and show the server's certificate. */
export const HttpTimingCard: React.FC<{ runDiag: RunDiag }> = ({ runDiag }) => {
  const [url, setUrl] = useState('https://github.com');
  const [result, setResult] = useState<HttpTimingResult | null>(null);
  const [running, run] = useDiagRunner(runDiag);

  const handleRun = () => {
    if (!url.trim()) return;
    void run(async () => {
      setResult(await window.orb.runHttpProbe(url.trim(), 5000));
    });
  };

  return (
    <div className="rounded-2xl border p-4 space-y-3" style={cardStyle}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Globe className="w-4 h-4 text-cyan-400" /> HTTP(S) Timing &amp; TLS Inspector
        </span>
        <button
          onClick={handleRun}
          disabled={running}
          className="px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
        >
          {running ? 'Inspecting…' : 'Probe URL'}
        </button>
      </div>
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://github.com"
        aria-label="URL to probe"
        className="w-full h-8 px-2.5 rounded-lg border text-xs font-mono-tabular"
        style={inputStyle}
      />
      {result && (
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between font-mono-tabular">
            <span className={result.ok ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
              {result.statusCode ? `HTTP ${result.statusCode} ${result.statusMessage || ''}` : result.error}
            </span>
            <span>
              Total: <strong>{formatRtt(result.totalMs)}</strong>
            </span>
          </div>
          {/* Stacked timing bar */}
          <div className="h-3 w-full rounded-full overflow-hidden flex bg-slate-900">
            {PHASES.map((p) => (
              <div
                key={p.key}
                style={{
                  width: `${result.totalMs > 0 ? Math.max(2, (result[p.key] / result.totalMs) * 100) : 0}%`,
                  backgroundColor: p.color,
                }}
              />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1.5 text-[10.5px] font-mono-tabular text-center">
            {PHASES.map((p) => (
              <div key={p.key} className="p-1.5 rounded bg-slate-900/50">
                <div className={p.text}>{p.label}</div>
                {formatRttShort(result[p.key])}
              </div>
            ))}
          </div>
          {result.tlsSubject && (
            <div className="p-2.5 rounded-lg border text-[11px] space-y-0.5 font-mono-tabular" style={inputStyle}>
              <div>
                CN: <span className="text-violet-300">{result.tlsSubject}</span> · Issuer: {result.tlsIssuer}
              </div>
              <div>
                Valid Until: {result.tlsValidTo} ({' '}
                <span className={(result.tlsDaysRemaining ?? 99) < 14 ? 'text-rose-400' : 'text-emerald-400'}>
                  {result.tlsDaysRemaining} days remaining
                </span>
                )
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

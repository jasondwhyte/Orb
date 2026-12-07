import React, { useState } from 'react';
import { Server } from 'lucide-react';
import type { DnsBenchmarkEntry } from '@shared/types';
import { formatRtt } from '../../utils/format';
import { cardStyle, inputStyle, useDiagRunner, type RunDiag } from './shared';

type RecordType = 'A' | 'AAAA' | 'TXT' | 'MX';
const RECORD_TYPES: RecordType[] = ['A', 'AAAA', 'TXT', 'MX'];

/** Race the same lookup against several public resolvers and the system one; fastest first. */
export const DnsBenchmarkCard: React.FC<{ runDiag: RunDiag; className?: string }> = ({ runDiag, className = '' }) => {
  const [domain, setDomain] = useState('cloudflare.com');
  const [type, setType] = useState<RecordType>('A');
  const [results, setResults] = useState<DnsBenchmarkEntry[]>([]);
  const [running, run] = useDiagRunner(runDiag);

  const handleRun = () => {
    void run(async () => {
      setResults(await window.orb.runDnsBenchmark(domain.trim() || 'cloudflare.com', type));
    });
  };

  return (
    <div className={`rounded-2xl border p-4 space-y-3 ${className}`} style={cardStyle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Server className="w-4 h-4 text-indigo-400" /> Multi-Resolver DNS Latency Benchmark
        </span>
        <div className="flex items-center gap-2">
          <input
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            aria-label="Domain to resolve"
            className="h-8 w-48 px-2.5 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
          />
          <select
            value={type}
            onChange={(e) => setType(e.target.value as RecordType)}
            aria-label="Record type"
            className="h-8 px-2 rounded-lg border text-xs font-mono-tabular"
            style={inputStyle}
          >
            {RECORD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <button
            onClick={handleRun}
            disabled={running}
            className="h-8 px-3.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {running ? 'Racing Resolvers…' : 'Run Benchmark'}
          </button>
        </div>
      </div>

      {results.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {results.map((d, i) => (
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
                <span className={d.ok ? 'text-emerald-400 font-semibold' : 'text-rose-400'}>{d.ok ? formatRtt(d.rttMs) : 'FAIL'}</span>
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
  );
};

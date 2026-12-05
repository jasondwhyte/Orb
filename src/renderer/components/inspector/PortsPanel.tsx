import React, { useState } from 'react';
import { Radar } from 'lucide-react';
import type { HostRecord } from '@shared/types';
import { fieldStyle, sectionStyle } from './shared';

/** Open ports with their banners, HTTP titles and TLS certificates, plus the Deep Scan button. */
export const PortsPanel: React.FC<{ host: HostRecord }> = ({ host }) => {
  const [scanning, setScanning] = useState(false);
  const openPorts = host.ports.filter((p) => p.open);

  const handleDeepScan = async () => {
    setScanning(true);
    try {
      await window.orb.deepScanHost(host.id);
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="rounded-xl border p-3 space-y-2" style={sectionStyle}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--orb-text-muted)' }}>
          Open Ports & TLS ({openPorts.length})
        </span>
        <button
          onClick={() => void handleDeepScan()}
          disabled={scanning}
          className="px-2 py-1 rounded-md border text-[10.5px] font-medium flex items-center gap-1 hover:border-cyan-400/50 cursor-pointer disabled:opacity-60"
          style={fieldStyle}
        >
          <Radar className={`w-3 h-3 text-cyan-400 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning…' : 'Deep Scan'}
        </button>
      </div>

      {openPorts.length === 0 ? (
        <div className="text-[11px] py-2" style={{ color: 'var(--orb-text-dim)' }}>
          No open ports recorded yet. Run Deep Scan to inspect services, banners & TLS certs.
        </div>
      ) : (
        <div className="space-y-1.5">
          {openPorts.map((p) => (
            <div key={p.port} className="p-2 rounded-lg border text-[11px]" style={fieldStyle}>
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
  );
};

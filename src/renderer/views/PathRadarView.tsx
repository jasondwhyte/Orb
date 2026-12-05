import React, { useCallback, useState } from 'react';
import { Activity, Gauge, Route } from 'lucide-react';
import type { NetworkAdapterInfo, TraceSessionState } from '@shared/types';
import { friendlyIpcError } from '@shared/validation';
import { DnsBenchmarkCard } from './path/DnsBenchmarkCard';
import { HttpTimingCard } from './path/HttpTimingCard';
import { MtrPanel } from './path/MtrPanel';
import { MtuPanel } from './path/MtuPanel';
import { PingBurstCard } from './path/PingBurstCard';
import { cardStyle, type RunDiag } from './path/shared';

interface PathRadarViewProps {
  adapters: NetworkAdapterInfo[];
  traceState: TraceSessionState | null;
}

type Tab = 'mtr' | 'mtu' | 'workbench';

const TABS = [
  { id: 'mtr', label: 'Continuous MTR', icon: Route },
  { id: 'mtu', label: 'Path MTU Discovery', icon: Gauge },
  { id: 'workbench', label: 'Multi-Probe Workbench', icon: Activity },
] as const;

/**
 * Path Radar. Every tab stays mounted and is only hidden, so what you typed and the last results survive switching tabs.
 * The source adapter choice and the error banner are shared by all tools.
 */
export const PathRadarView: React.FC<PathRadarViewProps> = ({ adapters, traceState }) => {
  const [tab, setTab] = useState<Tab>('mtr');
  const [sourceIp, setSourceIp] = useState('');
  const [diagError, setDiagError] = useState<string | null>(null);

  const runDiag: RunDiag = useCallback(async (fn) => {
    setDiagError(null);
    try {
      await fn();
    } catch (err) {
      setDiagError(friendlyIpcError(err));
    }
  }, []);

  const shown = (id: Tab) => (tab === id ? 'contents' : 'hidden');

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Header + Mode Tabs */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold flex items-center gap-2">
            <Route className="w-5 h-5 text-cyan-400" />
            Path Radar &amp; Deep Network Diagnostics
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
            Live Win32 parallel MTR traceroute, Path MTU binary discovery, HTTP(S)/TLS timing waterfall &amp; DNS resolver benchmark.
          </p>
        </div>

        <div role="tablist" aria-label="Path Radar tools" className="flex items-center gap-1 p-1 rounded-xl border" style={cardStyle}>
          {TABS.map((t) => {
            const Icon = t.icon;
            const selected = tab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(t.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: selected ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
                  color: selected ? '#38bdf8' : 'var(--orb-text-muted)',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {diagError && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-3"
          style={{ borderColor: 'rgba(248, 113, 113, 0.4)', backgroundColor: 'rgba(248, 113, 113, 0.08)', color: '#fca5a5' }}
        >
          <span>{diagError}</span>
          <button type="button" className="cursor-pointer opacity-80 hover:opacity-100" onClick={() => setDiagError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className={shown('mtr')}>
        <MtrPanel adapters={adapters} traceState={traceState} sourceIp={sourceIp} onSourceIpChange={setSourceIp} runDiag={runDiag} />
      </div>

      <div className={shown('mtu')}>
        <MtuPanel adapters={adapters} sourceIp={sourceIp} onSourceIpChange={setSourceIp} runDiag={runDiag} />
      </div>

      <div className={shown('workbench')}>
        <div className="flex-1 overflow-y-auto grid grid-cols-1 xl:grid-cols-2 gap-4">
          <PingBurstCard sourceIp={sourceIp} runDiag={runDiag} />
          <HttpTimingCard runDiag={runDiag} />
          <DnsBenchmarkCard runDiag={runDiag} className="xl:col-span-2" />
        </div>
      </div>
    </div>
  );
};

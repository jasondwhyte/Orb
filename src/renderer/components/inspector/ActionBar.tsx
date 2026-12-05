import React from 'react';
import { Activity, Pin, Route, ShieldCheck, Zap } from 'lucide-react';
import type { HostRecord } from '@shared/types';
import { AlertSnoozeMenu } from './AlertSnoozeMenu';

const toggleStyle = (on: boolean, rgb: string, hex: string): React.CSSProperties => ({
  backgroundColor: on ? `rgba(${rgb},0.16)` : 'var(--orb-surface)',
  borderColor: on ? `rgba(${rgb},0.45)` : 'var(--orb-border)',
  color: on ? hex : 'var(--orb-text-muted)',
});

interface ActionBarProps {
  host: HostRecord;
  isCompared: boolean;
  onTrace: (ip: string, sourceIp?: string) => void;
  onCompareToggle: (hostId: string) => void;
}

/** Ping, trace, compare, pin, trust and snooze: the row of buttons at the top of the inspector. */
export const ActionBar: React.FC<ActionBarProps> = ({ host, isCompared, onTrace, onCompareToggle }) => (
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
      style={toggleStyle(!!host.pinned, '56,189,248', '#38bdf8')}
      title="Pin to Mini-HUD"
    >
      <Pin className="w-3.5 h-3.5" />
    </button>
    <button
      onClick={() => void window.orb.updateHost(host.id, { trusted: !host.trusted })}
      className="px-2 py-1.5 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer"
      style={toggleStyle(!!host.trusted, '34,211,167', '#22d3a7')}
      title={host.trusted ? 'Trusted device' : 'Mark as trusted'}
    >
      <ShieldCheck className="w-3.5 h-3.5" />
    </button>
    <AlertSnoozeMenu host={host} />
  </div>
);

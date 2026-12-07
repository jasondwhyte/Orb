import React, { useState } from 'react';
import { BellOff } from 'lucide-react';
import type { HostRecord } from '@shared/types';
import { isHostSilenced } from '@shared/alerting';

const SNOOZE_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: '1 hour', ms: 3600_000 },
  { label: '8 hours', ms: 8 * 3600_000 },
  { label: '24 hours', ms: 24 * 3600_000 },
  { label: '7 days', ms: 7 * 24 * 3600_000 },
];

export function formatSnoozeEnd(t: number): string {
  const d = new Date(t);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** "Muted" or "Snoozed until …" chip for the inspector header; renders nothing while alerts are on. */
export const SilencedChip: React.FC<{ host: HostRecord }> = ({ host }) =>
  isHostSilenced(host) ? (
    <span
      className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold flex items-center gap-1 bg-amber-500/15 text-amber-300"
      title="No alerts or notifications for this host"
    >
      <BellOff className="w-3 h-3" />
      {host.muted ? 'Muted' : `Snoozed until ${formatSnoozeEnd(host.mutedUntil!)}`}
    </span>
  ) : null;

/** Bell button that snoozes alerts for a while, mutes them, or turns them back on. */
export const AlertSnoozeMenu: React.FC<{ host: HostRecord }> = ({ host }) => {
  const [open, setOpen] = useState(false);
  const silenced = isHostSilenced(host);

  const apply = (patch: { muted: boolean; mutedUntil: number | null }) => {
    void window.orb.updateHost(host.id, patch);
    setOpen(false);
  };

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="px-2 py-1.5 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer"
        style={{
          backgroundColor: silenced ? 'rgba(245,158,11,0.16)' : 'var(--orb-surface)',
          borderColor: silenced ? 'rgba(245,158,11,0.45)' : 'var(--orb-border)',
          color: silenced ? '#f59e0b' : 'var(--orb-text-muted)',
        }}
        title={silenced ? 'Alerts silenced for this host' : 'Snooze or mute alerts for this host'}
      >
        <BellOff className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute z-20 mt-1 left-0 w-44 rounded-lg border shadow-xl py-1 text-[11px]"
          style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border-strong)' }}
          onMouseLeave={() => setOpen(false)}
        >
          {silenced && (
            <button
              role="menuitem"
              className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer text-emerald-400"
              onClick={() => apply({ muted: false, mutedUntil: null })}
            >
              Turn alerts back on
            </button>
          )}
          {SNOOZE_OPTIONS.map((o) => (
            <button
              key={o.label}
              role="menuitem"
              className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer"
              onClick={() => apply({ muted: false, mutedUntil: Date.now() + o.ms })}
            >
              Snooze {o.label}
            </button>
          ))}
          <button
            role="menuitem"
            className="w-full text-left px-3 py-1.5 hover:bg-slate-500/15 cursor-pointer text-amber-300"
            onClick={() => apply({ muted: true, mutedUntil: null })}
          >
            Mute until I turn it back on
          </button>
        </div>
      )}
    </div>
  );
};

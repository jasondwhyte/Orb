import React from 'react';
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, X } from 'lucide-react';
import type { ToastItem } from '../store/useOrbStore';

export const ToastStack: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  onFocusHost: (hostId: string) => void;
  inspectorOpen?: boolean;
}> = ({ toasts, onDismiss, onFocusHost, inspectorOpen }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 z-50 flex flex-col gap-2 w-80 pointer-events-none transition-all"
      style={{ right: inspectorOpen ? '436px' : '16px' }}
    >
      {toasts.slice(0, 2).map(({ id, event }) => {
        const icon =
          event.severity === 'critical' ? (
            <OctagonAlert className="w-4 h-4 text-rose-400 shrink-0" />
          ) : event.severity === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          ) : event.severity === 'recovery' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-sky-400 shrink-0" />
          );

        const borderColor =
          event.severity === 'critical'
            ? 'rgba(244,63,94,0.45)'
            : event.severity === 'warning'
              ? 'rgba(245,158,11,0.45)'
              : event.severity === 'recovery'
                ? 'rgba(34,211,167,0.45)'
                : 'rgba(56,189,248,0.45)';

        return (
          <div
            key={id}
            onClick={() => event.hostId && onFocusHost(event.hostId)}
            className="pointer-events-auto rounded-xl border p-3 shadow-2xl flex items-start gap-2.5 cursor-pointer transition-transform hover:-translate-y-0.5"
            style={{
              backgroundColor: 'var(--orb-panel)',
              borderColor,
            }}
          >
            {icon}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold truncate">{event.title}</div>
              <div className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--orb-text-muted)' }}>
                {event.detail}
              </div>
            </div>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDismiss(id);
              }}
              className="p-0.5 rounded hover:bg-slate-500/20 cursor-pointer"
              style={{ color: 'var(--orb-text-dim)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

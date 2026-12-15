import React from 'react';
import { Trash2, X } from 'lucide-react';
import type { HostRecord, NetworkAdapterInfo, NetworkGroup } from '@shared/types';
import { statusColor } from '../utils/format';
import { DeviceIcon } from './DeviceIcon';
import { ActionBar } from './inspector/ActionBar';
import { SilencedChip } from './inspector/AlertSnoozeMenu';
import { AnnotationPanel } from './inspector/AnnotationPanel';
import { IdentityPanel } from './inspector/IdentityPanel';
import { LatencyPanel } from './inspector/LatencyPanel';
import { PortsPanel } from './inspector/PortsPanel';
import { ProbeConfigPanel } from './inspector/ProbeConfigPanel';
import { QuickActions } from './inspector/QuickActions';
import { CopyIcon, useCopyFeedback } from './inspector/shared';

interface HostInspectorProps {
  host: HostRecord | null;
  network?: NetworkGroup;
  adapters: NetworkAdapterInfo[];
  onClose: () => void;
  onTrace: (ip: string, sourceIp?: string) => void;
  onCompareToggle: (hostId: string) => void;
  isCompared: boolean;
  /** Global "degraded above" latency, shown as the default for this host's threshold. */
  defaultSlowMs?: number;
}

/** Side panel for one device. Each section lives in ./inspector; panels with their own state are keyed by host. */
export const HostInspector: React.FC<HostInspectorProps> = ({
  host,
  network,
  adapters,
  onClose,
  onTrace,
  onCompareToggle,
  isCompared,
  defaultSlowMs,
}) => {
  const { copiedKey, copy } = useCopyFeedback();
  if (!host) return null;

  const col = statusColor(host.status, host.stats.lastRttMs);

  return (
    <aside
      className="w-[420px] shrink-0 border-l flex flex-col h-full overflow-hidden shadow-2xl"
      style={{
        backgroundColor: 'var(--orb-panel)',
        borderColor: 'var(--orb-border-strong)',
      }}
    >
      {/* Header */}
      <div className="p-4 border-b flex items-start justify-between gap-2" style={{ borderColor: 'var(--orb-border)' }}>
        <div className="flex items-start gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: `${col}18`,
              borderColor: `${col}45`,
              color: col,
            }}
          >
            <DeviceIcon deviceClass={host.deviceClass} className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold truncate">{host.alias || host.hostname || host.ip}</h3>
              <span
                className="px-1.5 py-0.5 rounded text-[9.5px] font-mono-tabular font-semibold uppercase"
                style={{ backgroundColor: `${col}22`, color: col }}
              >
                {host.status}
              </span>
              <SilencedChip host={host} />
            </div>
            <div className="flex items-center gap-2 mt-0.5 text-xs font-mono-tabular" style={{ color: 'var(--orb-text-muted)' }}>
              <span>{host.ip}</span>
              <button onClick={() => copy('ip', host.ip)} className="p-0.5 rounded hover:bg-slate-500/20 cursor-pointer" title="Copy IP">
                <CopyIcon copied={copiedKey === 'ip'} />
              </button>
              {network && (
                <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: `${network.color}20`, color: network.color }}>
                  {network.name}
                </span>
              )}
            </div>
          </div>
        </div>
        <button onClick={onClose} aria-label="Close inspector" className="p-1 rounded hover:bg-slate-500/20 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <ActionBar host={host} isCompared={isCompared} onTrace={onTrace} onCompareToggle={onCompareToggle} />
        <LatencyPanel host={host} />
        <QuickActions key={`actions-${host.id}`} host={host} broadcastIp={network?.broadcastIp} />
        <IdentityPanel host={host} network={network} />
        <PortsPanel key={`ports-${host.id}`} host={host} network={network} />
        <ProbeConfigPanel host={host} adapters={adapters} defaultSlowMs={defaultSlowMs} />
        <AnnotationPanel key={`notes-${host.id}`} host={host} />

        {/* Danger Zone */}
        <div className="pt-1 flex justify-end">
          <button
            onClick={() => {
              void window.orb.deleteHost(host.id);
              onClose();
            }}
            className="px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-400 hover:bg-rose-500/15 text-[11px] flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Remove Host
          </button>
        </div>
      </div>
    </aside>
  );
};

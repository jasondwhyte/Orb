import React from 'react';
import {
  Activity,
  Bell,
  Compass,
  Globe,
  Layers,
  Plus,
  Radar,
  RefreshCw,
  Square,
  Route,
  Settings,
  Shield,
  Sliders,
  Wifi,
} from 'lucide-react';
import type { HostRecord, NetworkGroup, ViewId } from '@shared/types';

interface SidebarProps {
  activeView: ViewId;
  onSelectView: (v: ViewId) => void;
  networks: NetworkGroup[];
  hosts: HostRecord[];
  selectedNetworkId: string | null;
  onSelectNetwork: (id: string | null) => void;
  onScanNetwork: (id: string) => void;
  onOpenAddNetwork: () => void;
  onOpenAddHost: () => void;
  unackAlerts: number;
}

const NAV_ITEMS: Array<{ id: ViewId; label: string; keyHint: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'radar', label: 'Orbital Radar', keyHint: '1', icon: Radar },
  { id: 'matrix', label: 'Pulse Matrix', keyHint: '2', icon: Activity },
  { id: 'discovery', label: 'Discovery Lab', keyHint: '3', icon: Compass },
  { id: 'path', label: 'Path Radar', keyHint: '4', icon: Route },
  { id: 'events', label: 'Events & Diff', keyHint: '5', icon: Bell },
  { id: 'settings', label: 'Engine Options', keyHint: '6', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onSelectView,
  networks,
  hosts,
  selectedNetworkId,
  onSelectNetwork,
  onScanNetwork,
  onOpenAddNetwork,
  onOpenAddHost,
  unackAlerts,
}) => {
  const countByNet = (netId: string) => {
    let total = 0;
    let online = 0;
    let offline = 0;
    for (const h of hosts) {
      if (h.networkId !== netId) continue;
      total++;
      if (h.status === 'online' || h.status === 'degraded') online++;
      else if (h.status === 'offline') offline++;
    }
    return { total, online, offline };
  };

  return (
    <aside
      className="w-60 shrink-0 border-r flex flex-col justify-between select-none overflow-hidden"
      style={{
        backgroundColor: 'var(--orb-panel)',
        borderColor: 'var(--orb-border)',
      }}
    >
      <div className="flex flex-col min-h-0 flex-1">
        {/* Primary Navigation */}
        <div className="p-2.5 space-y-0.5">
          <div
            className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-widest"
            style={{ color: 'var(--orb-text-dim)' }}
          >
            Observatory
          </div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectView(item.id)}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer"
                style={{
                  backgroundColor: active ? 'rgba(34, 211, 167, 0.12)' : 'transparent',
                  color: active ? 'var(--orb-accent)' : 'var(--orb-text-muted)',
                  border: active ? '1px solid rgba(34, 211, 167, 0.28)' : '1px solid transparent',
                }}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                <span className="flex items-center gap-1.5">
                  {item.id === 'events' && unackAlerts > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono-tabular bg-rose-500/20 text-rose-400 border border-rose-500/30">
                      {unackAlerts}
                    </span>
                  )}
                  <span
                    className="text-[10px] font-mono-tabular opacity-45"
                    style={{ color: 'var(--orb-text-dim)' }}
                  >
                    {item.keyHint}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="mx-3 border-t" style={{ borderColor: 'var(--orb-border)' }} />

        {/* Multi-Network Orbit Selector */}
        <div className="p-2.5 flex flex-col min-h-0 flex-1">
          <div className="flex items-center justify-between px-2 pb-2">
            <span
              className="text-[10px] font-semibold uppercase tracking-widest"
              style={{ color: 'var(--orb-text-dim)' }}
            >
              Networks ({networks.length})
            </span>
            <button
              onClick={onOpenAddNetwork}
              title="Add custom subnet, VLAN, or watchlist"
              className="p-1 rounded hover:bg-slate-500/20 transition-colors cursor-pointer"
              style={{ color: 'var(--orb-text-muted)' }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1 overflow-y-auto pr-0.5 flex-1">
            {/* All Networks scope */}
            <button
              onClick={() => onSelectNetwork(null)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer"
              style={{
                backgroundColor: selectedNetworkId === null ? 'var(--orb-surface-2)' : 'transparent',
                color: selectedNetworkId === null ? 'var(--orb-text)' : 'var(--orb-text-muted)',
              }}
            >
              <span className="flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-cyan-400" />
                <span className="font-medium">All Networks</span>
              </span>
              <span className="font-mono-tabular text-[11px] opacity-80">{hosts.length}</span>
            </button>

            {networks.map((net) => {
              const counts = countByNet(net.id);
              const selected = selectedNetworkId === net.id;
              const KindIcon =
                net.kind === 'vpn' ? Shield : net.kind === 'wan' ? Globe : net.kind === 'virtual' ? Sliders : Wifi;

              return (
                <div
                  key={net.id}
                  onClick={() => onSelectNetwork(net.id)}
                  className="group relative rounded-lg px-2.5 py-2 transition-all cursor-pointer border"
                  style={{
                    backgroundColor: selected ? 'var(--orb-surface-2)' : 'transparent',
                    borderColor: selected ? 'var(--orb-border-strong)' : 'transparent',
                  }}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: net.color,
                          boxShadow: `0 0 8px ${net.color}88`,
                        }}
                      />
                      <KindIcon className="w-3 h-3 shrink-0 opacity-70" />
                      <span className="text-xs font-medium truncate" title={net.name}>
                        {net.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (net.scanStatus === 'scanning') void window.orb.cancelScan(net.id);
                          else onScanNetwork(net.id);
                        }}
                        title={net.scanStatus === 'scanning' ? `Stop sweeping ${net.name} (${net.scanProgress}%)` : `Sweep ${net.name}`}
                        aria-label={net.scanStatus === 'scanning' ? `Stop sweeping ${net.name}` : `Sweep ${net.name}`}
                        className={`p-1 rounded group-hover:opacity-100 hover:bg-slate-500/20 transition-all cursor-pointer ${
                          net.scanStatus === 'scanning' ? 'opacity-100' : 'opacity-0'
                        }`}
                      >
                        {net.scanStatus === 'scanning' ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin text-indigo-400 group-hover:hidden" />
                            <Square className="w-3 h-3 text-rose-400 hidden group-hover:block" />
                          </>
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                      </button>
                      <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--orb-text-muted)' }}>
                        <span className="text-emerald-400">{counts.online}</span>/{counts.total}
                      </span>
                    </div>
                  </div>

                  <div className="mt-1 flex items-center justify-between text-[10px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
                    <span className="truncate">{net.cidr}</span>
                    {counts.offline > 0 && <span className="text-rose-400">{counts.offline} down</span>}
                  </div>

                  {net.scanStatus === 'scanning' && (
                    <div className="mt-1.5 h-1 w-full rounded-full overflow-hidden bg-slate-800">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${Math.max(8, net.scanProgress)}%`, backgroundColor: net.color }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom quick add buttons */}
      <div className="p-2.5 border-t grid grid-cols-2 gap-1.5" style={{ borderColor: 'var(--orb-border)' }}>
        <button
          onClick={onOpenAddHost}
          className="h-8 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors hover:border-emerald-400/50 cursor-pointer"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          <Plus className="w-3.5 h-3.5 text-emerald-400" />
          <span>Monitor</span>
        </button>
        <button
          onClick={onOpenAddNetwork}
          className="h-8 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors hover:border-cyan-400/50 cursor-pointer"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          <Plus className="w-3.5 h-3.5 text-cyan-400" />
          <span>Network</span>
        </button>
      </div>
    </aside>
  );
};

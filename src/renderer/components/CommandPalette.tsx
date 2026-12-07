import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Camera,
  Compass,
  Download,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  Radar,
  Route,
  Search,
  Settings,
  Terminal,
} from 'lucide-react';
import type { HostRecord, NetworkGroup, ViewId } from '@shared/types';
import { formatRttShort, statusColor } from '../utils/format';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  hosts: HostRecord[];
  networks: NetworkGroup[];
  paused: boolean;
  onSelectHost: (id: string) => void;
  onSelectView: (v: ViewId) => void;
  onSelectNetwork: (id: string | null) => void;
  onScanNetwork: (id: string) => void;
  onScanAll: () => void;
  onTogglePause: () => void;
  onToggleHud: () => void;
  onOpenAddNetwork: () => void;
  onOpenAddHost: () => void;
  onTraceTarget: (target: string) => void;
  onQuickSnapshot: () => void;
  onExportHtml: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  badge?: string;
  badgeColor?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  hosts,
  networks,
  paused,
  onSelectHost,
  onSelectView,
  onSelectNetwork,
  onScanNetwork,
  onScanAll,
  onTogglePause,
  onToggleHud,
  onOpenAddNetwork,
  onOpenAddHost,
  onTraceTarget,
  onQuickSnapshot,
  onExportHtml,
}) => {
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    const actions: PaletteItem[] = [
      {
        id: 'act-sweep',
        group: 'Actions',
        label: 'Sweep All Active Networks',
        sub: 'Run ARP + ICMP + mDNS + SSDP discovery across all networks',
        icon: <Radar className="w-4 h-4 text-emerald-400" />,
        run: onScanAll,
      },
      {
        id: 'act-pause',
        group: 'Actions',
        label: paused ? 'Resume Continuous Monitoring' : 'Pause Continuous Monitoring',
        sub: 'Toggle live probe scheduler',
        icon: paused ? <Play className="w-4 h-4 text-emerald-400" /> : <Pause className="w-4 h-4 text-amber-400" />,
        run: onTogglePause,
      },
      {
        id: 'act-hud',
        group: 'Actions',
        label: 'Toggle Floating Always-on-Top Mini-HUD',
        sub: 'Compact desktop telemetry widget',
        icon: <PictureInPicture2 className="w-4 h-4 text-sky-400" />,
        run: onToggleHud,
      },
      {
        id: 'act-add-host',
        group: 'Actions',
        label: 'Add Custom Monitor Target',
        sub: 'Create ICMP, TCP, HTTP(S), or DNS monitor',
        icon: <Plus className="w-4 h-4 text-emerald-400" />,
        run: onOpenAddHost,
      },
      {
        id: 'act-add-net',
        group: 'Actions',
        label: 'Add Custom Network / Subnet',
        sub: 'Monitor additional CIDR block, VLAN, or watchlist',
        icon: <Plus className="w-4 h-4 text-cyan-400" />,
        run: onOpenAddNetwork,
      },
      {
        id: 'act-snap',
        group: 'Actions',
        label: 'Capture Network Baseline Snapshot',
        sub: 'Save current inventory & latency for future diff comparison',
        icon: <Camera className="w-4 h-4 text-indigo-400" />,
        run: onQuickSnapshot,
      },
      {
        id: 'act-export',
        group: 'Actions',
        label: 'Export Standalone HTML Diagnostic Report',
        sub: 'Save styled telemetry report to disk',
        icon: <Download className="w-4 h-4 text-cyan-400" />,
        run: onExportHtml,
      },
      {
        id: 'v-radar',
        group: 'Views',
        label: 'Orbital Radar',
        sub: 'Interactive spatial topology canvas',
        icon: <Radar className="w-4 h-4" />,
        run: () => onSelectView('radar'),
      },
      {
        id: 'v-matrix',
        group: 'Views',
        label: 'Pulse Matrix',
        sub: 'Multi-network ping wall & split oscilloscope',
        icon: <Activity className="w-4 h-4" />,
        run: () => onSelectView('matrix'),
      },
      {
        id: 'v-disc',
        group: 'Views',
        label: 'Discovery Lab',
        sub: 'Windows NIC cockpit & deep sweep studio',
        icon: <Compass className="w-4 h-4" />,
        run: () => onSelectView('discovery'),
      },
      {
        id: 'v-path',
        group: 'Views',
        label: 'Path Radar',
        sub: 'Continuous MTR traceroute, Path MTU & DNS benchmark',
        icon: <Route className="w-4 h-4" />,
        run: () => onSelectView('path'),
      },
      {
        id: 'v-events',
        group: 'Views',
        label: 'Events, Alerts & Diff',
        sub: 'Live audit log, rules & baseline diffs',
        icon: <Bell className="w-4 h-4" />,
        run: () => onSelectView('events'),
      },
      {
        id: 'v-settings',
        group: 'Views',
        label: 'Engine Options',
        sub: 'ICMP defaults, retention, themes & webhooks',
        icon: <Settings className="w-4 h-4" />,
        run: () => onSelectView('settings'),
      },
    ];

    for (const a of actions) {
      if (!q || a.label.toLowerCase().includes(q) || (a.sub || '').toLowerCase().includes(q)) {
        list.push(a);
      }
    }

    for (const net of networks) {
      if (!q || net.name.toLowerCase().includes(q) || net.cidr.toLowerCase().includes(q)) {
        list.push({
          id: `net-focus-${net.id}`,
          group: 'Networks',
          label: `Filter: ${net.name}`,
          sub: net.cidr,
          badge: 'FOCUS',
          badgeColor: net.color,
          icon: <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: net.color }} />,
          run: () => onSelectNetwork(net.id),
        });
        list.push({
          id: `net-scan-${net.id}`,
          group: 'Networks',
          label: `Sweep: ${net.name}`,
          sub: `Run discovery on ${net.cidr}`,
          badge: 'SCAN',
          icon: <Radar className="w-4 h-4 text-indigo-400" />,
          run: () => onScanNetwork(net.id),
        });
      }
    }

    const matchedHosts = hosts.filter((h) => {
      if (!q) return h.pinned || h.status !== 'unknown';
      const hay = [
        h.ip,
        ...(h.ipv6Addresses ?? []),
        h.alias,
        h.hostname,
        h.mac,
        h.vendor,
        h.osGuess,
        ...h.tags,
        ...h.ports.map((p) => String(p.port)),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    for (const h of matchedHosts.slice(0, 14)) {
      list.push({
        id: `host-${h.id}`,
        group: 'Hosts',
        label: h.alias || h.hostname || h.ip,
        sub: [h.ip, h.vendor, h.mac].filter(Boolean).join(' · '),
        badge: h.status === 'offline' ? 'DOWN' : formatRttShort(h.stats.lastRttMs),
        badgeColor: statusColor(h.status, h.stats.lastRttMs),
        icon: <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: statusColor(h.status, h.stats.lastRttMs) }} />,
        run: () => onSelectHost(h.id),
      });
    }

    if (q && /^[a-zA-Z0-9.-]+$/.test(q)) {
      list.push({
        id: 'adhoc-trace',
        group: 'Direct Diagnostics',
        label: `Continuous MTR Trace -> ${q}`,
        sub: 'Launch live hop-by-hop Path Radar',
        icon: <Terminal className="w-4 h-4 text-cyan-400" />,
        run: () => onTraceTarget(q),
      });
    }

    return list.slice(0, 28);
  }, [
    query,
    hosts,
    networks,
    paused,
    onScanAll,
    onTogglePause,
    onToggleHud,
    onOpenAddHost,
    onOpenAddNetwork,
    onQuickSnapshot,
    onExportHtml,
    onSelectView,
    onSelectNetwork,
    onScanNetwork,
    onSelectHost,
    onTraceTarget,
  ]);

  useEffect(() => {
    setIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIdx((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && items[idx]) {
      e.preventDefault();
      items[idx].run();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-black/65 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--orb-panel)',
          borderColor: 'var(--orb-border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b" style={{ borderColor: 'var(--orb-border)' }}>
          <Search className="w-4 h-4 text-cyan-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search hosts, IPs, MACs, ports, networks, or type a target to trace…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-slate-500"
          />
          <kbd
            className="px-1.5 py-0.5 text-[10px] font-mono-tabular rounded border"
            style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-dim)' }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--orb-text-dim)' }}>
              No matching hosts or commands
            </div>
          ) : (
            items.map((item, i) => {
              const selected = i === idx;
              const prevGroup = i > 0 ? items[i - 1].group : null;
              return (
                <React.Fragment key={item.id}>
                  {item.group !== prevGroup && (
                    <div
                      className="px-4 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest"
                      style={{ color: 'var(--orb-text-dim)' }}
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    onMouseEnter={() => setIdx(i)}
                    onClick={() => {
                      item.run();
                      onClose();
                    }}
                    className="w-full px-4 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                    style={{
                      backgroundColor: selected ? 'var(--orb-surface-2)' : 'transparent',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="shrink-0 flex items-center justify-center w-5">{item.icon}</span>
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{item.label}</div>
                        {item.sub && (
                          <div className="text-[11px] font-mono-tabular truncate" style={{ color: 'var(--orb-text-muted)' }}>
                            {item.sub}
                          </div>
                        )}
                      </div>
                    </div>
                    {item.badge && (
                      <span
                        className="px-2 py-0.5 rounded text-[10px] font-mono-tabular font-semibold shrink-0"
                        style={{
                          color: item.badgeColor || 'var(--orb-text-muted)',
                          backgroundColor: 'var(--orb-surface)',
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

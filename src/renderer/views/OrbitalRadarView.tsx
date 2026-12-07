import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Crosshair, Eye, EyeOff, Maximize2, Radar, Route, Search, Sparkles, ZoomIn, ZoomOut } from 'lucide-react';
import type { HostRecord, HostStatus, NetworkGroup } from '@shared/types';
import { formatRttShort, statusColor } from '../utils/format';
import {
  drawConstellationLayout,
  drawHostNodes,
  drawRadarLayout,
  drawSpectrumLayout,
  type HubPos,
  type NodePos,
  type RadarFrame,
  type SpatialLayout,
} from './radar/drawFrame';
import { runDeepScan } from '../components/inspector/deepScan';

interface OrbitalRadarViewProps {
  hostname: string;
  networks: NetworkGroup[];
  hosts: HostRecord[];
  selectedNetworkId: string | null;
  selectedHostId: string | null;
  lastPulseMap: Record<string, number>;
  onSelectHost: (id: string) => void;
  onScanNetwork: (id: string) => void;
  onTraceHost: (ip: string, sourceIp?: string) => void;
  onToggleCompare: (id: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  host: HostRecord;
}

export const OrbitalRadarView: React.FC<OrbitalRadarViewProps> = ({
  hostname,
  networks,
  hosts,
  selectedNetworkId,
  selectedHostId,
  lastPulseMap,
  onSelectHost,
  onScanNetwork,
  onTraceHost,
  onToggleCompare,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [layout, setLayout] = useState<SpatialLayout>('radar');
  const [statusFilter, setStatusFilter] = useState<'all' | HostStatus | 'untrusted'>('all');
  const [search, setSearch] = useState('');
  const [showLabels, setShowLabels] = useState(true);
  const [showPulses, setShowPulses] = useState(true);
  const [showOffline, setShowOffline] = useState(true);

  const [hoveredHost, setHoveredHost] = useState<{ host: HostRecord; sx: number; sy: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Camera & animation mutable refs (zero React re-renders during 60fps frames)
  const camRef = useRef({ panX: 0, panY: 0, zoom: 1, dragging: false, lastX: 0, lastY: 0, moved: false });
  const posMapRef = useRef<Map<string, NodePos>>(new Map());
  const hubPosRef = useRef<Map<string, HubPos>>(new Map());
  const sweepAngleRef = useRef(0);
  const lastPulseRef = useRef<Record<string, number>>({});
  lastPulseRef.current = lastPulseMap;

  const visibleNetworks = useMemo(() => {
    const active = selectedNetworkId ? networks.filter((n) => n.id === selectedNetworkId) : networks.filter((n) => n.enabled);
    return active.length > 0 ? active : networks;
  }, [networks, selectedNetworkId]);

  const visibleHosts = useMemo(() => {
    const allowedNets = new Set(visibleNetworks.map((n) => n.id));
    const q = search.trim().toLowerCase();
    return hosts.filter((h) => {
      if (!allowedNets.has(h.networkId)) return false;
      if (!showOffline && h.status === 'offline') return false;
      if (statusFilter === 'untrusted' && h.trusted) return false;
      if (statusFilter !== 'all' && statusFilter !== 'untrusted' && h.status !== statusFilter) return false;
      if (q) {
        const hay = [h.ip, ...(h.ipv6Addresses ?? []), h.alias, h.hostname, h.vendor, h.mac, ...h.tags]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [hosts, visibleNetworks, statusFilter, search, showOffline]);

  const stateRef = useRef({
    hostname,
    visibleNetworks,
    visibleHosts,
    selectedHostId,
    layout,
    showLabels,
    showPulses,
  });
  stateRef.current = {
    hostname,
    visibleNetworks,
    visibleHosts,
    selectedHostId,
    layout,
    showLabels,
    showPulses,
  };

  useEffect(() => {
    let rafId = 0;

    const draw = (nowMs: number) => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const rect = container.getBoundingClientRect();
      const w = Math.max(300, Math.floor(rect.width));
      const h = Math.max(300, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const st = stateRef.current;
      const cam = camRef.current;
      const isLight = document.documentElement.getAttribute('data-theme') === 'daylight';

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Subtle atmospheric backdrop radial vignette
      const bgGrad = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.65);
      if (isLight) {
        bgGrad.addColorStop(0, '#ffffff');
        bgGrad.addColorStop(1, '#e8eef7');
      } else {
        bgGrad.addColorStop(0, '#0d131f');
        bgGrad.addColorStop(0.55, '#080c13');
        bgGrad.addColorStop(1, '#05070b');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.translate(w / 2 + cam.panX, h / 2 + cam.panY);
      ctx.scale(cam.zoom, cam.zoom);

      const minDim = Math.min(w, h);
      const maxR = Math.max(180, minDim * 0.41);
      const netCount = Math.max(1, st.visibleNetworks.length);
      const hostsByNet = new Map<string, HostRecord[]>();
      for (const n of st.visibleNetworks) hostsByNet.set(n.id, []);
      for (const host of st.visibleHosts) {
        const bucket = hostsByNet.get(host.networkId);
        if (bucket) bucket.push(host);
      }

      const anyScanning = st.visibleNetworks.some((n) => n.scanStatus === 'scanning');
      sweepAngleRef.current = (sweepAngleRef.current + (anyScanning ? 0.042 : 0.008)) % (Math.PI * 2);

      const gridStroke = isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(148, 163, 184, 0.09)';
      const labelMuted = isLight ? 'rgba(51, 65, 85, 0.8)' : 'rgba(148, 163, 184, 0.72)';
      const labelPrimary = isLight ? '#0f172a' : '#e2e8f0';

      hubPosRef.current.clear();

      const frame: RadarFrame = {
        ctx,
        st,
        w,
        h,
        maxR,
        nowMs,
        isLight,
        netCount,
        hostsByNet,
        anyScanning,
        sweepAngle: sweepAngleRef.current,
        gridStroke,
        labelMuted,
        labelPrimary,
        posMap: posMapRef.current,
        hubPos: hubPosRef.current,
        lastPulse: lastPulseRef.current,
        zoom: cam.zoom,
      };
      if (st.layout === 'radar') drawRadarLayout(frame);
      else if (st.layout === 'constellation') drawConstellationLayout(frame);
      else drawSpectrumLayout(frame);
      drawHostNodes(frame);

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const hitTestHost = (clientX: number, clientY: number): HostRecord | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const cam = camRef.current;
    const wx = (clientX - rect.left - rect.width / 2 - cam.panX) / cam.zoom;
    const wy = (clientY - rect.top - rect.height / 2 - cam.panY) / cam.zoom;

    let closest: HostRecord | null = null;
    let bestD = 20 / cam.zoom;
    for (const h of visibleHosts) {
      const p = posMapRef.current.get(h.id);
      if (!p) continue;
      const d = Math.hypot(wx - p.x, wy - p.y);
      if (d < bestD) {
        bestD = d;
        closest = h;
      }
    }
    return closest;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setContextMenu(null);
    camRef.current.dragging = true;
    camRef.current.moved = false;
    camRef.current.lastX = e.clientX;
    camRef.current.lastY = e.clientY;
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const cam = camRef.current;
    if (cam.dragging) {
      const dx = e.clientX - cam.lastX;
      const dy = e.clientY - cam.lastY;
      if (Math.hypot(dx, dy) > 2) cam.moved = true;
      cam.panX += dx;
      cam.panY += dy;
      cam.lastX = e.clientX;
      cam.lastY = e.clientY;
      setHoveredHost(null);
      return;
    }

    const hit = hitTestHost(e.clientX, e.clientY);
    if (hit) {
      const rect = containerRef.current!.getBoundingClientRect();
      setHoveredHost({ host: hit, sx: e.clientX - rect.left, sy: e.clientY - rect.top });
    } else {
      setHoveredHost(null);
    }
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    const cam = camRef.current;
    const wasDrag = cam.moved;
    cam.dragging = false;
    if (!wasDrag) {
      const hit = hitTestHost(e.clientX, e.clientY);
      if (hit) onSelectHost(hit.id);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    const hit = hitTestHost(e.clientX, e.clientY);
    if (hit) onTraceHost(hit.ip, hit.probe.sourceIp);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const hit = hitTestHost(e.clientX, e.clientY);
    if (!hit) {
      setContextMenu(null);
      return;
    }
    const rect = containerRef.current!.getBoundingClientRect();
    setContextMenu({
      x: Math.min(rect.width - 205, e.clientX - rect.left),
      y: Math.min(rect.height - 230, e.clientY - rect.top),
      host: hit,
    });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    camRef.current.zoom = Math.max(0.45, Math.min(3.2, camRef.current.zoom * factor));
  };

  const resetCamera = () => {
    camRef.current.panX = 0;
    camRef.current.panY = 0;
    camRef.current.zoom = 1;
  };

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          camRef.current.dragging = false;
          setHoveredHost(null);
        }}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        onWheel={handleWheel}
        className="w-full h-full block cursor-grab active:cursor-grabbing"
      />

      {/* Top Floating Control Bar */}
      <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        <div
          className="pointer-events-auto flex items-center gap-1 p-1 rounded-xl border backdrop-blur-md"
          style={{ backgroundColor: 'rgba(12, 16, 23, 0.82)', borderColor: 'var(--orb-border-strong)' }}
        >
          {(
            [
              { id: 'radar', label: 'Orbital Radar', icon: Radar },
              { id: 'constellation', label: 'Constellation', icon: Sparkles },
              { id: 'spectrum', label: 'Latency Spectrum', icon: Activity },
            ] as const
          ).map((mode) => {
            const Icon = mode.icon;
            const active = layout === mode.id;
            return (
              <button
                key={mode.id}
                onClick={() => {
                  setLayout(mode.id);
                  resetCamera();
                }}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition-all cursor-pointer"
                style={{
                  backgroundColor: active ? 'rgba(34, 211, 167, 0.16)' : 'transparent',
                  color: active ? '#22d3a7' : '#94a3b8',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{mode.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status Filter & Search */}
        <div
          className="pointer-events-auto flex items-center gap-1.5 p-1 rounded-xl border backdrop-blur-md"
          style={{ backgroundColor: 'rgba(12, 16, 23, 0.82)', borderColor: 'var(--orb-border-strong)' }}
        >
          <div className="flex items-center gap-1.5 px-2 h-7 rounded-lg bg-slate-900/70 border border-slate-800">
            <Search className="w-3 h-3 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter radar…"
              className="w-28 bg-transparent text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
            />
          </div>
          {(['all', 'online', 'degraded', 'offline', 'untrusted'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setStatusFilter(f)}
              className="px-2 py-1 rounded-lg text-[10.5px] font-medium capitalize transition-colors cursor-pointer"
              style={{
                backgroundColor: statusFilter === f ? 'rgba(56, 189, 248, 0.18)' : 'transparent',
                color: statusFilter === f ? '#38bdf8' : '#94a3b8',
              }}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Bottom Left: Legend & Toggles */}
      <div
        className="absolute bottom-3 left-3 flex items-center gap-3 px-3 py-1.5 rounded-xl border backdrop-blur-md text-[10.5px]"
        style={{ backgroundColor: 'rgba(12, 16, 23, 0.82)', borderColor: 'var(--orb-border)' }}
      >
        <span className="flex items-center gap-1.5 text-slate-300">
          <span className="w-2 h-2 rounded-full bg-[#22d3a7]" /> &lt;15ms
        </span>
        <span className="flex items-center gap-1.5 text-slate-300">
          <span className="w-2 h-2 rounded-full bg-[#38bdf8]" /> 15–60ms
        </span>
        <span className="flex items-center gap-1.5 text-slate-300">
          <span className="w-2 h-2 rounded-full bg-[#f59e0b]" /> Degraded
        </span>
        <span className="flex items-center gap-1.5 text-slate-300">
          <span className="w-2 h-2 rounded-full bg-[#f43f5e]" /> Offline
        </span>
        <span className="w-px h-3 bg-slate-700" />
        <button
          onClick={() => setShowLabels((s) => !s)}
          className="flex items-center gap-1 text-slate-400 hover:text-slate-200 cursor-pointer"
          title="Toggle Labels"
        >
          {showLabels ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />} Labels
        </button>
        <button onClick={() => setShowPulses((s) => !s)} className={`cursor-pointer ${showPulses ? 'text-emerald-400' : 'text-slate-500'}`}>
          Pulses
        </button>
        <button onClick={() => setShowOffline((s) => !s)} className={`cursor-pointer ${showOffline ? 'text-slate-300' : 'text-slate-500'}`}>
          Offline
        </button>
      </div>

      {/* Bottom Right: Zoom Controls */}
      <div
        className="absolute bottom-3 right-3 flex items-center gap-1 p-1 rounded-xl border backdrop-blur-md"
        style={{ backgroundColor: 'rgba(12, 16, 23, 0.82)', borderColor: 'var(--orb-border)' }}
      >
        <button
          onClick={() => {
            camRef.current.zoom = Math.min(3.2, camRef.current.zoom * 1.2);
          }}
          className="p-1.5 rounded-lg hover:bg-slate-700/60 text-slate-300 cursor-pointer"
          title="Zoom In"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => {
            camRef.current.zoom = Math.max(0.45, camRef.current.zoom * 0.82);
          }}
          className="p-1.5 rounded-lg hover:bg-slate-700/60 text-slate-300 cursor-pointer"
          title="Zoom Out"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button onClick={resetCamera} className="p-1.5 rounded-lg hover:bg-slate-700/60 text-slate-300 cursor-pointer" title="Center View">
          <Crosshair className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Floating Hover Reticle Card */}
      {hoveredHost && !contextMenu && (
        <div
          className="pointer-events-none absolute z-30 w-64 rounded-xl border p-3 shadow-2xl backdrop-blur-md"
          style={{
            left: Math.min((containerRef.current?.clientWidth || 800) - 270, hoveredHost.sx + 18),
            top: Math.max(54, Math.min((containerRef.current?.clientHeight || 600) - 150, hoveredHost.sy - 20)),
            backgroundColor: 'rgba(10, 14, 22, 0.94)',
            borderColor: `${statusColor(hoveredHost.host.status, hoveredHost.host.stats.lastRttMs)}66`,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-100 truncate">
              {hoveredHost.host.alias || hoveredHost.host.hostname || hoveredHost.host.ip}
            </span>
            <span
              className="text-[10px] font-mono-tabular font-semibold uppercase"
              style={{ color: statusColor(hoveredHost.host.status, hoveredHost.host.stats.lastRttMs) }}
            >
              {hoveredHost.host.status === 'offline' ? 'DOWN' : formatRttShort(hoveredHost.host.stats.lastRttMs)}
            </span>
          </div>
          <div className="mt-0.5 text-[10.5px] font-mono-tabular text-slate-400 flex items-center justify-between">
            <span>{hoveredHost.host.ip}</span>
            <span className="truncate ml-2">{hoveredHost.host.vendor || hoveredHost.host.deviceClass}</span>
          </div>
          {hoveredHost.host.mac && <div className="text-[10px] font-mono-tabular text-slate-500 mt-0.5">{hoveredHost.host.mac}</div>}
          <div className="grid grid-cols-3 gap-1.5 mt-2 pt-2 border-t border-slate-800 text-[10px] font-mono-tabular">
            <div>
              <span className="text-slate-500 block">AVG</span>
              <span className="text-slate-200">{formatRttShort(hoveredHost.host.stats.avgRttMs)}</span>
            </div>
            <div>
              <span className="text-slate-500 block">JITTER</span>
              <span className="text-sky-400">{formatRttShort(hoveredHost.host.stats.jitterMs)}</span>
            </div>
            <div>
              <span className="text-slate-500 block">LOSS</span>
              <span className={hoveredHost.host.stats.lossPct > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                {hoveredHost.host.stats.lossPct}%
              </span>
            </div>
          </div>
          {hoveredHost.host.ports.filter((p) => p.open).length > 0 && (
            <div className="mt-1.5 text-[10px] font-mono-tabular text-cyan-400 truncate">
              Ports:{' '}
              {hoveredHost.host.ports
                .filter((p) => p.open)
                .map((p) => p.port)
                .join(', ')}
            </div>
          )}
          <div className="mt-1.5 text-[9.5px] text-slate-500">Click inspect · Double-click trace · Right-click actions</div>
        </div>
      )}

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          className="absolute z-40 w-52 rounded-xl border py-1.5 shadow-2xl backdrop-blur-md text-xs"
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            backgroundColor: 'rgba(12, 16, 24, 0.97)',
            borderColor: 'var(--orb-border-strong)',
          }}
        >
          <div className="px-3 py-1.5 border-b border-slate-800">
            <div className="font-semibold text-slate-100 truncate">
              {contextMenu.host.alias || contextMenu.host.hostname || contextMenu.host.ip}
            </div>
            <div className="text-[10px] font-mono-tabular text-slate-400">{contextMenu.host.ip}</div>
          </div>
          {[
            {
              label: 'Inspect Details',
              icon: <Maximize2 className="w-3.5 h-3.5" />,
              fn: () => onSelectHost(contextMenu.host.id),
            },
            {
              label: 'Ping Now',
              icon: <Radar className="w-3.5 h-3.5 text-emerald-400" />,
              fn: () => void window.orb.pingHostNow(contextMenu.host.id),
            },
            {
              label: 'Continuous MTR Trace',
              icon: <Route className="w-3.5 h-3.5 text-cyan-400" />,
              fn: () => onTraceHost(contextMenu.host.ip, contextMenu.host.probe.sourceIp),
            },
            {
              label: 'Toggle Oscilloscope',
              icon: <Activity className="w-3.5 h-3.5 text-indigo-400" />,
              fn: () => onToggleCompare(contextMenu.host.id),
            },
            {
              label: 'Deep Port & TLS Scan',
              icon: <Radar className="w-3.5 h-3.5 text-amber-400" />,
              fn: () => void runDeepScan(contextMenu.host.id),
            },
            {
              label: 'Open SSH Terminal',
              icon: <span className="text-[10px] font-mono-tabular text-emerald-400">&gt;_</span>,
              fn: () => void window.orb.launchTool({ tool: 'ssh', target: contextMenu.host.ip }),
            },
            {
              label: 'Open Remote Desktop (RDP)',
              icon: <span className="text-[10px] font-mono-tabular text-sky-400">RDP</span>,
              fn: () => void window.orb.launchTool({ tool: 'rdp', target: contextMenu.host.ip }),
            },
            {
              label: contextMenu.host.trusted ? 'Mark Untrusted' : 'Mark Trusted',
              icon: <span className="text-[10px] text-emerald-400">✓</span>,
              fn: () => void window.orb.updateHost(contextMenu.host.id, { trusted: !contextMenu.host.trusted }),
            },
          ].map((item) => (
            <button
              key={item.label}
              onClick={() => {
                item.fn();
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2.5 text-left text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <span className="w-4 flex justify-center">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Empty state if zero hosts */}
      {visibleHosts.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div
            className="pointer-events-auto text-center p-6 rounded-2xl border backdrop-blur-md"
            style={{ backgroundColor: 'rgba(12,16,23,0.9)', borderColor: 'var(--orb-border)' }}
          >
            <Radar className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
            <div className="text-sm font-semibold">No Hosts in Radar Scope</div>
            <p className="text-xs text-slate-400 mt-1">Sweep a network to discover live devices across your interfaces.</p>
            {visibleNetworks[0] && (
              <button
                onClick={() => onScanNetwork(visibleNetworks[0].id)}
                className="mt-3 px-4 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold cursor-pointer"
              >
                Sweep {visibleNetworks[0].name}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Crosshair,
  Eye,
  EyeOff,
  Maximize2,
  Radar,
  Route,
  Search,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { HostRecord, HostStatus, NetworkGroup } from '@shared/types';
import { formatRttShort, statusColor } from '../utils/format';

type SpatialLayout = 'radar' | 'constellation' | 'spectrum';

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

interface NodePos {
  x: number;
  y: number;
  tx: number;
  ty: number;
  radius: number;
  color: string;
  netColor: string;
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
  const hubPosRef = useRef<Map<string, { x: number; y: number; color: string; net: NetworkGroup }>>(new Map());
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
        const hay = [h.ip, ...(h.ipv6Addresses ?? []), h.alias, h.hostname, h.vendor, h.mac, ...h.tags].filter(Boolean).join(' ').toLowerCase();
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

  // Convert RTT ms (0.2 -> 300+) to normalized ring radius 0.16..0.88
  const rttToNormRadius = (host: HostRecord, maxR: number): number => {
    if (host.status === 'offline') return maxR * 0.94;
    if (host.status === 'unknown' || host.stats.lastRttMs === null) return maxR * 0.72;
    const rtt = Math.max(0.2, host.stats.lastRttMs);
    // Logarithmic mapping: 0.5ms -> 0.20, 5ms -> 0.42, 30ms -> 0.64, 150ms -> 0.84
    const norm = Math.min(0.86, Math.max(0.18, 0.22 + (Math.log10(rtt + 1) / Math.log10(260)) * 0.64));
    return maxR * norm;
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
      const netColorMap = new Map(st.visibleNetworks.map((n) => [n.id, n.color]));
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

      // ==========================================
      // LAYOUT 1: ORBITAL RADAR (Radial RTT Rings)
      // ==========================================
      if (st.layout === 'radar') {
        const rings = [
          { norm: 0.24, label: '2ms' },
          { norm: 0.44, label: '10ms' },
          { norm: 0.66, label: '50ms' },
          { norm: 0.86, label: '150ms' },
          { norm: 0.96, label: 'OFFLINE' },
        ];

        // Concentric latency rings
        for (const ring of rings) {
          const r = maxR * ring.norm;
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.strokeStyle = ring.label === 'OFFLINE' ? 'rgba(244, 63, 94, 0.16)' : gridStroke;
          ctx.setLineDash(ring.label === 'OFFLINE' ? [4, 6] : []);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = ring.label === 'OFFLINE' ? 'rgba(244, 63, 94, 0.55)' : labelMuted;
          ctx.font = '10px "Cascadia Code", Consolas, monospace';
          ctx.fillText(ring.label, 6, -r + 12);
        }

        // Crosshair axes
        ctx.strokeStyle = gridStroke;
        ctx.beginPath();
        ctx.moveTo(-maxR * 0.98, 0);
        ctx.lineTo(maxR * 0.98, 0);
        ctx.moveTo(0, -maxR * 0.98);
        ctx.lineTo(0, maxR * 0.98);
        ctx.stroke();

        // Ambient or active sonar sweep beam
        const sweepAngle = sweepAngleRef.current;
        const beamSpan = anyScanning ? 0.65 : 0.32;
        for (let step = 0; step < 18; step++) {
          const a0 = sweepAngle - (step / 18) * beamSpan;
          const a1 = sweepAngle - ((step + 1) / 18) * beamSpan;
          const alpha = (1 - step / 18) * (anyScanning ? 0.17 : 0.045);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, maxR * 0.95, a1, a0);
          ctx.closePath();
          ctx.fillStyle = anyScanning ? `rgba(129, 140, 248, ${alpha})` : `rgba(34, 211, 167, ${alpha})`;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(sweepAngle) * maxR * 0.95, Math.sin(sweepAngle) * maxR * 0.95);
        ctx.strokeStyle = anyScanning ? 'rgba(165, 180, 252, 0.55)' : 'rgba(34, 211, 167, 0.22)';
        ctx.lineWidth = anyScanning ? 1.5 : 1;
        ctx.stroke();

        // Proportional weighted sector wedges (prevents large 50+ host networks from cramping into a tiny 90° wedge!)
        const minArc = netCount === 1 ? Math.PI * 2 : Math.min(0.68, (Math.PI * 2) / (netCount * 1.9));
        const remainingArc = Math.max(0, Math.PI * 2 - minArc * netCount);
        const weights = st.visibleNetworks.map((n) => Math.sqrt(Math.max(1, (hostsByNet.get(n.id) || []).length)));
        const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

        let cursorAngle = -Math.PI / 2;
        st.visibleNetworks.forEach((net, netIdx) => {
          const sectorArc = netCount === 1 ? Math.PI * 2 : minArc + (weights[netIdx] / weightSum) * remainingArc;
          const startA = cursorAngle;
          const endA = startA + sectorArc;
          const midA = (startA + endA) / 2;
          cursorAngle = endA;

          if (netCount > 1) {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(startA) * maxR * 1.02, Math.sin(startA) * maxR * 1.02);
            ctx.strokeStyle = `${net.color}33`;
            ctx.lineWidth = 1;
            ctx.stroke();
          }

          // Outer colored perimeter arc for this network
          ctx.beginPath();
          ctx.arc(0, 0, maxR * 1.03, startA + 0.035, endA - 0.035);
          ctx.strokeStyle = `${net.color}${net.scanStatus === 'scanning' ? 'dd' : '70'}`;
          ctx.lineWidth = net.scanStatus === 'scanning' ? 3 : 2;
          ctx.stroke();

          // Network sector label outside perimeter
          const lx = Math.cos(midA) * (maxR * 1.11);
          const ly = Math.sin(midA) * (maxR * 1.11);
          ctx.save();
          ctx.font = '600 11px "Segoe UI", sans-serif';
          ctx.fillStyle = net.color;
          ctx.textAlign = Math.cos(midA) > 0.2 ? 'left' : Math.cos(midA) < -0.2 ? 'right' : 'center';
          ctx.fillText(net.name.toUpperCase(), lx, ly);
          ctx.font = '10px "Cascadia Code", Consolas, monospace';
          ctx.fillStyle = labelMuted;
          const bucket = hostsByNet.get(net.id) || [];
          const onlineC = bucket.filter((x) => x.status === 'online' || x.status === 'degraded').length;
          ctx.fillText(`${onlineC}/${bucket.length} UP · ${net.cidr}`, lx, ly + 13);
          ctx.restore();

          // Position hosts smoothly inside sector with golden-ratio radial spread when dense
          const pad = netCount === 1 ? 0 : Math.min(0.11, sectorArc * 0.14);
          const usableArc = Math.max(0.22, sectorArc - pad * 2);

          bucket.forEach((host, hIdx) => {
            const frac = bucket.length <= 1 ? 0.5 : (hIdx + 0.5) / bucket.length;
            const angle = startA + pad + frac * usableArc;
            const baseDist = rttToNormRadius(host, maxR);
            const staggerSpan = bucket.length > 20 ? 28 : 14;
            const stagger = (((hIdx * 1.6180339) % 1) - 0.5) * staggerSpan * 2;
            const dist = Math.max(58, Math.min(maxR * 0.96, baseDist + stagger));
            const tx = Math.cos(angle) * dist;
            const ty = Math.sin(angle) * dist;

            const prev = posMapRef.current.get(host.id);
            const x = prev ? prev.x + (tx - prev.x) * 0.14 : tx;
            const y = prev ? prev.y + (ty - prev.y) * 0.14 : ty;
            posMapRef.current.set(host.id, {
              x,
              y,
              tx,
              ty,
              radius: host.pinned || host.deviceClass === 'router' ? 7.5 : bucket.length > 30 ? 5 : 6,
              color: statusColor(host.status, host.stats.lastRttMs),
              netColor: net.color,
            });

            // Subtle radial tether line from core
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(x, y);
            ctx.strokeStyle =
              st.selectedHostId === host.id
                ? `${statusColor(host.status, host.stats.lastRttMs)}aa`
                : `${net.color}${host.status === 'offline' ? '12' : '1d'}`;
            ctx.lineWidth = st.selectedHostId === host.id ? 1.6 : 0.75;
            ctx.stroke();

            // Animated ping pulse traveling from core -> host on recent telemetry
            if (st.showPulses && host.status !== 'offline') {
              const pulseAt = lastPulseRef.current[host.id];
              if (pulseAt) {
                const elapsed = Date.now() - pulseAt;
                if (elapsed >= 0 && elapsed < 750) {
                  const t = elapsed / 750;
                  const px = x * t;
                  const py = y * t;
                  ctx.beginPath();
                  ctx.arc(px, py, 2.2, 0, Math.PI * 2);
                  ctx.fillStyle = `${statusColor(host.status, host.stats.lastRttMs)}`;
                  ctx.fill();
                }
              }
            }
          });
        });

        // Draw Center Local Workstation Core
        const corePulse = (Math.sin(nowMs * 0.003) + 1) * 0.5;
        ctx.beginPath();
        ctx.arc(0, 0, 32 + corePulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(34, 211, 167, 0.25)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, 26, 0, Math.PI * 2);
        ctx.fillStyle = isLight ? '#0f172a' : '#0d1522';
        ctx.fill();
        ctx.strokeStyle = '#22d3a7';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#22d3a7';
        ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('ORB', 0, -2);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '8px "Cascadia Code", Consolas, monospace';
        ctx.fillText((st.hostname || 'CORE').slice(0, 8), 0, 10);
      }

      // ==========================================
      // LAYOUT 2: CONSTELLATION CLUSTERS
      // ==========================================
      else if (st.layout === 'constellation') {
        const hubDist = netCount === 1 ? 0 : Math.min(maxR * 0.64, 235);

        st.visibleNetworks.forEach((net, idx) => {
          const a = -Math.PI / 2 + (idx / netCount) * Math.PI * 2;
          const bucket = hostsByNet.get(net.id) || [];
          const clusterR = Math.min(150, Math.max(58, 42 + Math.sqrt(bucket.length) * 14));
          const extraPull = bucket.length > 24 ? 26 : 0;
          const hx = Math.cos(a) * (hubDist + extraPull);
          const hy = Math.sin(a) * (hubDist + extraPull);
          hubPosRef.current.set(net.id, { x: hx, y: hy, color: net.color, net });

          // Trunk from center core to network hub
          if (netCount > 1) {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(hx, hy);
            ctx.strokeStyle = `${net.color}55`;
            ctx.lineWidth = 2;
            ctx.stroke();
          }

          // Concentric cluster shells for large networks
          const shells = bucket.length > 24 ? 3 : bucket.length > 10 ? 2 : 1;
          for (let s = 1; s <= shells; s++) {
            ctx.beginPath();
            ctx.arc(hx, hy, clusterR * (0.42 + (0.58 * s) / shells), 0, Math.PI * 2);
            ctx.strokeStyle = `${net.color}24`;
            ctx.setLineDash([3, 5]);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
          ctx.setLineDash([]);

          bucket.forEach((host, hIdx) => {
            const shellIdx = hIdx % shells;
            const countInShell = Math.ceil(bucket.length / shells);
            const posInShell = Math.floor(hIdx / shells);
            const ha = (posInShell / Math.max(1, countInShell)) * Math.PI * 2 - Math.PI / 2 + shellIdx * 0.35;
            const ringR = clusterR * (0.42 + (0.58 * (shellIdx + 1)) / shells);
            const tx = hx + Math.cos(ha) * ringR;
            const ty = hy + Math.sin(ha) * ringR;

            const prev = posMapRef.current.get(host.id);
            const x = prev ? prev.x + (tx - prev.x) * 0.14 : tx;
            const y = prev ? prev.y + (ty - prev.y) * 0.14 : ty;

            posMapRef.current.set(host.id, {
              x,
              y,
              tx,
              ty,
              radius: host.pinned || host.deviceClass === 'router' ? 7.5 : bucket.length > 28 ? 4.8 : 6,
              color: statusColor(host.status, host.stats.lastRttMs),
              netColor: net.color,
            });

            ctx.beginPath();
            ctx.moveTo(hx, hy);
            ctx.lineTo(x, y);
            ctx.strokeStyle = `${net.color}28`;
            ctx.lineWidth = 0.85;
            ctx.stroke();

            if (st.showPulses && host.status !== 'offline') {
              const pulseAt = lastPulseRef.current[host.id];
              if (pulseAt) {
                const elapsed = Date.now() - pulseAt;
                if (elapsed >= 0 && elapsed < 700) {
                  const t = elapsed / 700;
                  ctx.beginPath();
                  ctx.arc(hx + (x - hx) * t, hy + (y - hy) * t, 2.2, 0, Math.PI * 2);
                  ctx.fillStyle = net.color;
                  ctx.fill();
                }
              }
            }
          });

          // Hub node
          ctx.beginPath();
          ctx.arc(hx, hy, 16, 0, Math.PI * 2);
          ctx.fillStyle = isLight ? '#ffffff' : '#0f172a';
          ctx.fill();
          ctx.strokeStyle = net.color;
          ctx.lineWidth = 2.2;
          ctx.stroke();

          ctx.fillStyle = labelPrimary;
          ctx.font = '600 10.5px "Segoe UI", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(net.name, hx, hy - clusterR - 10);
        });

        if (netCount > 1) {
          ctx.beginPath();
          ctx.arc(0, 0, 18, 0, Math.PI * 2);
          ctx.fillStyle = '#0d1522';
          ctx.fill();
          ctx.strokeStyle = '#22d3a7';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = '#22d3a7';
          ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.fillText('HOST', 0, 3);
        }
      }

      // ==========================================
      // LAYOUT 3: LATENCY SPECTRUM LANES
      // ==========================================
      else {
        const laneW = Math.min(w * 0.82, 920);
        const leftX = -laneW / 2;
        const rightX = laneW / 2;
        const totalH = Math.min(h * 0.72, Math.max(240, netCount * 110));
        const topY = -totalH / 2;
        const laneGap = totalH / Math.max(1, netCount);

        // Vertical logarithmic RTT grid ticks
        const ticks = [
          { ms: 1, label: '1ms' },
          { ms: 5, label: '5ms' },
          { ms: 20, label: '20ms' },
          { ms: 60, label: '60ms' },
          { ms: 150, label: '150ms' },
          { ms: 400, label: 'DOWN' },
        ];
        const msToX = (ms: number) => leftX + (Math.log10(ms + 1) / Math.log10(420)) * laneW;

        for (const tk of ticks) {
          const gx = msToX(tk.ms);
          ctx.beginPath();
          ctx.moveTo(gx, topY - 24);
          ctx.lineTo(gx, topY + totalH + 10);
          ctx.strokeStyle = tk.label === 'DOWN' ? 'rgba(244,63,94,0.22)' : gridStroke;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = tk.label === 'DOWN' ? '#f43f5e' : labelMuted;
          ctx.font = '10px "Cascadia Code", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(tk.label, gx, topY - 30);
        }

        st.visibleNetworks.forEach((net, idx) => {
          const ly = topY + laneGap * (idx + 0.5);
          ctx.beginPath();
          ctx.moveTo(leftX, ly);
          ctx.lineTo(rightX, ly);
          ctx.strokeStyle = `${net.color}44`;
          ctx.lineWidth = 2;
          ctx.stroke();

          ctx.fillStyle = net.color;
          ctx.font = '600 11px "Segoe UI", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(net.name, leftX, ly - 16);

          const bucket = hostsByNet.get(net.id) || [];
          bucket.forEach((host, hIdx) => {
            const xVal =
              host.status === 'offline'
                ? rightX - 10
                : host.stats.lastRttMs !== null
                  ? msToX(Math.min(350, Math.max(0.3, host.stats.lastRttMs)))
                  : msToX(120);
            const yJitter = ((hIdx % 5) - 2) * 14;
            const tx = xVal;
            const ty = ly + yJitter;

            const prev = posMapRef.current.get(host.id);
            const x = prev ? prev.x + (tx - prev.x) * 0.15 : tx;
            const y = prev ? prev.y + (ty - prev.y) * 0.15 : ty;

            posMapRef.current.set(host.id, {
              x,
              y,
              tx,
              ty,
              radius: host.pinned ? 8 : 6.5,
              color: statusColor(host.status, host.stats.lastRttMs),
              netColor: net.color,
            });
          });
        });
      }

      // ==========================================
      // RENDER ALL HOST ORB NODES (2-pass: orbs first, then collision-free labels!)
      // ==========================================
      for (const host of st.visibleHosts) {
        const pos = posMapRef.current.get(host.id);
        if (!pos) continue;
        const isSel = st.selectedHostId === host.id;
        const r = isSel ? pos.radius + 2.5 : pos.radius;

        // Untrusted / newly discovered indigo beacon ring
        if (!host.trusted && host.status !== 'offline') {
          const beacon = (nowMs * 0.002) % 1;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 4 + beacon * 9, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(129, 140, 248, ${(1 - beacon) * 0.55})`;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Glow halo
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r + (isSel ? 7 : 4), 0, Math.PI * 2);
        ctx.fillStyle = `${pos.color}${isSel ? '38' : '1f'}`;
        ctx.fill();

        // Main orb circle
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        ctx.fillStyle = host.status === 'offline' ? (isLight ? '#fff1f2' : '#1b0b10') : pos.color;
        ctx.fill();
        ctx.strokeStyle = isSel ? '#ffffff' : pos.color;
        ctx.lineWidth = isSel ? 2.2 : host.status === 'offline' ? 1.8 : 1;
        ctx.stroke();

        // Gateway / Pinned outer precision ring
        if (host.deviceClass === 'router' || host.pinned) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = `${pos.netColor}aa`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      // Pass 2: Priority-ordered collision-free labels (zero overlapping text soup!)
      if (st.showLabels) {
        const occupied: Array<{ x1: number; y1: number; x2: number; y2: number }> = [
          // Protect center core badge
          { x1: -34, y1: -34, x2: 34, y2: 34 },
        ];
        const prioritized = [...st.visibleHosts].sort((a, b) => {
          const score = (x: HostRecord) =>
            (st.selectedHostId === x.id ? 100 : 0) +
            (x.pinned ? 50 : 0) +
            (x.deviceClass === 'router' ? 40 : 0) +
            (x.status === 'offline' ? 20 : 0) +
            (x.status === 'degraded' ? 10 : 0);
          return score(b) - score(a);
        });

        const invZoom = 1 / Math.max(0.6, cam.zoom);
        for (const host of prioritized) {
          const pos = posMapRef.current.get(host.id);
          if (!pos) continue;
          const isSel = st.selectedHostId === host.id;
          const r = isSel ? pos.radius + 2.5 : pos.radius;

          const label = host.alias || host.hostname || host.ip;
          const shortLabel = label.length > 16 ? `${label.slice(0, 15)}…` : label;
          const boxW = Math.max(52, shortLabel.length * 6.2) * invZoom;
          const boxH = 24 * invZoom;
          const lx1 = pos.x - boxW / 2;
          const ly1 = pos.y + r + 3;
          const lx2 = pos.x + boxW / 2;
          const ly2 = ly1 + boxH;

          const collides =
            !isSel &&
            occupied.some((b) => !(lx2 < b.x1 || lx1 > b.x2 || ly2 < b.y1 || ly1 > b.y2));

          if (collides) continue;
          occupied.push({ x1: lx1, y1: ly1, x2: lx2, y2: ly2 });

          ctx.font = `${isSel ? '600 ' : ''}10px "Segoe UI", sans-serif`;
          ctx.fillStyle = isSel ? '#ffffff' : labelPrimary;
          ctx.textAlign = 'center';
          ctx.fillText(shortLabel, pos.x, pos.y + r + 13);

          ctx.font = '9px "Cascadia Code", Consolas, monospace';
          ctx.fillStyle = host.status === 'offline' ? '#fb7185' : labelMuted;
          const sub = host.status === 'offline' ? 'OFFLINE' : formatRttShort(host.stats.lastRttMs);
          ctx.fillText(sub, pos.x, pos.y + r + 23);
        }
      }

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
        <span className="flex items-center gap-1.5 text-slate-300"><span className="w-2 h-2 rounded-full bg-[#22d3a7]" /> &lt;15ms</span>
        <span className="flex items-center gap-1.5 text-slate-300"><span className="w-2 h-2 rounded-full bg-[#38bdf8]" /> 15–60ms</span>
        <span className="flex items-center gap-1.5 text-slate-300"><span className="w-2 h-2 rounded-full bg-[#f59e0b]" /> Degraded</span>
        <span className="flex items-center gap-1.5 text-slate-300"><span className="w-2 h-2 rounded-full bg-[#f43f5e]" /> Offline</span>
        <span className="w-px h-3 bg-slate-700" />
        <button
          onClick={() => setShowLabels((s) => !s)}
          className="flex items-center gap-1 text-slate-400 hover:text-slate-200 cursor-pointer"
          title="Toggle Labels"
        >
          {showLabels ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />} Labels
        </button>
        <button
          onClick={() => setShowPulses((s) => !s)}
          className={`cursor-pointer ${showPulses ? 'text-emerald-400' : 'text-slate-500'}`}
        >
          Pulses
        </button>
        <button
          onClick={() => setShowOffline((s) => !s)}
          className={`cursor-pointer ${showOffline ? 'text-slate-300' : 'text-slate-500'}`}
        >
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
        <button
          onClick={resetCamera}
          className="p-1.5 rounded-lg hover:bg-slate-700/60 text-slate-300 cursor-pointer"
          title="Center View"
        >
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
          {hoveredHost.host.mac && (
            <div className="text-[10px] font-mono-tabular text-slate-500 mt-0.5">{hoveredHost.host.mac}</div>
          )}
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
              Ports: {hoveredHost.host.ports.filter((p) => p.open).map((p) => p.port).join(', ')}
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
              fn: () => void window.orb.deepScanHost(contextMenu.host.id),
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
          <div className="pointer-events-auto text-center p-6 rounded-2xl border backdrop-blur-md" style={{ backgroundColor: 'rgba(12,16,23,0.9)', borderColor: 'var(--orb-border)' }}>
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

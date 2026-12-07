/**
 * Canvas drawing for the Orbital Radar view, one function per layout plus the shared node pass.
 * Each frame is described by a RadarFrame; functions write node positions into frame.posMap for hit-testing.
 */
import type { HostRecord, NetworkGroup } from '@shared/types';
import { formatRttShort, statusColor } from '../../utils/format';

export type SpatialLayout = 'radar' | 'constellation' | 'spectrum';

export interface NodePos {
  x: number;
  y: number;
  tx: number;
  ty: number;
  radius: number;
  color: string;
  netColor: string;
}

export interface HubPos {
  x: number;
  y: number;
  color: string;
  net: NetworkGroup;
}

export interface RadarState {
  hostname: string;
  visibleNetworks: NetworkGroup[];
  visibleHosts: HostRecord[];
  selectedHostId: string | null;
  layout: SpatialLayout;
  showLabels: boolean;
  showPulses: boolean;
}

export interface RadarFrame {
  ctx: CanvasRenderingContext2D;
  st: RadarState;
  w: number;
  h: number;
  maxR: number;
  nowMs: number;
  isLight: boolean;
  netCount: number;
  hostsByNet: Map<string, HostRecord[]>;
  anyScanning: boolean;
  sweepAngle: number;
  gridStroke: string;
  labelMuted: string;
  labelPrimary: string;
  posMap: Map<string, NodePos>;
  hubPos: Map<string, HubPos>;
  lastPulse: Record<string, number>;
  zoom: number;
}

/** Map RTT (0.2 ms to 300+ ms) onto a ring radius, logarithmically: 0.5 ms -> 0.20, 5 ms -> 0.42, 30 ms -> 0.64, 150 ms -> 0.84. */
export function rttToNormRadius(host: HostRecord, maxR: number): number {
  if (host.status === 'offline') return maxR * 0.94;
  if (host.status === 'unknown' || host.stats.lastRttMs === null) return maxR * 0.72;
  const rtt = Math.max(0.2, host.stats.lastRttMs);
  const norm = Math.min(0.86, Math.max(0.18, 0.22 + (Math.log10(rtt + 1) / Math.log10(260)) * 0.64));
  return maxR * norm;
}

/** Layout 1: latency rings around this PC, one sector per network, with the sonar sweep. */
export function drawRadarLayout(f: RadarFrame): void {
  const { ctx, st, maxR, nowMs, isLight, netCount, hostsByNet, anyScanning, gridStroke, labelMuted, posMap, lastPulse } = f;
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
  const sweepAngle = f.sweepAngle;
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

      const prev = posMap.get(host.id);
      const x = prev ? prev.x + (tx - prev.x) * 0.14 : tx;
      const y = prev ? prev.y + (ty - prev.y) * 0.14 : ty;
      posMap.set(host.id, {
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
        const pulseAt = lastPulse[host.id];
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

/** Layout 2: one cluster per network around a hub. */
export function drawConstellationLayout(f: RadarFrame): void {
  const { ctx, st, maxR, isLight, netCount, hostsByNet, labelPrimary, posMap, hubPos, lastPulse } = f;
  const hubDist = netCount === 1 ? 0 : Math.min(maxR * 0.64, 235);

  st.visibleNetworks.forEach((net, idx) => {
    const a = -Math.PI / 2 + (idx / netCount) * Math.PI * 2;
    const bucket = hostsByNet.get(net.id) || [];
    const clusterR = Math.min(150, Math.max(58, 42 + Math.sqrt(bucket.length) * 14));
    const extraPull = bucket.length > 24 ? 26 : 0;
    const hx = Math.cos(a) * (hubDist + extraPull);
    const hy = Math.sin(a) * (hubDist + extraPull);
    hubPos.set(net.id, { x: hx, y: hy, color: net.color, net });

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

      const prev = posMap.get(host.id);
      const x = prev ? prev.x + (tx - prev.x) * 0.14 : tx;
      const y = prev ? prev.y + (ty - prev.y) * 0.14 : ty;

      posMap.set(host.id, {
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
        const pulseAt = lastPulse[host.id];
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

/** Layout 3: one lane per network, hosts placed left to right by latency. */
export function drawSpectrumLayout(f: RadarFrame): void {
  const { ctx, st, w, h, netCount, hostsByNet, gridStroke, labelMuted, posMap } = f;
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

      const prev = posMap.get(host.id);
      const x = prev ? prev.x + (tx - prev.x) * 0.15 : tx;
      const y = prev ? prev.y + (ty - prev.y) * 0.15 : ty;

      posMap.set(host.id, {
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

/** Every layout: draw the host orbs, then labels in priority order without overlaps. */
export function drawHostNodes(f: RadarFrame): void {
  const { ctx, st, nowMs, isLight, labelMuted, labelPrimary, posMap, zoom } = f;
  for (const host of st.visibleHosts) {
    const pos = posMap.get(host.id);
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

    const invZoom = 1 / Math.max(0.6, zoom);
    for (const host of prioritized) {
      const pos = posMap.get(host.id);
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

      const collides = !isSel && occupied.some((b) => !(lx2 < b.x1 || lx1 > b.x2 || ly2 < b.y1 || ly1 > b.y2));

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
}

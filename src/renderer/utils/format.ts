import type { DeviceClass, HostStatus } from '@shared/types';

export function formatRtt(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

export function formatRttShort(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1) return `${ms.toFixed(2)}ms`;
  if (ms < 10) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

export function formatBps(bps: number | null | undefined): string {
  if (!bps || bps <= 0) return '0 bps';
  if (bps < 1000) return `${Math.round(bps)} bps`;
  if (bps < 1e6) return `${(bps / 1000).toFixed(1)} Kbps`;
  if (bps < 1e9) return `${(bps / 1e6).toFixed(2)} Mbps`;
  return `${(bps / 1e9).toFixed(2)} Gbps`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatRelativeTime(epochMs: number | null | undefined): string {
  if (!epochMs) return 'never';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function statusColor(status: HostStatus, rttMs?: number | null): string {
  if (status === 'offline') return '#f43f5e';
  if (status === 'degraded') return '#f59e0b';
  if (status === 'unknown') return '#64748b';
  if (rttMs !== null && rttMs !== undefined) {
    if (rttMs < 15) return '#22d3a7';
    if (rttMs < 60) return '#38bdf8';
    return '#f59e0b';
  }
  return '#22d3a7';
}

export function deviceClassLabel(dc: DeviceClass): string {
  const map: Record<DeviceClass, string> = {
    router: 'Router / Gateway',
    switch: 'Switch / AP',
    server: 'Server',
    windows: 'Windows Host',
    apple: 'Apple / macOS',
    linux: 'Linux / Unix',
    mobile: 'Mobile Client',
    iot: 'IoT / Smart Device',
    printer: 'Network Printer',
    camera: 'Camera / NVR',
    media: 'Smart TV / Media',
    nas: 'NAS Storage',
    vm: 'Hyper-V / VM',
    vpn: 'VPN / Mesh Node',
    cloud: 'WAN / Cloud',
    unknown: 'Network Node',
  };
  return map[dc] || 'Device';
}

export function compareIpAddresses(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  if (pa.length === 4 && pb.length === 4 && !pa.some(Number.isNaN) && !pb.some(Number.isNaN)) {
    for (let i = 0; i < 4; i++) {
      if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
  }
  return a.localeCompare(b);
}

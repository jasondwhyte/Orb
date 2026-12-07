/**
 * A deterministic BootstrapState for UI smoke tests: three networks, a dozen hosts in every status,
 * a few events and a running sweep. Built from the app's own defaults so it tracks schema changes.
 */
import { createDefaultProbe, createInitialStats } from '../../src/main/discovery/manager';
import { DEFAULT_ALERT_RULES, DEFAULT_SETTINGS } from '../../src/main/storage/database';
import type {
  BootstrapState,
  HostRecord,
  HostStatus,
  NetworkAdapterInfo,
  NetworkGroup,
  OrbEvent,
  ProbeSample,
} from '../../src/shared/types';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

const adapter: NetworkAdapterInfo = {
  id: '{ADAPTER-1}',
  index: 12,
  name: 'Wi-Fi',
  description: 'Intel Wi-Fi 6E AX211',
  type: 'Wireless80211',
  status: 'Up',
  mac: '00:11:22:33:44:55',
  speedBps: 1_200_000_000,
  mtu: 1500,
  ipv4: [
    {
      address: '192.168.1.50',
      mask: '255.255.255.0',
      prefixLength: 24,
      cidr: '192.168.1.0/24',
      networkAddress: '192.168.1.0',
      broadcastAddress: '192.168.1.255',
    },
  ],
  ipv6: ['fe80::1c2:3ff:fe04:550'],
  gateways: ['192.168.1.1'],
  dnsServers: ['192.168.1.1'],
  bytesSent: 1_000_000,
  bytesReceived: 9_000_000,
  txBps: 12_000,
  rxBps: 340_000,
  packetsSent: 1000,
  packetsReceived: 9000,
  errorsIn: 0,
  errorsOut: 0,
};

function network(
  id: string,
  name: string,
  kind: NetworkGroup['kind'],
  cidr: string,
  color: string,
  extra: Partial<NetworkGroup> = {},
): NetworkGroup {
  return {
    id,
    name,
    kind,
    cidr,
    color,
    enabled: true,
    autoScanMinutes: 0,
    scanStatus: 'idle',
    scanProgress: 0,
    lastScanAt: NOW - 600_000,
    ...extra,
  };
}

function samples(seed: number, status: HostStatus): ProbeSample[] {
  return Array.from({ length: 60 }, (_, i) => {
    const ok = status === 'offline' ? i < 40 : status === 'degraded' ? i % 7 !== 0 : true;
    const rtt = ok ? Math.round((4 + seed + 3 * Math.sin((i + seed) / 4)) * 100) / 100 : null;
    return { t: NOW - (60 - i) * 3000, ok, rttMs: rtt, status: ok ? 'Success' : 'TimedOut', mode: 'icmp' as const };
  });
}

function host(networkId: string, ip: string, n: number, status: HostStatus, extra: Partial<HostRecord> = {}): HostRecord {
  const recentSamples = samples(n, status);
  const ok = recentSamples.filter((s) => s.ok);
  const stats = {
    ...createInitialStats(),
    sent: recentSamples.length,
    received: ok.length,
    lost: recentSamples.length - ok.length,
    lossPct: Math.round(((recentSamples.length - ok.length) / recentSamples.length) * 1000) / 10,
    lastRttMs: recentSamples.at(-1)!.rttMs,
    avgRttMs: ok.length ? Math.round((ok.reduce((a, s) => a + (s.rttMs ?? 0), 0) / ok.length) * 100) / 100 : null,
    consecutiveFailures: status === 'offline' ? 20 : 0,
    lastSeenAt: NOW - (status === 'offline' ? 60_000 : 1000),
    lastResponderTtl: 64,
  };
  return {
    id: `${networkId}::${ip}`,
    networkId,
    ip,
    mac: `3C:22:FB:00:00:${String(n).padStart(2, '0')}`,
    vendor: 'Apple, Inc.',
    hostname: `device-${n}`,
    tags: n % 3 === 0 ? ['lab'] : [],
    deviceClass: (['router', 'server', 'windows', 'apple', 'iot', 'printer'] as const)[n % 6],
    status,
    trusted: n % 4 !== 0,
    pinned: n < 3,
    muted: false,
    monitoringEnabled: true,
    discoveredBy: ['arp', 'icmp'],
    ports: n === 2 ? [{ port: 443, protocol: 'tcp', service: 'https', open: true, rttMs: 3 }] : [],
    probe: createDefaultProbe(DEFAULT_SETTINGS, '192.168.1.50'),
    stats,
    recentSamples,
    ...extra,
  };
}

export function buildFixtureState(overrides: Partial<BootstrapState> = {}): BootstrapState {
  const lan = network('net-lan', 'Home LAN', 'local', '192.168.1.0/24', '#22d3a7', {
    isSystemManaged: true,
    interfaceId: adapter.id,
    interfaceName: adapter.name,
    sourceIp: '192.168.1.50',
    gatewayIp: '192.168.1.1',
    broadcastIp: '192.168.1.255',
  });
  const lab = network('net-lab', 'Lab /22', 'custom', '10.30.0.0/22', '#a78bfa', {
    scanStatus: 'scanning',
    scanProgress: 48,
    scanStage: 'Sweeping 513-768 of 1,022 addresses · 3 found',
  });
  const wan = network('net-wan', 'WAN & Uplinks', 'wan', 'Internet', '#38bdf8');

  const statuses: HostStatus[] = ['online', 'online', 'degraded', 'online', 'offline', 'online', 'degraded', 'online', 'unknown', 'online'];
  const hosts: HostRecord[] = statuses.map((st, i) =>
    host(
      lan.id,
      `192.168.1.${i + 1}`,
      i + 1,
      st,
      i === 0
        ? {
            alias: 'Home Router',
            ipv6Addresses: ['2001:db8::1', 'fe80::1'],
            latencyThresholdMs: 40,
            probe: { ...createDefaultProbe(DEFAULT_SETTINGS, '192.168.1.50'), intervalMs: 1000, ttl: 32 },
          }
        : {},
    ),
  );
  hosts.push(host(lab.id, '10.30.0.10', 11, 'online'));
  hosts.push(
    host(wan.id, '1.1.1.1', 12, 'online', { alias: 'Cloudflare DNS', mac: undefined, vendor: undefined, deviceClass: 'cloud' }),
    host(wan.id, '2606:4700:4700::1111', 13, 'online', {
      alias: 'Cloudflare DNS v6',
      mac: undefined,
      vendor: undefined,
      deviceClass: 'cloud',
    }),
  );

  const events: OrbEvent[] = [
    {
      id: 'ev-1',
      timestamp: NOW - 60_000,
      severity: 'critical',
      kind: 'host_down',
      networkId: lan.id,
      hostId: hosts[4].id,
      hostIp: hosts[4].ip,
      title: 'device-5 is unreachable',
      detail: '192.168.1.5 missed 3 consecutive ICMP probes',
      acknowledged: false,
    },
    {
      id: 'ev-2',
      timestamp: NOW - 300_000,
      severity: 'warning',
      kind: 'latency_spike',
      networkId: lan.id,
      hostId: hosts[2].id,
      hostIp: hosts[2].ip,
      title: 'High latency on device-3',
      detail: '192.168.1.3 measured 180 ms (threshold 120 ms)',
      acknowledged: false,
    },
    {
      id: 'ev-3',
      timestamp: NOW - 900_000,
      severity: 'info',
      kind: 'scan_completed',
      networkId: lan.id,
      title: 'Discovery complete on Home LAN',
      detail: 'Found 10 active device(s) (0 new) across 192.168.1.0/24',
      acknowledged: true,
    },
  ];

  const online = hosts.filter((h) => h.status === 'online').length;
  const degraded = hosts.filter((h) => h.status === 'degraded').length;
  const offline = hosts.filter((h) => h.status === 'offline').length;

  return {
    version: '0.1.0',
    hostname: 'TESTBOX',
    osVersion: 'Windows 10.0.26100',
    paused: false,
    adapters: [adapter],
    networks: [wan, lan, lab],
    hosts,
    events,
    alertRules: DEFAULT_ALERT_RULES,
    snapshots: [],
    settings: structuredClone(DEFAULT_SETTINGS),
    summary: {
      totalHosts: hosts.length,
      onlineHosts: online,
      degradedHosts: degraded,
      offlineHosts: offline,
      unknownHosts: hosts.length - online - degraded - offline,
      avgRttMs: 12.4,
      activeNetworks: 3,
      activeScans: 1,
      totalTxBps: adapter.txBps,
      totalRxBps: adapter.rxBps,
      unacknowledgedAlerts: 2,
    },
    tailscaleAvailable: false,
    engine: { ok: true },
    update: { channel: 'none', state: 'idle' },
    ...overrides,
  };
}

export type HostStatus = 'online' | 'degraded' | 'offline' | 'unknown';

export type ProbeMode = 'icmp' | 'tcp' | 'http' | 'dns';

export type DeviceClass =
  | 'router'
  | 'switch'
  | 'server'
  | 'windows'
  | 'apple'
  | 'linux'
  | 'mobile'
  | 'iot'
  | 'printer'
  | 'camera'
  | 'media'
  | 'nas'
  | 'vm'
  | 'vpn'
  | 'cloud'
  | 'unknown';

export type NetworkKind = 'local' | 'vpn' | 'virtual' | 'wan' | 'custom';

export type DiscoveryProfileId = 'quick' | 'standard' | 'deep' | 'stealth' | 'custom';

export type ThemeId = 'obsidian' | 'sapphire' | 'phosphor' | 'daylight';

export type ViewId = 'radar' | 'matrix' | 'discovery' | 'path' | 'events' | 'settings';

export interface NicIpv4 {
  address: string;
  mask: string;
  prefixLength: number;
  cidr: string;
  networkAddress: string;
  broadcastAddress: string;
}

export interface NetworkAdapterInfo {
  id: string;
  index: number;
  name: string;
  description: string;
  type: string;
  status: string;
  mac: string;
  speedBps: number;
  mtu: number;
  ipv4: NicIpv4[];
  ipv6: string[];
  gateways: string[];
  dnsServers: string[];
  bytesSent: number;
  bytesReceived: number;
  txBps: number;
  rxBps: number;
  packetsSent: number;
  packetsReceived: number;
  errorsIn: number;
  errorsOut: number;
  txHistory?: number[];
  rxHistory?: number[];
}

export interface NetworkGroup {
  id: string;
  name: string;
  kind: NetworkKind;
  cidr: string;
  color: string;
  interfaceId?: string;
  interfaceName?: string;
  sourceIp?: string;
  gatewayIp?: string;
  broadcastIp?: string;
  enabled: boolean;
  autoScanMinutes: number; // 0 = manual only
  scanStatus: 'idle' | 'scanning';
  scanProgress: number; // 0..100
  scanStage?: string;
  lastScanAt?: number;
  customTargets?: string[];
  isSystemManaged?: boolean;
}

export interface PortServiceInfo {
  port: number;
  protocol: 'tcp' | 'udp';
  service: string;
  open: boolean;
  rttMs?: number;
  banner?: string;
  httpStatus?: number;
  httpTitle?: string;
  httpServer?: string;
  tlsSubject?: string;
  tlsIssuer?: string;
  tlsValidTo?: string;
  tlsDaysRemaining?: number;
}

export interface ProbeConfig {
  mode: ProbeMode;
  intervalMs: number;
  timeoutMs: number;
  payloadSize: number;
  ttl: number;
  dontFragment: boolean;
  sourceIp?: string;
  tcpPort?: number;
  httpUrl?: string;
  httpExpectedStatus?: number;
  dnsQueryDomain?: string;
  dnsRecordType?: 'A' | 'AAAA' | 'TXT' | 'MX';
}

export interface ProbeSample {
  t: number; // epoch ms
  ok: boolean;
  rttMs: number | null;
  status: string;
  mode: ProbeMode;
  httpStatus?: number;
}

/** What the UI may send to change a host. null clears mutedUntil / latencyThresholdMs. */
export type HostPatch = Partial<Omit<HostRecord, 'mutedUntil' | 'latencyThresholdMs'>> & {
  mutedUntil?: number | null;
  latencyThresholdMs?: number | null;
};

/** One hour of probe results for a host. */
export interface HourlyRollup {
  /** Start of the hour, epoch ms (UTC). */
  t: number;
  sent: number;
  ok: number;
  avgRttMs: number | null;
  minRttMs: number | null;
  maxRttMs: number | null;
}

export interface HostStats {
  sent: number;
  received: number;
  lost: number;
  lossPct: number;
  lastRttMs: number | null;
  minRttMs: number | null;
  avgRttMs: number | null;
  maxRttMs: number | null;
  p95RttMs: number | null;
  jitterMs: number | null; // RFC 3550 smoothed jitter
  uptimePct: number;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastSeenAt: number | null;
  firstSeenAt: number;
  lastResponderTtl: number | null;
}

export interface HostRecord {
  id: string;
  networkId: string;
  ip: string;
  /** IPv6 addresses seen for this device's MAC in the Windows neighbour cache, most useful first. */
  ipv6Addresses?: string[];
  mac?: string;
  previousMacs?: string[];
  /** Addresses this device used before (DHCP changes), newest last. */
  previousIps?: string[];
  /** Another device now uses this record's IP; it is not probed until its MAC shows up again. */
  stale?: boolean;
  /**
   * For a device added by hand: the adapter range it was added inside, or '' when it was added outside the range
   * on purpose. Absent on devices found by discovery, and on hand-added ones saved before this was recorded.
   */
  homeRange?: string;
  vendor?: string;
  hostname?: string;
  alias?: string;
  notes?: string;
  tags: string[];
  deviceClass: DeviceClass;
  /** True once the user picks a device type by hand; discovery then leaves deviceClass alone. */
  deviceClassLocked?: boolean;
  osGuess?: string;
  status: HostStatus;
  trusted: boolean;
  pinned: boolean;
  muted: boolean;
  /** Alerts for this host are snoozed until this time (epoch ms). */
  mutedUntil?: number;
  /** "Slow" for this host: overrides the global degraded latency and the latency alert threshold. */
  latencyThresholdMs?: number;
  monitoringEnabled: boolean;
  discoveredBy: string[]; // 'icmp' | 'arp' | 'mdns' | 'ssdp' | 'netbios' | 'tailscale' | 'manual'
  mdnsServices?: string[];
  ssdpInfo?: {
    friendlyName?: string;
    manufacturer?: string;
    modelName?: string;
    server?: string;
    location?: string;
  };
  netbiosInfo?: {
    name?: string;
    workgroup?: string;
  };
  tailscaleInfo?: {
    dnsName?: string;
    os?: string;
    online?: boolean;
    relay?: string;
    direct?: boolean;
    exitNode?: boolean;
    tailscaleIps?: string[];
  };
  ports: PortServiceInfo[];
  probe: ProbeConfig;
  stats: HostStats;
  recentSamples: ProbeSample[];
}

export type EventSeverity = 'info' | 'warning' | 'critical' | 'recovery';

export type EventKind =
  | 'host_discovered'
  | 'host_down'
  | 'host_recovered'
  | 'host_degraded'
  | 'latency_spike'
  | 'packet_loss'
  | 'mac_changed'
  | 'port_changed'
  | 'tls_expiring'
  | 'nic_changed'
  | 'scan_completed'
  | 'scan_limited'
  | 'ip_changed'
  | 'engine_status'
  | 'snapshot_created';

export interface OrbEvent {
  id: string;
  timestamp: number;
  severity: EventSeverity;
  kind: EventKind;
  networkId?: string;
  hostId?: string;
  hostIp?: string;
  title: string;
  detail: string;
  acknowledged: boolean;
}

export type AlertConditionType =
  'host_offline' | 'latency_above' | 'loss_above' | 'new_unknown_device' | 'mac_changed' | 'tls_expiring_days';

export interface AlertRule {
  id: string;
  name: string;
  enabled: boolean;
  condition: AlertConditionType;
  threshold: number;
  consecutiveCount: number;
  networkId?: string; // undefined = all networks
  severity: EventSeverity;
  notifyWindows: boolean;
  notifySound: boolean;
  notifyWebhook: boolean;
  cooldownSec: number;
  lastTriggeredAt?: number;
}

export interface NetworkSnapshot {
  id: string;
  name: string;
  createdAt: number;
  networkId?: string;
  hostCount: number;
  onlineCount: number;
  hosts: Array<{
    ip: string;
    mac?: string;
    hostname?: string;
    alias?: string;
    vendor?: string;
    status: HostStatus;
    avgRttMs: number | null;
    openPorts: number[];
  }>;
}

export interface SnapshotDiff {
  snapshotId: string;
  snapshotName: string;
  comparedAt: number;
  added: Array<{ ip: string; hostname?: string; mac?: string; vendor?: string }>;
  missing: Array<{ ip: string; hostname?: string; mac?: string; vendor?: string }>;
  macChanged: Array<{ ip: string; oldMac: string; newMac: string }>;
  portChanged: Array<{ ip: string; addedPorts: number[]; removedPorts: number[] }>;
  latencyShifts: Array<{ ip: string; hostname?: string; baselineRttMs: number; currentRttMs: number; deltaMs: number }>;
}

export interface DiscoveryOptions {
  profile: DiscoveryProfileId;
  useIcmp: boolean;
  useArp: boolean;
  useMdns: boolean;
  useSsdp: boolean;
  useNetbios: boolean;
  useReverseDns: boolean;
  useTailscale: boolean;
  usePortScan: boolean;
  portPreset: 'top12' | 'infra' | 'web' | 'security' | 'custom';
  customPorts: number[];
  icmpTimeoutMs: number;
  icmpPayloadSize: number;
  icmpTtl: number;
  icmpDontFragment: boolean;
  concurrency: number;
  sourceIp?: string;
}

export interface TraceHopStats {
  hop: number;
  ip: string | null;
  hostname?: string;
  isPrivate?: boolean;
  sent: number;
  received: number;
  lossPct: number;
  lastRttMs: number | null;
  bestRttMs: number | null;
  avgRttMs: number | null;
  worstRttMs: number | null;
  jitterMs: number | null;
  responderTtl: number | null;
  status: string;
  reached: boolean;
  recentRtts: Array<number | null>;
}

export interface TraceSessionState {
  sessionId: string;
  target: string;
  resolvedIp: string | null;
  sourceIp?: string;
  running: boolean;
  cycles: number;
  reached: boolean;
  startedAt: number;
  updatedAt: number;
  hops: TraceHopStats[];
}

export interface PathMtuResult {
  target: string;
  resolvedIp: string | null;
  mtu: number | null;
  payloadSize: number | null;
  mss: number | null;
  steps: Array<{
    mtu: number;
    payloadSize: number;
    ok: boolean;
    status: string;
    rttMs: number | null;
  }>;
}

export interface HttpTimingResult {
  url: string;
  ok: boolean;
  statusCode?: number;
  statusMessage?: string;
  dnsMs: number;
  tcpMs: number;
  tlsMs: number;
  ttfbMs: number;
  totalMs: number;
  server?: string;
  title?: string;
  tlsSubject?: string;
  tlsIssuer?: string;
  tlsValidTo?: string;
  tlsDaysRemaining?: number;
  error?: string;
}

export interface DnsBenchmarkEntry {
  serverName: string;
  serverIp: string;
  domain: string;
  recordType: string;
  ok: boolean;
  rttMs: number | null;
  answers: string[];
  error?: string;
}

export interface AppSettings {
  theme: ThemeId;
  defaultProbeIntervalMs: number;
  defaultTimeoutMs: number;
  defaultPayloadSize: number;
  defaultTtl: number;
  defaultDontFragment: boolean;
  degradedRttMs: number;
  degradedLossPct: number;
  offlineAfterFailures: number;
  historyRetentionHours: number;
  /** How long hourly summaries (uptime, average latency) are kept; they back the 7- and 30-day views. */
  rollupRetentionDays: number;
  minimizeToTray: boolean;
  /** Direct-download build only: fetch new versions in the background and install them when the app closes. */
  autoUpdate: boolean;
  windowsNotifications: boolean;
  soundEnabled: boolean;
  soundVolume: number; // 0..1
  webhookUrl: string;
  webhookFormat: 'generic' | 'discord' | 'slack' | 'teams';
  discoveryDefaults: DiscoveryOptions;
  autoDiscoverOnStartup: boolean;
  quietHours: QuietHours;
}

/** Local-time window in which desktop toasts and sounds are held back. Events are still logged; webhooks still fire. */
export interface QuietHours {
  enabled: boolean;
  /** "HH:MM", 24-hour local time. */
  start: string;
  end: string;
  /** Let critical alerts (e.g. a host going down) through anyway. */
  allowCritical: boolean;
}

export interface TelemetryTickPayload {
  timestamp: number;
  paused: boolean;
  hostUpdates: Array<{
    id: string;
    status: HostStatus;
    stats: HostStats;
    /** Absent when the status changed without a new probe (e.g. the network's adapter went down). */
    latestSample?: ProbeSample;
  }>;
  summary: GlobalSummary;
}

export interface GlobalSummary {
  totalHosts: number;
  onlineHosts: number;
  degradedHosts: number;
  offlineHosts: number;
  unknownHosts: number;
  avgRttMs: number | null;
  activeNetworks: number;
  activeScans: number;
  totalTxBps: number;
  totalRxBps: number;
  unacknowledgedAlerts: number;
}

export interface BootstrapState {
  version: string;
  hostname: string;
  osVersion: string;
  paused: boolean;
  adapters: NetworkAdapterInfo[];
  networks: NetworkGroup[];
  hosts: HostRecord[];
  events: OrbEvent[];
  alertRules: AlertRule[];
  snapshots: NetworkSnapshot[];
  settings: AppSettings;
  summary: GlobalSummary;
  tailscaleAvailable: boolean;
  tailscaleError?: string;
  engine: EngineStatus;
  update: UpdateStatus;
}

/**
 * Who keeps this copy up to date.
 * - `direct`: the installer build, which updates itself.
 * - `store`: a Microsoft Store install; Windows updates it.
 * - `none`: a development or unpacked copy, or a build made without an update feed.
 */
export type UpdateChannel = 'direct' | 'store' | 'none';

export interface UpdateStatus {
  channel: UpdateChannel;
  /** `ready` means a verified installer is waiting for the app to close. */
  state: 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
  /** The newer version being downloaded or waiting to install. */
  availableVersion?: string;
  /** When the feed last answered, in ms since the epoch. */
  lastCheckedAt?: number;
  /** Why the last check or install failed, in words a user can act on. */
  error?: string;
  /** The install folder can't be written without elevation, so the update can't install silently. */
  needsAdmin?: boolean;
}

export interface EngineStatus {
  /** True while the native Win32 probe engine is running and answering. */
  ok: boolean;
  /** Why the engine is unavailable, in words a user can act on. */
  error?: string;
}

export interface NativePingResult {
  id?: string;
  target: string;
  resolvedIp: string | null;
  alive: boolean;
  status: string;
  statusCode: number;
  rttMs: number | null;
  kernelRttMs: number | null;
  responderIp: string | null;
  responderTtl: number | null;
  bytes: number;
  timestamp: number;
}

export interface NativeArpEntry {
  ip: string;
  mac: string;
  interfaceIndex?: number;
  type?: string;
  rttMs?: number;
}

export interface NativeNeighborEntry {
  /** Address without the zone suffix. */
  ip: string;
  /** Address with its zone (fe80::1%12) when it has one. */
  scopedIp: string;
  family: 4 | 6;
  mac: string | null;
  interfaceIndex: number;
  state: 'unreachable' | 'incomplete' | 'probe' | 'delay' | 'stale' | 'reachable' | 'permanent' | 'unknown';
  isRouter: boolean;
}

export interface ExportRequest {
  format: 'csv' | 'json' | 'markdown' | 'html';
  networkId?: string;
  includeEvents?: boolean;
}

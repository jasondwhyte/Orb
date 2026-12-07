import { contextBridge, ipcRenderer } from 'electron';
import type {
  AlertRule,
  AppSettings,
  BootstrapState,
  DiscoveryOptions,
  DnsBenchmarkEntry,
  ExportRequest,
  HostRecord,
  HostPatch,
  HourlyRollup,
  HttpTimingResult,
  NativePingResult,
  NetworkAdapterInfo,
  NetworkGroup,
  NetworkKind,
  NetworkSnapshot,
  OrbEvent,
  PathMtuResult,
  ProbeConfig,
  ProbeSample,
  SnapshotDiff,
  TelemetryTickPayload,
  TraceSessionState,
  UpdateStatus,
} from '../shared/types';

export interface OrbApi {
  getBootstrap: () => Promise<BootstrapState>;
  refreshAdapters: () => Promise<NetworkAdapterInfo[]>;
  setPaused: (paused: boolean) => Promise<boolean>;

  // Networks
  addNetwork: (input: {
    name: string;
    kind: NetworkKind;
    cidr: string;
    color?: string;
    sourceIp?: string;
    autoScanMinutes?: number;
    customTargets?: string[];
  }) => Promise<NetworkGroup>;
  updateNetwork: (id: string, patch: Partial<NetworkGroup>) => Promise<NetworkGroup | null>;
  deleteNetwork: (id: string) => Promise<boolean>;
  scanNetwork: (
    networkId: string,
    options?: Partial<DiscoveryOptions>,
  ) => Promise<{ foundCount: number; newCount: number; limitedNote?: string; cancelled?: boolean }>;
  scanAllNetworks: (options?: Partial<DiscoveryOptions>) => Promise<void>;
  /** Stop a running sweep after its current batch; devices found so far are kept. */
  cancelScan: (networkId: string) => Promise<boolean>;

  // Hosts
  addHost: (input: {
    networkId: string;
    ip: string;
    alias?: string;
    hostname?: string;
    tags?: string[];
    probe?: Partial<ProbeConfig>;
    pinned?: boolean;
    trusted?: boolean;
  }) => Promise<HostRecord>;
  updateHost: (id: string, patch: HostPatch) => Promise<HostRecord | null>;
  deleteHost: (id: string) => Promise<boolean>;
  deepScanHost: (hostId: string, customPorts?: number[]) => Promise<HostRecord | null>;
  pingHostNow: (hostId: string) => Promise<void>;
  getHostHistory: (hostId: string, hours?: number) => Promise<ProbeSample[]>;
  /** Hourly summaries (sent/ok/latency) for the last `days` days. */
  getHostRollups: (hostId: string, days: number) => Promise<HourlyRollup[]>;
  sendWol: (mac: string, broadcastAddress?: string) => Promise<{ ok: boolean; error?: string }>;

  // Diagnostics Workbench
  runAdhocPing: (params: {
    target: string;
    sourceIp?: string;
    timeoutMs?: number;
    payloadSize?: number;
    ttl?: number;
    dontFragment?: boolean;
    count?: number;
  }) => Promise<NativePingResult[]>;
  startTrace: (params: {
    target: string;
    sourceIp?: string;
    maxHops?: number;
    intervalMs?: number;
    payloadSize?: number;
  }) => Promise<TraceSessionState>;
  stopTrace: (sessionId: string) => Promise<void>;
  runPathMtu: (params: { target: string; sourceIp?: string; maxMtu?: number }) => Promise<PathMtuResult>;
  runHttpProbe: (url: string, timeoutMs?: number) => Promise<HttpTimingResult>;
  runDnsBenchmark: (domain: string, recordType?: 'A' | 'AAAA' | 'TXT' | 'MX') => Promise<DnsBenchmarkEntry[]>;

  // Events, Alerts & Snapshots
  upsertAlertRule: (rule: AlertRule) => Promise<AlertRule[]>;
  deleteAlertRule: (id: string) => Promise<AlertRule[]>;
  acknowledgeAllEvents: () => Promise<OrbEvent[]>;
  clearEvents: () => Promise<void>;
  testWebhook: () => Promise<{ ok: boolean; status?: number; error?: string }>;
  createSnapshot: (name: string, networkId?: string) => Promise<NetworkSnapshot>;
  deleteSnapshot: (id: string) => Promise<void>;
  diffSnapshot: (snapshotId: string) => Promise<SnapshotDiff | null>;

  // Settings, Storage & Export
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  checkForUpdates: () => Promise<UpdateStatus>;
  installUpdateNow: () => Promise<boolean>;
  getStorageStats: () => Promise<{ engine: 'sqlite' | 'json'; dbPath: string; sizeBytes: number; sampleCount: number }>;
  pruneHistory: (hours: number) => Promise<number>;
  exportReport: (req: ExportRequest) => Promise<{ saved: boolean; filePath?: string }>;

  // Windows Native Launchers & Window Controls
  launchTool: (params: {
    tool: 'rdp' | 'ssh' | 'smb' | 'http' | 'https';
    target: string;
    port?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  toggleMiniHud: () => Promise<boolean>;
  focusMainWindow: (hostId?: string) => Promise<void>;

  // Subscriptions
  onTelemetryTick: (cb: (payload: TelemetryTickPayload) => void) => () => void;
  onStateSync: (cb: (payload: { reason: string; state: BootstrapState }) => void) => () => void;
  onScanProgress: (cb: (net: NetworkGroup) => void) => () => void;
  onAdaptersUpdate: (cb: (adapters: NetworkAdapterInfo[]) => void) => () => void;
  onEvent: (cb: (payload: { event: OrbEvent; playSound: boolean }) => void) => () => void;
  onTraceUpdate: (cb: (state: TraceSessionState) => void) => () => void;
  onFocusHost: (cb: (hostId: string) => void) => () => void;
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_ev: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: OrbApi = {
  getBootstrap: () => ipcRenderer.invoke('orb:bootstrap'),
  refreshAdapters: () => ipcRenderer.invoke('orb:adapters:refresh'),
  setPaused: (paused) => ipcRenderer.invoke('orb:monitor:setPaused', paused),

  addNetwork: (input) => ipcRenderer.invoke('orb:network:add', input),
  updateNetwork: (id, patch) => ipcRenderer.invoke('orb:network:update', id, patch),
  deleteNetwork: (id) => ipcRenderer.invoke('orb:network:delete', id),
  scanNetwork: (networkId, options) => ipcRenderer.invoke('orb:network:scan', networkId, options),
  scanAllNetworks: (options) => ipcRenderer.invoke('orb:network:scanAll', options),
  cancelScan: (networkId) => ipcRenderer.invoke('orb:network:cancelScan', networkId),

  addHost: (input) => ipcRenderer.invoke('orb:host:add', input),
  updateHost: (id, patch) => ipcRenderer.invoke('orb:host:update', id, patch),
  deleteHost: (id) => ipcRenderer.invoke('orb:host:delete', id),
  deepScanHost: (hostId, customPorts) => ipcRenderer.invoke('orb:host:deepScan', hostId, customPorts),
  pingHostNow: (hostId) => ipcRenderer.invoke('orb:host:pingNow', hostId),
  getHostHistory: (hostId, hours) => ipcRenderer.invoke('orb:host:history', hostId, hours),
  getHostRollups: (hostId, days) => ipcRenderer.invoke('orb:host:rollups', hostId, days),
  sendWol: (mac, broadcastAddress) => ipcRenderer.invoke('orb:host:wol', mac, broadcastAddress),

  runAdhocPing: (params) => ipcRenderer.invoke('orb:diag:ping', params),
  startTrace: (params) => ipcRenderer.invoke('orb:diag:traceStart', params),
  stopTrace: (sessionId) => ipcRenderer.invoke('orb:diag:traceStop', sessionId),
  runPathMtu: (params) => ipcRenderer.invoke('orb:diag:pathMtu', params),
  runHttpProbe: (url, timeoutMs) => ipcRenderer.invoke('orb:diag:http', url, timeoutMs),
  runDnsBenchmark: (domain, recordType) => ipcRenderer.invoke('orb:diag:dnsBenchmark', domain, recordType),

  upsertAlertRule: (rule) => ipcRenderer.invoke('orb:alerts:upsertRule', rule),
  deleteAlertRule: (id) => ipcRenderer.invoke('orb:alerts:deleteRule', id),
  acknowledgeAllEvents: () => ipcRenderer.invoke('orb:events:ackAll'),
  clearEvents: () => ipcRenderer.invoke('orb:events:clear'),
  testWebhook: () => ipcRenderer.invoke('orb:alerts:testWebhook'),
  createSnapshot: (name, networkId) => ipcRenderer.invoke('orb:snapshot:create', name, networkId),
  deleteSnapshot: (id) => ipcRenderer.invoke('orb:snapshot:delete', id),
  diffSnapshot: (snapshotId) => ipcRenderer.invoke('orb:snapshot:diff', snapshotId),

  updateSettings: (patch) => ipcRenderer.invoke('orb:settings:update', patch),
  checkForUpdates: () => ipcRenderer.invoke('orb:update:check'),
  installUpdateNow: () => ipcRenderer.invoke('orb:update:install'),
  getStorageStats: () => ipcRenderer.invoke('orb:storage:stats'),
  pruneHistory: (hours) => ipcRenderer.invoke('orb:storage:prune', hours),
  exportReport: (req) => ipcRenderer.invoke('orb:export', req),

  launchTool: (params) => ipcRenderer.invoke('orb:win:launchTool', params),
  windowMinimize: () => ipcRenderer.invoke('orb:win:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('orb:win:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('orb:win:close'),
  toggleMiniHud: () => ipcRenderer.invoke('orb:win:toggleHud'),
  focusMainWindow: (hostId) => ipcRenderer.invoke('orb:win:focusMain', hostId),

  onTelemetryTick: (cb) => subscribe('orb:telemetry:tick', cb),
  onStateSync: (cb) => subscribe('orb:state:sync', cb),
  onScanProgress: (cb) => subscribe('orb:scan:progress', cb),
  onAdaptersUpdate: (cb) => subscribe('orb:adapters:update', cb),
  onEvent: (cb) => subscribe('orb:event:new', cb),
  onTraceUpdate: (cb) => subscribe('orb:trace:update', cb),
  onFocusHost: (cb) => subscribe('orb:focus:host', cb),
};

contextBridge.exposeInMainWorld('orb', api);

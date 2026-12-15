/**
 * Input validation for everything the renderer sends to the main process.
 * Each function returns a cleaned copy or throws an Error whose message is safe to show to the user.
 */
import type {
  AlertRule,
  AppSettings,
  DeviceClass,
  DiscoveryOptions,
  HostRecord,
  NetworkGroup,
  NetworkKind,
  ProbeConfig,
  ProbeMode,
  QuietHours,
} from './types';
import { isValidIpv4, isValidIpv6, parseCidr } from './cidr';

export const MAX_NAME_LENGTH = 80;
export const MAX_CUSTOM_TARGETS = 512;
export const MAX_SCAN_PORTS = 1024;

const NETWORK_KINDS: NetworkKind[] = ['local', 'vpn', 'virtual', 'wan', 'custom'];
const PROBE_MODES: ProbeMode[] = ['icmp', 'tcp', 'http', 'dns'];
const DNS_RECORD_TYPES = ['A', 'AAAA', 'TXT', 'MX'] as const;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62}[a-zA-Z0-9])?)*\.?$/;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function fail(message: string): never {
  throw new ValidationError(message);
}

export function isValidHostname(value: string): boolean {
  return HOSTNAME_RE.test(value) && !/^\d+(\.\d+)*$/.test(value);
}

/** An IPv4 or IPv6 address, or a DNS name. */
export function isValidHostTarget(value: string): boolean {
  const v = value.trim();
  return isValidIpv4(v) || isValidIpv6(v) || isValidHostname(v);
}

function cleanName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} is required`);
  const v = value.trim();
  if (v.length > MAX_NAME_LENGTH) fail(`${label} must be ${MAX_NAME_LENGTH} characters or fewer`);
  return v;
}

function optionalIpv4(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !isValidIpv4(value)) fail(`${label} must be an IPv4 address`);
  return value.trim();
}

function intInRange(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) fail(`${label} must be a whole number`);
  if (n < min || n > max) fail(`${label} must be between ${min} and ${max}`);
  return n;
}

function numberInRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} must be a number`);
  if (value < min || value > max) fail(`${label} must be between ${min} and ${max}`);
  return value;
}

export function validateHttpUrl(value: unknown, label = 'URL'): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} is required`);
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    fail(`${label} is not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail(`${label} must start with http:// or https://`);
  return parsed.toString();
}

export interface NetworkInput {
  name: string;
  kind: NetworkKind;
  cidr: string;
  color?: string;
  sourceIp?: string;
  autoScanMinutes?: number;
  customTargets?: string[];
}

function cleanCustomTargets(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) fail('Targets must be a list');
  const cleaned = value.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
  const bad = cleaned.find((t) => !isValidHostTarget(t));
  if (bad) fail(`"${bad.slice(0, 64)}" is not a valid IPv4 address or hostname`);
  if (cleaned.length > MAX_CUSTOM_TARGETS) fail(`A watchlist can hold at most ${MAX_CUSTOM_TARGETS} targets`);
  const unique = Array.from(new Set(cleaned));
  return unique.length > 0 ? unique : undefined;
}

export function validateNetworkInput(input: unknown): NetworkInput {
  if (!input || typeof input !== 'object') fail('Network details are missing');
  const raw = input as Record<string, unknown>;
  const name = cleanName(raw.name, 'Network name');
  const kind = raw.kind as NetworkKind;
  if (!NETWORK_KINDS.includes(kind)) fail('Network type is not recognised');

  const customTargets = cleanCustomTargets(raw.customTargets);

  if (typeof raw.cidr !== 'string') fail('Address range is required');
  const cidr = raw.cidr.trim();
  if (!customTargets) {
    if (!parseCidr(cidr)) fail('Address range must be a CIDR block such as 192.168.1.0/24');
  }

  const color = typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : undefined;
  const sourceIp = optionalIpv4(raw.sourceIp, 'Source IP');
  const autoScanMinutes =
    raw.autoScanMinutes === undefined || raw.autoScanMinutes === null ? 0 : intInRange(raw.autoScanMinutes, 'Auto-scan interval', 0, 1440);

  return { name, kind, cidr, color, sourceIp, autoScanMinutes, customTargets };
}

/** Only the fields a user can edit on an existing network; anything else is dropped. */
export function validateNetworkPatch(patch: unknown): Partial<NetworkGroup> {
  if (!patch || typeof patch !== 'object') fail('Network changes are missing');
  const raw = patch as Record<string, unknown>;
  const out: Partial<NetworkGroup> = {};
  if ('name' in raw) out.name = cleanName(raw.name, 'Network name');
  if ('kind' in raw) {
    const kind = raw.kind as NetworkKind;
    if (!NETWORK_KINDS.includes(kind)) fail('Network type is not recognised');
    out.kind = kind;
  }
  if ('customTargets' in raw) {
    out.customTargets = cleanCustomTargets(raw.customTargets);
  }
  if ('cidr' in raw) {
    if (typeof raw.cidr !== 'string') fail('Address range is required');
    const cidr = raw.cidr.trim();
    if (!out.customTargets) {
      if (!parseCidr(cidr)) fail('Address range must be a CIDR block such as 192.168.1.0/24');
    }
    out.cidr = out.customTargets ? cidr || `${out.customTargets.length} targets` : cidr;
  } else if (out.customTargets) {
    out.cidr = `${out.customTargets.length} targets`;
  }
  if ('color' in raw) {
    if (typeof raw.color !== 'string' || !HEX_COLOR_RE.test(raw.color)) fail('Colour must be a hex value such as #22d3a7');
    out.color = raw.color;
  }
  if ('enabled' in raw) out.enabled = Boolean(raw.enabled);
  if ('autoScanMinutes' in raw) out.autoScanMinutes = intInRange(raw.autoScanMinutes, 'Auto-scan interval', 0, 1440);
  if ('sourceIp' in raw) out.sourceIp = optionalIpv4(raw.sourceIp, 'Source IP');
  return out;
}

export function validateProbePatch(probe: unknown): Partial<ProbeConfig> {
  if (probe === undefined || probe === null) return {};
  if (typeof probe !== 'object') fail('Probe settings are invalid');
  const raw = probe as Record<string, unknown>;
  const out: Partial<ProbeConfig> = {};
  if (raw.mode !== undefined) {
    if (!PROBE_MODES.includes(raw.mode as ProbeMode)) fail('Probe mode is not recognised');
    out.mode = raw.mode as ProbeMode;
  }
  if (raw.intervalMs !== undefined) out.intervalMs = intInRange(raw.intervalMs, 'Probe interval (ms)', 250, 3_600_000);
  if (raw.timeoutMs !== undefined) out.timeoutMs = intInRange(raw.timeoutMs, 'Timeout (ms)', 50, 15_000);
  if (raw.payloadSize !== undefined) out.payloadSize = intInRange(raw.payloadSize, 'Payload size', 0, 65_000);
  if (raw.ttl !== undefined) out.ttl = intInRange(raw.ttl, 'TTL', 1, 255);
  if (raw.dontFragment !== undefined) out.dontFragment = Boolean(raw.dontFragment);
  if ('sourceIp' in raw) out.sourceIp = optionalIpv4(raw.sourceIp, 'Source IP');
  if (raw.tcpPort !== undefined) out.tcpPort = intInRange(raw.tcpPort, 'TCP port', 1, 65_535);
  if (raw.httpUrl !== undefined && raw.httpUrl !== '') out.httpUrl = validateHttpUrl(raw.httpUrl, 'HTTP URL');
  if (raw.httpExpectedStatus !== undefined) out.httpExpectedStatus = intInRange(raw.httpExpectedStatus, 'Expected HTTP status', 100, 599);
  if (raw.dnsQueryDomain !== undefined) {
    if (typeof raw.dnsQueryDomain !== 'string' || !isValidHostname(raw.dnsQueryDomain.trim())) fail('DNS query domain is not a valid name');
    out.dnsQueryDomain = raw.dnsQueryDomain.trim();
  }
  if (raw.dnsRecordType !== undefined) {
    if (!DNS_RECORD_TYPES.includes(raw.dnsRecordType as (typeof DNS_RECORD_TYPES)[number])) fail('DNS record type is not supported');
    out.dnsRecordType = raw.dnsRecordType as ProbeConfig['dnsRecordType'];
  }
  return out;
}

export interface HostInput {
  networkId: string;
  ip: string;
  alias?: string;
  hostname?: string;
  tags: string[];
  probe: Partial<ProbeConfig>;
  pinned?: boolean;
  trusted?: boolean;
}

function cleanTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('Tags must be a list');
  return value
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean)
    .map((t) => t.slice(0, 32))
    .slice(0, 20);
}

export function validateHostInput(input: unknown): HostInput {
  if (!input || typeof input !== 'object') fail('Monitor details are missing');
  const raw = input as Record<string, unknown>;
  if (typeof raw.networkId !== 'string' || !raw.networkId) fail('Choose a network for this monitor');
  if (typeof raw.ip !== 'string' || !isValidHostTarget(raw.ip)) fail('Target must be an IPv4 or IPv6 address, or a hostname');
  const alias = raw.alias === undefined || raw.alias === '' ? undefined : cleanName(raw.alias, 'Alias');
  const hostname = raw.hostname === undefined || raw.hostname === '' ? undefined : cleanName(raw.hostname, 'Hostname');
  return {
    networkId: raw.networkId,
    ip: raw.ip.trim(),
    alias,
    hostname,
    tags: cleanTags(raw.tags),
    probe: validateProbePatch(raw.probe),
    pinned: raw.pinned === undefined ? undefined : Boolean(raw.pinned),
    trusted: raw.trusted === undefined ? undefined : Boolean(raw.trusted),
  };
}

const DEVICE_CLASSES = new Set<DeviceClass>([
  'router',
  'switch',
  'server',
  'windows',
  'apple',
  'linux',
  'mobile',
  'iot',
  'printer',
  'camera',
  'media',
  'nas',
  'vm',
  'vpn',
  'cloud',
  'unknown',
]);

/** Only the fields a user can edit on an existing host; telemetry, ids and discovery data are dropped. */
export function validateHostPatch(patch: unknown): Partial<HostRecord> {
  if (!patch || typeof patch !== 'object') fail('Host changes are missing');
  const raw = patch as Record<string, unknown>;
  const out: Partial<HostRecord> = {};
  if ('alias' in raw) out.alias = raw.alias === undefined || raw.alias === '' ? undefined : cleanName(raw.alias, 'Alias');
  if ('notes' in raw) {
    if (raw.notes !== undefined && typeof raw.notes !== 'string') fail('Notes must be text');
    out.notes = typeof raw.notes === 'string' ? raw.notes.slice(0, 2000) : undefined;
  }
  if ('tags' in raw) out.tags = cleanTags(raw.tags);
  if ('deviceClass' in raw) {
    if (typeof raw.deviceClass !== 'string' || !DEVICE_CLASSES.has(raw.deviceClass as DeviceClass)) fail('Device type is not recognised');
    out.deviceClass = raw.deviceClass as HostRecord['deviceClass'];
  }
  for (const key of ['trusted', 'pinned', 'muted', 'monitoringEnabled'] as const) {
    if (key in raw) out[key] = Boolean(raw[key]);
  }
  if ('probe' in raw) out.probe = validateProbePatch(raw.probe) as ProbeConfig;
  // null clears these two.
  if ('mutedUntil' in raw) {
    out.mutedUntil =
      raw.mutedUntil === null || raw.mutedUntil === undefined
        ? undefined
        : numberInRange(raw.mutedUntil, 'Snooze end', 0, Date.now() + MAX_SNOOZE_MS);
  }
  if ('latencyThresholdMs' in raw) {
    out.latencyThresholdMs =
      raw.latencyThresholdMs === null || raw.latencyThresholdMs === undefined || raw.latencyThresholdMs === ''
        ? undefined
        : intInRange(raw.latencyThresholdMs, 'Slow above (ms)', 1, 60_000);
  }
  return out;
}

const DISCOVERY_PROFILES = ['quick', 'standard', 'deep', 'stealth', 'custom'] as const;
const PORT_PRESET_IDS = ['top12', 'infra', 'web', 'security', 'custom'] as const;
const DISCOVERY_FLAGS = [
  'useIcmp',
  'useArp',
  'useMdns',
  'useSsdp',
  'useNetbios',
  'useReverseDns',
  'useTailscale',
  'usePortScan',
  'icmpDontFragment',
] as const;

function clampedInt(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} must be a number`);
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Sweep options as sent with a sweep request or saved as the defaults. Only known options come through, each of
 * the right type; numbers outside what the engine accepts are pulled into range, as the engine itself would.
 */
export function validateDiscoveryOptions(value: unknown): Partial<DiscoveryOptions> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) fail('Sweep options are invalid');
  const raw = value as Record<string, unknown>;
  const out: Partial<DiscoveryOptions> = {};
  if (raw.profile !== undefined) {
    if (!DISCOVERY_PROFILES.includes(raw.profile as (typeof DISCOVERY_PROFILES)[number])) fail('Sweep profile is not recognised');
    out.profile = raw.profile as DiscoveryOptions['profile'];
  }
  for (const key of DISCOVERY_FLAGS) {
    if (raw[key] !== undefined) out[key] = Boolean(raw[key]);
  }
  if (raw.portPreset !== undefined) {
    if (!PORT_PRESET_IDS.includes(raw.portPreset as (typeof PORT_PRESET_IDS)[number])) fail('Port list is not recognised');
    out.portPreset = raw.portPreset as DiscoveryOptions['portPreset'];
  }
  if (raw.customPorts !== undefined) {
    // The Lab sends its whole port box with every sweep, whichever port list is chosen, so a long one is cut to
    // what one scan takes rather than refused.
    const ports = Array.isArray(raw.customPorts) ? raw.customPorts.slice(0, MAX_SCAN_PORTS) : raw.customPorts;
    out.customPorts = validatePortList(ports) ?? [];
  }
  if (raw.icmpTimeoutMs !== undefined) out.icmpTimeoutMs = clampedInt(raw.icmpTimeoutMs, 'Ping timeout (ms)', 50, 15_000);
  if (raw.icmpPayloadSize !== undefined) out.icmpPayloadSize = clampedInt(raw.icmpPayloadSize, 'Ping payload size', 0, 65_000);
  if (raw.icmpTtl !== undefined) out.icmpTtl = clampedInt(raw.icmpTtl, 'Ping TTL', 1, 255);
  if (raw.concurrency !== undefined) out.concurrency = clampedInt(raw.concurrency, 'Parallel probes', 1, 256);
  if ('sourceIp' in raw) out.sourceIp = optionalIpv4(raw.sourceIp, 'Source IP');
  return out;
}

const THEMES = ['obsidian', 'sapphire', 'phosphor', 'daylight'];
const SETTINGS_FLAGS = [
  'defaultDontFragment',
  'minimizeToTray',
  'autoUpdate',
  'windowsNotifications',
  'soundEnabled',
  'autoDiscoverOnStartup',
] as const;

/** Only settings Orb knows come through, each checked; anything else in the patch is dropped rather than stored. */
export function validateSettingsPatch(patch: unknown): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object') fail('Settings are missing');
  const raw = patch as Record<string, unknown>;
  const out: Partial<AppSettings> = {};
  if (raw.theme !== undefined) {
    if (typeof raw.theme !== 'string' || !THEMES.includes(raw.theme)) fail('Theme is not recognised');
    out.theme = raw.theme as AppSettings['theme'];
  }
  if (raw.webhookUrl !== undefined) {
    if (typeof raw.webhookUrl !== 'string') fail('Webhook URL must be text');
    out.webhookUrl = raw.webhookUrl === '' ? '' : validateHttpUrl(raw.webhookUrl, 'Webhook URL');
  }
  if (raw.defaultProbeIntervalMs !== undefined)
    out.defaultProbeIntervalMs = intInRange(raw.defaultProbeIntervalMs, 'Default interval (ms)', 250, 3_600_000);
  if (raw.defaultTimeoutMs !== undefined) out.defaultTimeoutMs = intInRange(raw.defaultTimeoutMs, 'Default timeout (ms)', 50, 15_000);
  if (raw.defaultPayloadSize !== undefined) out.defaultPayloadSize = intInRange(raw.defaultPayloadSize, 'Default payload size', 0, 65_000);
  if (raw.defaultTtl !== undefined) out.defaultTtl = intInRange(raw.defaultTtl, 'Default TTL', 1, 255);
  if (raw.degradedRttMs !== undefined) out.degradedRttMs = numberInRange(raw.degradedRttMs, 'Degraded latency (ms)', 1, 60_000);
  if (raw.degradedLossPct !== undefined) out.degradedLossPct = numberInRange(raw.degradedLossPct, 'Degraded loss (%)', 0, 100);
  if (raw.offlineAfterFailures !== undefined)
    out.offlineAfterFailures = intInRange(raw.offlineAfterFailures, 'Offline after failures', 1, 100);
  if (raw.historyRetentionHours !== undefined)
    out.historyRetentionHours = numberInRange(raw.historyRetentionHours, 'History retention (hours)', 1, 24 * 365);
  if (raw.quietHours !== undefined) out.quietHours = validateQuietHours(raw.quietHours);
  if (raw.rollupRetentionDays !== undefined)
    out.rollupRetentionDays = intInRange(raw.rollupRetentionDays, 'Summary retention (days)', 7, 730);
  for (const key of SETTINGS_FLAGS) {
    if (raw[key] !== undefined) out[key] = Boolean(raw[key]);
  }
  if (raw.soundVolume !== undefined) out.soundVolume = numberInRange(raw.soundVolume, 'Sound volume', 0, 1);
  if (raw.webhookFormat !== undefined) {
    if (typeof raw.webhookFormat !== 'string' || !['generic', 'discord', 'slack', 'teams'].includes(raw.webhookFormat))
      fail('Webhook format is not supported');
    out.webhookFormat = raw.webhookFormat as AppSettings['webhookFormat'];
  }
  // A partial set of sweep defaults is merged over the saved ones by the caller.
  if (raw.discoveryDefaults !== undefined) out.discoveryDefaults = validateDiscoveryOptions(raw.discoveryDefaults) as DiscoveryOptions;
  return out;
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateQuietHours(value: unknown): QuietHours {
  if (!value || typeof value !== 'object') fail('Quiet hours are missing');
  const q = value as Record<string, unknown>;
  if (typeof q.start !== 'string' || !HHMM_RE.test(q.start)) fail('Quiet hours start must be a time like 22:00');
  if (typeof q.end !== 'string' || !HHMM_RE.test(q.end)) fail('Quiet hours end must be a time like 07:00');
  return { enabled: Boolean(q.enabled), start: q.start, end: q.end, allowCritical: Boolean(q.allowCritical) };
}

/** Longest snooze the UI offers is "until I unmute" (muted); timed snoozes are capped at 30 days. */
export const MAX_SNOOZE_MS = 30 * 24 * 3600 * 1000;

export function validateAlertRule(rule: unknown): AlertRule {
  if (!rule || typeof rule !== 'object') fail('Alert rule is missing');
  const raw = rule as AlertRule;
  if (typeof raw.id !== 'string' || !raw.id) fail('Alert rule needs an id');
  cleanName(raw.name, 'Rule name');
  if (!['host_offline', 'latency_above', 'loss_above', 'new_unknown_device', 'mac_changed', 'tls_expiring_days'].includes(raw.condition)) {
    fail('Alert condition is not recognised');
  }
  if (!['info', 'warning', 'critical', 'recovery'].includes(raw.severity)) fail('Alert severity is not recognised');
  return {
    ...raw,
    name: raw.name.trim(),
    threshold: numberInRange(raw.threshold, 'Threshold', 0, 1_000_000),
    consecutiveCount: intInRange(raw.consecutiveCount ?? 1, 'Consecutive count', 1, 1000),
    cooldownSec: intInRange(raw.cooldownSec ?? 0, 'Cooldown (seconds)', 0, 7 * 24 * 3600),
  };
}

function requireTarget(value: unknown): string {
  if (typeof value !== 'string' || !isValidHostTarget(value)) fail('Target must be an IPv4 or IPv6 address, or a host name');
  return value.trim();
}

function optionalInt(value: unknown, label: string, min: number, max: number): number | undefined {
  return value === undefined || value === null ? undefined : intInRange(value, label, min, max);
}

function paramsObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') fail('Diagnostic parameters are missing');
  return raw as Record<string, unknown>;
}

export interface PingParams {
  target: string;
  sourceIp?: string;
  timeoutMs?: number;
  payloadSize?: number;
  ttl?: number;
  dontFragment?: boolean;
  count?: number;
}

export function validatePingParams(raw: unknown): PingParams {
  const p = paramsObject(raw);
  return {
    target: requireTarget(p.target),
    sourceIp: optionalIpv4(p.sourceIp, 'Source address'),
    timeoutMs: optionalInt(p.timeoutMs, 'Timeout (ms)', 100, 10_000),
    payloadSize: optionalInt(p.payloadSize, 'Payload size', 0, 65_500),
    ttl: optionalInt(p.ttl, 'TTL', 1, 255),
    dontFragment: Boolean(p.dontFragment),
    count: optionalInt(p.count, 'Count', 1, 20),
  };
}

export interface TraceParams {
  target: string;
  sourceIp?: string;
  maxHops?: number;
  intervalMs?: number;
  payloadSize?: number;
}

export function validateTraceParams(raw: unknown): TraceParams {
  const p = paramsObject(raw);
  return {
    target: requireTarget(p.target),
    sourceIp: optionalIpv4(p.sourceIp, 'Source address'),
    maxHops: optionalInt(p.maxHops, 'Max hops', 1, 64),
    intervalMs: optionalInt(p.intervalMs, 'Interval (ms)', 500, 60_000),
    payloadSize: optionalInt(p.payloadSize, 'Payload size', 0, 65_500),
  };
}

export function validatePathMtuParams(raw: unknown): { target: string; sourceIp?: string; maxMtu?: number } {
  const p = paramsObject(raw);
  if (typeof p.target === 'string' && isValidIpv6(p.target)) fail('Path MTU discovery works over IPv4 only for now');
  return {
    target: requireTarget(p.target),
    sourceIp: optionalIpv4(p.sourceIp, 'Source address'),
    maxMtu: optionalInt(p.maxMtu, 'Max MTU', 576, 9_216),
  };
}

/** Accepts a full http(s) URL or a bare host[:port][/path], which the HTTP probe prefixes with https://. */
export function validateProbeUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail('URL is required');
  const v = value.trim();
  if (v.length > 2048) fail('URL is too long');
  return validateHttpUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
}

export function validatePortList(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) fail('Ports must be a list');
  if (value.length > MAX_SCAN_PORTS) fail(`Scan at most ${MAX_SCAN_PORTS} ports at a time`);
  return [...new Set(value.map((p) => intInRange(p, 'Port', 1, 65_535)))];
}

export function validateWakeOnLan(mac: unknown, broadcastAddress: unknown): { mac: string; broadcastAddress?: string } {
  if (typeof mac !== 'string' || mac.replace(/[^a-fA-F0-9]/g, '').length !== 12) fail('MAC address is not valid');
  return { mac, broadcastAddress: optionalIpv4(broadcastAddress, 'Broadcast address') };
}

export function validateNumber(value: unknown, label: string, min: number, max: number): number {
  return numberInRange(value, label, min, max);
}

export function validateDnsBenchmark(
  domain: unknown,
  recordType: unknown,
): { domain: string; recordType: (typeof DNS_RECORD_TYPES)[number] } {
  const d = typeof domain === 'string' && domain.trim() ? domain.trim() : 'cloudflare.com';
  if (!isValidHostname(d)) fail('Domain is not a valid host name');
  const t = recordType ?? 'A';
  if (!DNS_RECORD_TYPES.includes(t as (typeof DNS_RECORD_TYPES)[number])) fail('Record type is not supported');
  return { domain: d, recordType: t as (typeof DNS_RECORD_TYPES)[number] };
}

/** Strip the "Error invoking remote method ..." wrapper Electron adds to rejected IPC calls. */
export function friendlyIpcError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/Error invoking remote method '[^']+': (?:\w*Error: )?(.*)$/s);
  return (m ? m[1] : msg).trim();
}

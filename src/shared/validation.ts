/**
 * Input validation for everything the renderer sends to the main process.
 * Each function returns a cleaned copy or throws an Error whose message is safe to show to the user.
 */
import type { AlertRule, AppSettings, DeviceClass, HostRecord, NetworkGroup, NetworkKind, ProbeConfig, ProbeMode } from './types';
import { isValidIpv4, parseCidr } from './cidr';

export const MAX_NAME_LENGTH = 80;
export const MAX_CUSTOM_TARGETS = 512;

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

/** An IPv4 address or a DNS name. */
export function isValidHostTarget(value: string): boolean {
  const v = value.trim();
  return isValidIpv4(v) || isValidHostname(v);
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
  if (typeof raw.ip !== 'string' || !isValidHostTarget(raw.ip)) fail('Target must be an IPv4 address or hostname');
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
  return out;
}

export function validateSettingsPatch(patch: unknown): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object') fail('Settings are missing');
  const raw = { ...(patch as Record<string, unknown>) } as Partial<AppSettings> & Record<string, unknown>;
  if (raw.webhookUrl !== undefined && raw.webhookUrl !== '') raw.webhookUrl = validateHttpUrl(raw.webhookUrl, 'Webhook URL');
  if (raw.defaultProbeIntervalMs !== undefined) raw.defaultProbeIntervalMs = intInRange(raw.defaultProbeIntervalMs, 'Default interval (ms)', 250, 3_600_000);
  if (raw.defaultTimeoutMs !== undefined) raw.defaultTimeoutMs = intInRange(raw.defaultTimeoutMs, 'Default timeout (ms)', 50, 15_000);
  if (raw.defaultPayloadSize !== undefined) raw.defaultPayloadSize = intInRange(raw.defaultPayloadSize, 'Default payload size', 0, 65_000);
  if (raw.defaultTtl !== undefined) raw.defaultTtl = intInRange(raw.defaultTtl, 'Default TTL', 1, 255);
  if (raw.degradedRttMs !== undefined) raw.degradedRttMs = numberInRange(raw.degradedRttMs, 'Degraded latency (ms)', 1, 60_000);
  if (raw.degradedLossPct !== undefined) raw.degradedLossPct = numberInRange(raw.degradedLossPct, 'Degraded loss (%)', 0, 100);
  if (raw.offlineAfterFailures !== undefined) raw.offlineAfterFailures = intInRange(raw.offlineAfterFailures, 'Offline after failures', 1, 100);
  if (raw.historyRetentionHours !== undefined) raw.historyRetentionHours = numberInRange(raw.historyRetentionHours, 'History retention (hours)', 1, 24 * 365);
  if (raw.soundVolume !== undefined) raw.soundVolume = numberInRange(raw.soundVolume, 'Sound volume', 0, 1);
  if (raw.webhookFormat !== undefined && !['generic', 'discord', 'slack', 'teams'].includes(raw.webhookFormat)) fail('Webhook format is not supported');
  return raw;
}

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

/** Strip the "Error invoking remote method ..." wrapper Electron adds to rejected IPC calls. */
export function friendlyIpcError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/Error invoking remote method '[^']+': (?:\w*Error: )?(.*)$/s);
  return (m ? m[1] : msg).trim();
}

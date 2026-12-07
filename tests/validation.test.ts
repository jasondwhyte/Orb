import { describe, expect, it } from 'vitest';
import {
  friendlyIpcError,
  isValidHostTarget,
  validateAlertRule,
  validateHostInput,
  validateHostPatch,
  validateNetworkInput,
  validateNetworkPatch,
  validateProbePatch,
  validateSettingsPatch,
} from '../src/shared/validation';
import { DEFAULT_ALERT_RULES } from '../src/main/storage/database';

describe('input validation', () => {
  it('accepts IPv4 addresses and hostnames as targets, rejects junk', () => {
    expect(isValidHostTarget('192.168.1.1')).toBe(true);
    expect(isValidHostTarget('github.com')).toBe(true);
    expect(isValidHostTarget('nas.local')).toBe(true);
    expect(isValidHostTarget('999.1.1.1')).toBe(false);
    expect(isValidHostTarget('a b')).toBe(false);
    expect(isValidHostTarget('host;calc.exe')).toBe(false);
    expect(isValidHostTarget('-rf')).toBe(false);
    expect(isValidHostTarget('2606:4700:4700::1111')).toBe(true);
    expect(isValidHostTarget('fe80::1%12')).toBe(true);
  });

  it('validates new networks', () => {
    const ok = validateNetworkInput({ name: '  Lab VLAN ', kind: 'local', cidr: '10.1.2.0/24', autoScanMinutes: 5 });
    expect(ok).toMatchObject({ name: 'Lab VLAN', cidr: '10.1.2.0/24', autoScanMinutes: 5 });
    expect(() => validateNetworkInput({ name: '', kind: 'local', cidr: '10.1.2.0/24' })).toThrow('Network name is required');
    expect(() => validateNetworkInput({ name: 'x', kind: 'galaxy', cidr: '10.1.2.0/24' })).toThrow('Network type');
    expect(() => validateNetworkInput({ name: 'x', kind: 'local', cidr: '10.1.2.0' })).toThrow('CIDR block');
    expect(() => validateNetworkInput({ name: 'x', kind: 'local', cidr: '10.1.2.0/24', sourceIp: 'eth0' })).toThrow('Source IP');
    expect(() => validateNetworkInput({ name: 'x', kind: 'local', cidr: '10.1.2.0/24', autoScanMinutes: -1 })).toThrow('Auto-scan');
  });

  it('accepts a watchlist in place of a CIDR, and checks each entry', () => {
    const ok = validateNetworkInput({
      name: 'Watch',
      kind: 'custom',
      cidr: '3 targets',
      customTargets: ['1.1.1.1', 'example.com', '1.1.1.1'],
    });
    expect(ok.customTargets).toEqual(['1.1.1.1', 'example.com']);
    expect(() => validateNetworkInput({ name: 'Watch', kind: 'custom', cidr: '1 targets', customTargets: ['not valid!'] })).toThrow(
      'not a valid',
    );
  });

  it('only lets editable network fields through', () => {
    const patch = validateNetworkPatch({ autoScanMinutes: 10, enabled: false, id: 'evil', isSystemManaged: false, scanStatus: 'scanning' });
    expect(patch).toEqual({ autoScanMinutes: 10, enabled: false });
  });

  it('validates editable network fields including CIDR, kind, sourceIp, and custom targets', () => {
    const cidrPatch = validateNetworkPatch({
      name: '  Branch VLAN ',
      kind: 'vpn',
      cidr: '10.20.0.0/24',
      color: '#38bdf8',
      sourceIp: '',
      customTargets: [],
      autoScanMinutes: 15,
    });
    expect(cidrPatch).toEqual({
      name: 'Branch VLAN',
      kind: 'vpn',
      cidr: '10.20.0.0/24',
      color: '#38bdf8',
      sourceIp: undefined,
      customTargets: undefined,
      autoScanMinutes: 15,
    });

    const watchlistPatch = validateNetworkPatch({
      customTargets: ['10.0.0.1', 'server.local', '10.0.0.1'],
    });
    expect(watchlistPatch).toEqual({
      customTargets: ['10.0.0.1', 'server.local'],
      cidr: '2 targets',
    });

    expect(() => validateNetworkPatch({ cidr: 'not-a-cidr' })).toThrow('CIDR block');
    expect(() => validateNetworkPatch({ kind: 'mars' })).toThrow('Network type');
    expect(() => validateNetworkPatch({ customTargets: ['bad host!'] })).toThrow('not a valid');
    expect(() => validateNetworkPatch({ color: 'red' })).toThrow('hex value');
    expect(() => validateNetworkPatch({ sourceIp: 'eth0' })).toThrow('Source IP');
  });

  it('bounds probe settings', () => {
    expect(validateProbePatch({ mode: 'tcp', tcpPort: 443, intervalMs: 1000 })).toEqual({ mode: 'tcp', tcpPort: 443, intervalMs: 1000 });
    expect(() => validateProbePatch({ intervalMs: 10 })).toThrow('between 250');
    expect(() => validateProbePatch({ tcpPort: 70000 })).toThrow('TCP port');
    expect(() => validateProbePatch({ ttl: 0 })).toThrow('TTL');
    expect(() => validateProbePatch({ mode: 'smtp' })).toThrow('Probe mode');
    expect(() => validateProbePatch({ httpUrl: 'file:///C:/Windows/win.ini' })).toThrow('http:// or https://');
  });

  it('validates new monitors and drops unknown fields from host edits', () => {
    expect(
      validateHostInput({ networkId: 'net-wan', ip: ' 8.8.8.8 ', tags: ['dns', ''], probe: { mode: 'dns', dnsQueryDomain: 'google.com' } }),
    ).toMatchObject({
      ip: '8.8.8.8',
      tags: ['dns'],
      probe: { mode: 'dns', dnsQueryDomain: 'google.com' },
    });
    expect(() => validateHostInput({ networkId: 'net-wan', ip: 'http://x' })).toThrow('IPv4 or IPv6 address, or a hostname');
    const patch = validateHostPatch({ alias: 'Printer', stats: { sent: 0 }, ip: '6.6.6.6', deviceClass: 'printer' });
    expect(patch).toEqual({ alias: 'Printer', deviceClass: 'printer' });
    expect(() => validateHostPatch({ deviceClass: 'toaster' })).toThrow('Device type');
  });

  it('checks settings and webhook URLs', () => {
    expect(validateSettingsPatch({ webhookUrl: 'https://hooks.slack.com/services/x' }).webhookUrl).toBe(
      'https://hooks.slack.com/services/x',
    );
    expect(validateSettingsPatch({ webhookUrl: '' }).webhookUrl).toBe('');
    expect(() => validateSettingsPatch({ webhookUrl: 'ftp://x' })).toThrow('Webhook URL');
    expect(() => validateSettingsPatch({ degradedLossPct: 150 })).toThrow('Degraded loss');
    expect(() => validateSettingsPatch({ soundVolume: 2 })).toThrow('Sound volume');
  });

  it('accepts every default alert rule and rejects malformed ones', () => {
    for (const rule of DEFAULT_ALERT_RULES) expect(validateAlertRule(rule)).toMatchObject({ id: rule.id });
    expect(() => validateAlertRule({ ...DEFAULT_ALERT_RULES[0], condition: 'always' })).toThrow('condition');
    expect(() => validateAlertRule({ ...DEFAULT_ALERT_RULES[0], threshold: Number.NaN })).toThrow('Threshold');
  });

  it('turns Electron IPC errors into plain messages', () => {
    const err = new Error("Error invoking remote method 'orb:network:add': ValidationError: Network name is required");
    expect(friendlyIpcError(err)).toBe('Network name is required');
    expect(friendlyIpcError(new Error('plain'))).toBe('plain');
  });
});

describe('diagnostic input validation', () => {
  it('validates ping, trace and MTU parameters', async () => {
    const v = await import('../src/shared/validation');
    expect(v.validatePingParams({ target: ' 8.8.8.8 ', count: 4, ttl: 64, sourceIp: '' })).toMatchObject({
      target: '8.8.8.8',
      count: 4,
      ttl: 64,
      sourceIp: undefined,
    });
    expect(() => v.validatePingParams({ target: '8.8.8.8', count: 500 })).toThrow('Count must be between 1 and 20');
    expect(() => v.validatePingParams({ target: '8.8.8.8', ttl: 0 })).toThrow('TTL');
    expect(() => v.validatePingParams(null)).toThrow('Diagnostic parameters are missing');
    expect(() => v.validateTraceParams({ target: '-oProxyCommand=x' })).toThrow('Target must be');
    expect(() => v.validatePathMtuParams({ target: 'example.com', maxMtu: 100 })).toThrow('Max MTU');
    expect(v.validatePathMtuParams({ target: 'example.com' })).toMatchObject({ target: 'example.com' });
    expect(() => v.validatePathMtuParams({ target: '2001:db8::1' })).toThrow('IPv4 only');
    expect(v.validateTraceParams({ target: '2001:db8::1' })).toMatchObject({ target: '2001:db8::1' });
  });

  it('validates URLs, port lists, WoL and DNS benchmark input', async () => {
    const v = await import('../src/shared/validation');
    expect(v.validateProbeUrl('github.com')).toBe('https://github.com/');
    expect(v.validateProbeUrl('http://10.0.0.1:8080/health')).toBe('http://10.0.0.1:8080/health');
    expect(() => v.validateProbeUrl('file:///C:/Windows/win.ini')).toThrow('http:// or https://');
    expect(v.validatePortList([22, 22, 443])).toEqual([22, 443]);
    expect(v.validatePortList(undefined)).toBeUndefined();
    expect(() => v.validatePortList([0])).toThrow('Port');
    expect(() => v.validatePortList(Array.from({ length: 2000 }, (_, i) => i + 1))).toThrow('1024');
    expect(v.validateWakeOnLan('00-11-22-33-44-55', '192.168.1.255')).toMatchObject({ broadcastAddress: '192.168.1.255' });
    expect(() => v.validateWakeOnLan('00-11', undefined)).toThrow('MAC');
    expect(v.validateDnsBenchmark('', undefined)).toEqual({ domain: 'cloudflare.com', recordType: 'A' });
    expect(() => v.validateDnsBenchmark('example.com', 'ANY')).toThrow('Record type');
  });
});

describe('alert preference validation', () => {
  it('validates quiet hours and host snooze/threshold patches', async () => {
    const v = await import('../src/shared/validation');
    expect(v.validateSettingsPatch({ quietHours: { enabled: 1, start: '22:00', end: '07:30', allowCritical: 0 } })).toEqual({
      quietHours: { enabled: true, start: '22:00', end: '07:30', allowCritical: false },
    });
    expect(() => v.validateSettingsPatch({ quietHours: { enabled: true, start: '25:00', end: '07:00' } })).toThrow('start');
    expect(() => v.validateSettingsPatch({ rollupRetentionDays: 3 })).toThrow('Summary retention');

    expect(v.validateHostPatch({ mutedUntil: null, latencyThresholdMs: '' })).toEqual({
      mutedUntil: undefined,
      latencyThresholdMs: undefined,
    });
    expect('mutedUntil' in v.validateHostPatch({ mutedUntil: null })).toBe(true); // key kept so the value is cleared
    expect(v.validateHostPatch({ latencyThresholdMs: 250 })).toEqual({ latencyThresholdMs: 250 });
    expect(() => v.validateHostPatch({ mutedUntil: Date.now() + 365 * 24 * 3600 * 1000 })).toThrow('Snooze end');
    expect(() => v.validateHostPatch({ latencyThresholdMs: 0 })).toThrow('Slow above');
  });
});

describe('quiet hours window', () => {
  it('handles windows that wrap past midnight', async () => {
    const { isQuietTime } = await import('../src/shared/alerting');
    const at = (hh: number, mm = 0) => new Date(2026, 11, 1, hh, mm);
    const night = { enabled: true, start: '22:00', end: '07:00', allowCritical: false };
    expect(isQuietTime(night, at(23))).toBe(true);
    expect(isQuietTime(night, at(3))).toBe(true);
    expect(isQuietTime(night, at(7))).toBe(false);
    expect(isQuietTime(night, at(12))).toBe(false);
    const lunch = { ...night, start: '12:00', end: '13:00' };
    expect(isQuietTime(lunch, at(12, 30))).toBe(true);
    expect(isQuietTime(lunch, at(13))).toBe(false);
    expect(isQuietTime({ ...night, enabled: false }, at(23))).toBe(false);
    expect(isQuietTime({ ...night, end: '22:00' }, at(23))).toBe(false);
  });
});

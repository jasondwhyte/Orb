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
    const ok = validateNetworkInput({ name: 'Watch', kind: 'custom', cidr: '3 targets', customTargets: ['1.1.1.1', 'example.com', '1.1.1.1'] });
    expect(ok.customTargets).toEqual(['1.1.1.1', 'example.com']);
    expect(() => validateNetworkInput({ name: 'Watch', kind: 'custom', cidr: '1 targets', customTargets: ['not valid!'] })).toThrow('not a valid');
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
    expect(validateHostInput({ networkId: 'net-wan', ip: ' 8.8.8.8 ', tags: ['dns', ''], probe: { mode: 'dns', dnsQueryDomain: 'google.com' } })).toMatchObject({
      ip: '8.8.8.8',
      tags: ['dns'],
      probe: { mode: 'dns', dnsQueryDomain: 'google.com' },
    });
    expect(() => validateHostInput({ networkId: 'net-wan', ip: 'http://x' })).toThrow('IPv4 address or hostname');
    const patch = validateHostPatch({ alias: 'Printer', stats: { sent: 0 }, ip: '6.6.6.6', deviceClass: 'printer' });
    expect(patch).toEqual({ alias: 'Printer', deviceClass: 'printer' });
    expect(() => validateHostPatch({ deviceClass: 'toaster' })).toThrow('Device type');
  });

  it('checks settings and webhook URLs', () => {
    expect(validateSettingsPatch({ webhookUrl: 'https://hooks.slack.com/services/x' }).webhookUrl).toBe('https://hooks.slack.com/services/x');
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

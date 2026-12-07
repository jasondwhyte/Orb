import { describe, expect, it } from 'vitest';
import { expandTargets, ipInCidr, isPrivateIpv4, isTailscaleIp, isValidIpv4, parseCidr, smartScanCidr } from '../src/shared/cidr';

describe('IPv4 & CIDR Utilities', () => {
  it('validates IPv4 addresses accurately', () => {
    expect(isValidIpv4('192.168.50.1')).toBe(true);
    expect(isValidIpv4('0.0.0.0')).toBe(true);
    expect(isValidIpv4('255.255.255.255')).toBe(true);
    expect(isValidIpv4('256.1.1.1')).toBe(false);
    expect(isValidIpv4('192.168.1')).toBe(false);
    expect(isValidIpv4('abc.def.ghi.jkl')).toBe(false);
  });

  it('classifies private and Tailscale ranges', () => {
    expect(isPrivateIpv4('192.168.50.1')).toBe(true);
    expect(isPrivateIpv4('10.99.0.18')).toBe(true);
    expect(isPrivateIpv4('172.29.112.1')).toBe(true);
    expect(isPrivateIpv4('100.92.112.61')).toBe(true);
    expect(isPrivateIpv4('1.1.1.1')).toBe(false);
    expect(isTailscaleIp('100.92.112.61')).toBe(true);
    expect(isTailscaleIp('192.168.1.1')).toBe(false);
  });

  it('parses CIDR blocks and checks membership', () => {
    const c = parseCidr('192.168.50.117/24');
    expect(c).not.toBeNull();
    expect(c!.networkIp).toBe('192.168.50.0');
    expect(c!.broadcastIp).toBe('192.168.50.255');
    expect(c!.hostCount).toBe(254);

    expect(ipInCidr('192.168.50.1', '192.168.50.0/24')).toBe(true);
    expect(ipInCidr('192.168.51.1', '192.168.50.0/24')).toBe(false);
  });

  it('expands CIDR, dash ranges, and comma lists safely', () => {
    const r1 = expandTargets('192.168.50.1-192.168.50.5');
    expect(r1).toEqual(['192.168.50.1', '192.168.50.2', '192.168.50.3', '192.168.50.4', '192.168.50.5']);

    const r2 = expandTargets('10.0.0.10-12, 1.1.1.1');
    expect(r2).toEqual(['10.0.0.10', '10.0.0.11', '10.0.0.12', '1.1.1.1']);

    const capped = expandTargets('10.0.0.0/16', 128);
    expect(capped.length).toBe(128);
  });

  it('narrows /20 or /16 virtual subnets around the local IP for fast discovery', () => {
    expect(smartScanCidr('172.29.112.1', '172.29.112.0/20')).toBe('172.29.112.0/24');
    expect(smartScanCidr('192.168.50.117', '192.168.50.0/24')).toBe('192.168.50.0/24');
    expect(smartScanCidr('10.8.2.40', '10.8.0.0/22')).toBe('10.8.0.0/22');
    expect(smartScanCidr('10.8.2.40', '10.8.0.0/21')).toBe('10.8.2.0/24');
  });
});

describe('IPv6 helpers', () => {
  it('accepts IPv6 literals and rejects look-alikes', async () => {
    const { isValidIpv6, isValidIpAddress } = await import('../src/shared/cidr');
    for (const ok of [
      '::',
      '::1',
      '2001:db8::1',
      'fe80::1%12',
      'fe80::1%eth0',
      '2606:4700:4700::1111',
      '1:2:3:4:5:6:7:8',
      '1:2:3:4:5:6:7::',
      '::ffff:192.168.1.1',
      'FD00::ABCD',
    ]) {
      expect(isValidIpv6(ok), ok).toBe(true);
    }
    for (const bad of [
      '',
      '1.2.3.4',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
      '12345::1',
      ':1:2:3:4:5:6:7',
      'fe80::1%',
      'g::1',
      '::ffff:999.1.1.1',
      'host.example.com',
    ]) {
      expect(isValidIpv6(bad), bad).toBe(false);
    }
    expect(isValidIpAddress('10.0.0.1')).toBe(true);
    expect(isValidIpAddress('2001:db8::1')).toBe(true);
  });

  it('ranks device addresses global, unique-local, link-local and rejects multicast', async () => {
    const { ipv6Rank } = await import('../src/shared/cidr');
    expect(ipv6Rank('2001:db8::1')).toBe(0);
    expect(ipv6Rank('fd12:3456::1')).toBe(1);
    expect(ipv6Rank('fe80::1')).toBe(2);
    expect(ipv6Rank('ff02::1')).toBe(-1);
    expect(ipv6Rank('::')).toBe(-1);
  });

  it('keeps IPv6 entries in custom target lists', () => {
    expect(expandTargets('2606:4700:4700::1111, 1.1.1.1\nfe80::1%12')).toEqual(['2606:4700:4700::1111', '1.1.1.1', 'fe80::1%12']);
  });
});

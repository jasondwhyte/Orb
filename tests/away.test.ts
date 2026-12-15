import { describe, expect, it } from 'vitest';
import { homeRangeFor, isHostAway } from '../src/shared/away';

const adapterNet = { kind: 'local' as const, cidr: '10.0.0.0/24', interfaceId: '{A}' };
const found = (ip: string) => ({ ip, discoveredBy: ['arp'] });

describe('devices left on a range the adapter is no longer on', () => {
  it('is away only on a network that follows an adapter', () => {
    expect(isHostAway(found('192.168.1.9'), adapterNet)).toBe(true);
    expect(isHostAway(found('192.168.1.9'), { ...adapterNet, kind: 'virtual' })).toBe(true);
    expect(isHostAway(found('10.0.0.9'), adapterNet)).toBe(false);
    // A range the user typed in, a watchlist, the tailnet and the internet group never move.
    expect(isHostAway(found('192.168.1.9'), { kind: 'custom', cidr: '10.0.0.0/24' })).toBe(false);
    expect(isHostAway(found('192.168.1.9'), { kind: 'custom', cidr: '10.0.0.0/24', interfaceId: '{A}' })).toBe(false);
    expect(isHostAway(found('192.168.1.9'), { kind: 'custom', cidr: '3 targets', interfaceId: '{A}' })).toBe(false);
    expect(isHostAway(found('192.168.1.9'), { kind: 'vpn', cidr: '100.64.0.0/10', interfaceId: '{TS}' })).toBe(false);
    expect(isHostAway(found('192.168.1.9'), { kind: 'wan', cidr: 'Internet' })).toBe(false);
    expect(isHostAway(found('192.168.1.9'), undefined)).toBe(false);
  });

  it('never counts a name or an IPv6 address as away', () => {
    expect(isHostAway(found('printer.lan'), adapterNet)).toBe(false);
    expect(isHostAway(found('fe80::1'), adapterNet)).toBe(false);
  });

  it('goes by where a hand-added device was added', () => {
    const manual = (homeRange?: string) => ({ ip: '192.168.1.9', discoveredBy: ['manual', 'icmp'], homeRange });
    expect(isHostAway(manual('192.168.1.0/24'), adapterNet)).toBe(true);
    expect(isHostAway(manual(''), adapterNet)).toBe(false);
    expect(isHostAway(manual(undefined), adapterNet)).toBe(false);
  });

  it('records the range only for an address inside an adapter network', () => {
    expect(homeRangeFor('10.0.0.9', adapterNet)).toBe('10.0.0.0/24');
    expect(homeRangeFor('192.168.1.1', adapterNet)).toBe('');
    expect(homeRangeFor('nas.lan', adapterNet)).toBe('');
    expect(homeRangeFor('10.0.0.9', { kind: 'custom', cidr: '10.0.0.0/24' })).toBe('');
    expect(homeRangeFor('10.0.0.9', undefined)).toBe('');
  });
});

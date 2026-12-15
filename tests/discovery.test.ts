import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, makeAdapter, OFFLINE_DISCOVERY, type Harness } from './helpers/harness';
import { SCAN_ADDRESS_LIMIT } from '../src/shared/cidr';
import { MAX_IPV6_PER_HOST, ObservatoryManager } from '../src/main/discovery/manager';

describe('ObservatoryManager discovery', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
  });

  it('keeps a known host online when a rescan only sees it in the ARP cache', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.50.0/24' });
    h.observatory.upsertHost(net.id, '192.168.50.7', { mac: 'AA:BB:CC:00:00:07', status: 'online', discoveredBy: ['arp'] });
    h.native.arpTable = [{ ip: '192.168.50.7', mac: 'AA:BB:CC:00:00:07' }];

    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    const host = h.observatory.getHosts().find((x) => x.ip === '192.168.50.7')!;
    expect(host.status).toBe('online');
    expect(host.mac).toBe('AA:BB:CC:00:00:07');
  });

  it('never lets discovery overwrite a device type the user chose', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.50.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.50.8', { discoveredBy: ['arp'] });
    h.observatory.updateHost(host.id, { deviceClass: 'printer' });
    h.native.arpTable = [{ ip: '192.168.50.8', mac: 'F0:18:98:00:00:08' }]; // an Apple OUI
    h.native.alive.add('192.168.50.8');

    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.observatory.getHost(host.id)!.deviceClass).toBe('printer');
    expect(h.observatory.getHost(host.id)!.deviceClassLocked).toBe(true);

    // Choosing "unknown" hands the type back to discovery.
    h.observatory.updateHost(host.id, { deviceClass: 'unknown' });
    expect(h.observatory.getHost(host.id)!.deviceClassLocked).toBe(false);
  });

  it('editing other fields does not lock the device type', () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.50.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.50.9', { discoveredBy: ['arp'], deviceClass: 'iot' });
    h.observatory.updateHost(host.id, { alias: 'Thermostat', deviceClass: 'iot' });
    expect(h.observatory.getHost(host.id)!.deviceClassLocked).toBeFalsy();
  });

  it('treats the first sweep as a baseline and alerts on new devices after that', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    h.native.arpSweepHits = [1, 2, 3, 4, 5].map((n) => ({ ip: `192.168.60.${n}`, mac: `AA:BB:CC:00:01:0${n}` }));

    const first = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(first.newCount).toBe(5);
    expect(h.eventsOfKind('host_discovered')).toHaveLength(0);

    h.native.arpSweepHits.push({ ip: '192.168.60.99', mac: 'AA:BB:CC:00:01:99' });
    const second = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(second.newCount).toBe(1);
    expect(h.eventsOfKind('host_discovered')).toHaveLength(1);
  });

  it('follows a device to its new IP when DHCP moves it, keeping its history', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.60.5', mac: 'AA:BB:CC:00:00:05' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const before = h.observatory.getHosts().find((x) => x.ip === '192.168.60.5')!;
    h.observatory.updateHost(before.id, { alias: 'Living room TV' });

    h.native.arpSweepHits = [{ ip: '192.168.60.9', mac: 'AA:BB:CC:00:00:05' }];
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    expect(res.newCount).toBe(0);
    const after = h.observatory.getHost(before.id)!;
    expect(after.ip).toBe('192.168.60.9');
    expect(after.alias).toBe('Living room TV');
    expect(after.previousIps).toEqual(['192.168.60.5']);
    expect(h.observatory.getHosts().filter((x) => x.networkId === net.id)).toHaveLength(1);
    expect(h.eventsOfKind('host_discovered')).toHaveLength(0);
    expect(h.eventsOfKind('ip_changed')).toHaveLength(1);
  });

  it('treats a different MAC at a reused IP as a new device and parks the old record', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.60.20', mac: 'AA:BB:CC:00:00:20' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const old = h.observatory.getHosts().find((x) => x.ip === '192.168.60.20')!;

    h.native.arpSweepHits = [{ ip: '192.168.60.20', mac: 'DE:AD:BE:EF:00:20' }];
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.newCount).toBe(1);
    expect(h.observatory.getHost(old.id)!.stale).toBe(true);
    expect(h.eventsOfKind('host_discovered')).toHaveLength(1);
    expect(h.eventsOfKind('mac_changed')).toHaveLength(0);

    // The old device turns up again elsewhere: its record un-parks and moves.
    h.native.arpSweepHits = [
      { ip: '192.168.60.20', mac: 'DE:AD:BE:EF:00:20' },
      { ip: '192.168.60.33', mac: 'AA:BB:CC:00:00:20' },
    ];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.observatory.getHost(old.id)).toMatchObject({ ip: '192.168.60.33', stale: false });
  });

  it('does not collapse devices behind a Wi-Fi extender that share one MAC', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    const shared = '11:22:33:44:55:66';
    h.native.arpSweepHits = [40, 41, 42].map((n) => ({ ip: `192.168.60.${n}`, mac: shared }));
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const hosts = h.observatory.getHosts().filter((x) => x.networkId === net.id);
    expect(hosts.map((x) => x.ip).sort()).toEqual(['192.168.60.40', '192.168.60.41', '192.168.60.42']);
    expect(h.eventsOfKind('ip_changed')).toHaveLength(0);
  });

  it('keeps the ARP-spoofing guard for monitors added by hand', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    h.observatory.upsertHost(net.id, '192.168.60.1', { mac: 'AA:BB:CC:00:00:01', discoveredBy: ['manual'] });
    h.native.arpSweepHits = [{ ip: '192.168.60.1', mac: 'DE:AD:BE:EF:00:01' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('mac_changed')).toHaveLength(1);
    expect(h.observatory.getHosts().filter((x) => x.networkId === net.id)).toHaveLength(1);
  });

  it('keeps devices that share one MAC apart when only one of them is in the ARP cache', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    const shared = '11:22:33:44:55:66';
    h.native.arpSweepHits = [40, 41, 42].map((n) => ({ ip: `192.168.60.${n}`, mac: shared }));
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const byIp = () =>
      Object.fromEntries(
        h.observatory
          .getHosts()
          .filter((x) => x.networkId === net.id)
          .map((x) => [x.ip, x]),
      );
    const before = byIp();

    // Later only .42 is online, so the ARP cache (and a sweep) see one IP for the shared MAC.
    h.native.arpTable = [{ ip: '192.168.60.42', mac: shared }];
    expect(await h.observatory.reconcileFromArpCache()).toBe(0);
    h.native.arpSweepHits = [{ ip: '192.168.60.42', mac: shared }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    const after = byIp();
    expect(Object.keys(after).sort()).toEqual(['192.168.60.40', '192.168.60.41', '192.168.60.42']);
    for (const ip of Object.keys(before)) expect(after[ip].id).toBe(before[ip].id);
    expect(Object.values(after).some((x) => x.stale)).toBe(false);
    expect(h.eventsOfKind('ip_changed')).toHaveLength(0);
  });

  it('reports a MAC change at the gateway even when the new MAC is a known device', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.70.0/24' });
    h.observatory.updateNetwork(net.id, { gatewayIp: '192.168.70.1' });
    const { host: gw } = h.observatory.upsertHost(net.id, '192.168.70.1', { mac: 'AA:BB:CC:00:00:01', discoveredBy: ['arp'] });
    const { host: d } = h.observatory.upsertHost(net.id, '192.168.70.60', { mac: 'AA:BB:CC:00:00:60', discoveredBy: ['arp'] });

    // Device D starts answering for the gateway address (ARP spoofing).
    h.native.arpSweepHits = [{ ip: '192.168.70.1', mac: 'AA:BB:CC:00:00:60' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    expect(h.eventsOfKind('mac_changed')).toHaveLength(1);
    expect(h.observatory.getHost(gw.id)).toMatchObject({ ip: '192.168.70.1', mac: 'AA:BB:CC:00:00:60' });
    expect(h.observatory.getHost(d.id)!.ip).toBe('192.168.70.60');
    expect(h.eventsOfKind('ip_changed')).toHaveLength(0);
  });

  it('does not move a known device onto a monitor added by hand', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.71.0/24' });
    const { host: nas } = h.observatory.upsertHost(net.id, '192.168.71.50', { mac: 'AA:BB:CC:00:00:50', discoveredBy: ['manual'] });
    const { host: phone } = h.observatory.upsertHost(net.id, '192.168.71.70', { mac: 'AA:BB:CC:00:00:70', discoveredBy: ['arp'] });

    // The phone's new lease is the NAS's old address.
    h.native.arpSweepHits = [{ ip: '192.168.71.50', mac: 'AA:BB:CC:00:00:70' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    expect(h.observatory.getHost(phone.id)!.ip).toBe('192.168.71.70');
    expect(h.observatory.getHost(nas.id)!.ip).toBe('192.168.71.50');
    expect(h.eventsOfKind('mac_changed')).toHaveLength(1);
  });

  it('parks the other record when a device comes back to its old address', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.72.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.72.10', mac: 'AA:AA:AA:00:00:0A' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const a = h.observatory.getHosts().find((x) => x.networkId === net.id)!;

    // B takes .10 while A is away: A is parked.
    h.native.arpSweepHits = [{ ip: '192.168.72.10', mac: 'BB:BB:BB:00:00:0B' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const b = h.observatory.getHosts().find((x) => x.networkId === net.id && x.id !== a.id)!;
    expect(h.observatory.getHost(a.id)!.stale).toBe(true);

    // B leaves and A returns to .10, seen only in the ARP cache (no sweep).
    h.native.arpTable = [{ ip: '192.168.72.10', mac: 'AA:AA:AA:00:00:0A' }];
    await h.observatory.reconcileFromArpCache();
    expect(h.observatory.getHost(a.id)).toMatchObject({ ip: '192.168.72.10', stale: false });
    expect(h.observatory.getHost(b.id)!.stale).toBe(true);

    // And the same through a sweep: whoever is confirmed at the address owns it.
    h.native.arpSweepHits = [{ ip: '192.168.72.10', mac: 'BB:BB:BB:00:00:0B' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.observatory.getHost(b.id)!.stale).toBe(false);
    expect(h.observatory.getHost(a.id)!.stale).toBe(true);
  });

  it('leaves an address alone when the ARP table lists it with two MACs', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.75.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.75.10', mac: 'AA:AA:AA:00:00:0A' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const a = h.observatory.getHosts().find((x) => x.networkId === net.id)!;
    h.native.arpSweepHits = [{ ip: '192.168.75.10', mac: 'BB:BB:BB:00:00:0B' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const b = h.observatory.getHosts().find((x) => x.networkId === net.id && x.id !== a.id)!;
    h.observatory.updateHost(b.id, { status: 'online' });

    // Docked laptop: the Ethernet table has B (current), the Wi-Fi table still has A's old entry.
    for (const order of [
      [
        { ip: '192.168.75.10', mac: 'BB:BB:BB:00:00:0B' },
        { ip: '192.168.75.10', mac: 'AA:AA:AA:00:00:0A' },
      ],
      [
        { ip: '192.168.75.10', mac: 'AA:AA:AA:00:00:0A' },
        { ip: '192.168.75.10', mac: 'BB:BB:BB:00:00:0B' },
      ],
    ]) {
      h.native.arpTable = order;
      expect(await h.observatory.reconcileFromArpCache()).toBe(0);
      expect(h.observatory.getHost(a.id)!.stale).toBe(true);
      expect(h.observatory.getHost(b.id)!.stale).toBeFalsy();
      expect(h.observatory.getHost(b.id)!.status).toBe('online');
    }
  });

  it('does not deep-scan a parked record, whose address now belongs to another device', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.73.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.73.10', mac: 'AA:AA:AA:00:00:0A' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const a = h.observatory.getHosts().find((x) => x.networkId === net.id)!;
    h.native.arpSweepHits = [{ ip: '192.168.73.10', mac: 'BB:BB:BB:00:00:0B' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const b = h.observatory.getHosts().find((x) => x.networkId === net.id && x.id !== a.id)!;
    expect(h.observatory.getHost(a.id)!.stale).toBe(true);
    const countBefore = h.observatory.getHosts().length;

    await h.observatory.deepScanHost(a.id);

    expect(h.observatory.getHost(b.id)!.mac).toBe('BB:BB:BB:00:00:0B');
    expect(h.observatory.getHost(b.id)!.previousMacs ?? []).toEqual([]);
    expect(h.observatory.getHosts()).toHaveLength(countBefore);
  });

  it('follows DHCP changes from the ARP cache without sending traffic', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.60.50', { mac: 'AA:BB:CC:00:00:50', discoveredBy: ['arp'] });
    h.native.arpTable = [
      { ip: '192.168.60.77', mac: 'AA:BB:CC:00:00:50' },
      { ip: '192.168.60.78', mac: 'AA:BB:CC:00:00:99' }, // unknown device: not created
    ];
    expect(await h.observatory.reconcileFromArpCache()).toBe(1);
    expect(h.observatory.getHost(host.id)!.ip).toBe('192.168.60.77');
    expect(h.observatory.getHosts().some((x) => x.ip === '192.168.60.78')).toBe(false);
    expect(h.native.pingedTargets).toHaveLength(0);
  });

  it('says so when a large range is only partly swept, once per network', async () => {
    const net = h.observatory.addNetwork({ name: 'Campus', kind: 'custom', cidr: '10.20.0.0/16' });
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.limitedNote).toMatch(/first 4,096 of 65,534 addresses in 10\.20\.0\.0\/16/);
    expect(h.native.pingedTargets).toHaveLength(SCAN_ADDRESS_LIMIT);

    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('scan_limited')).toHaveLength(1);
  });

  it('sweeps large ranges in engine-sized chunks', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.30.0.0/22' });
    h.native.alive = new Set(['10.30.0.10', '10.30.3.200']);
    const progress: string[] = [];
    const obs = h.observatory as unknown as { onScanProgress: (n: { scanStage?: string }) => void };
    const original = obs.onScanProgress;
    obs.onScanProgress = (n) => {
      if (n.scanStage) progress.push(n.scanStage);
      original(n as never);
    };

    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.foundCount).toBe(2);
    expect(res.cancelled).toBeUndefined();
    expect(h.native.pingBatchSizes).toEqual([256, 256, 256, 254]);
    expect(h.native.arpSweepSizes).toEqual([256, 256, 256, 254]);
    expect(progress).toContain('Sweeping 769-1,022 of 1,022 addresses · 1 found');
  });

  it('says a sweep stopped when Stop comes after every address was swept', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.41.0.0/24' });
    h.native.alive = new Set(['10.41.0.10']);
    // The IPv6 neighbour read runs after the address loop, like name lookups and port checks.
    const native = h.native as unknown as { neighbors: () => Promise<unknown[]> };
    native.neighbors = async () => {
      h.observatory.cancelScan(net.id);
      return [];
    };

    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.cancelled).toBe(true);
    const ev = h.eventsOfKind('scan_completed').at(-1)!;
    expect(ev.title).toBe('Discovery stopped on Lab');
    expect(ev.detail).toBe('Swept all 254 addresses and kept 1 device(s) (1 new), but stopped before the last steps finished.');
    // Every address was swept, so it still counts as the baseline.
    expect(h.observatory.getNetworks().find((n) => n.id === net.id)!.lastScanAt).toBeDefined();
  });

  it('does not claim a sweep when a passive (stealth) run is stopped late', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.43.0.0/24' });
    h.native.arpTable = [{ ip: '10.43.0.10', mac: 'AA:AA:AA:00:00:43' }];
    const native = h.native as unknown as { neighbors: () => Promise<unknown[]> };
    native.neighbors = async () => {
      h.observatory.cancelScan(net.id);
      return [];
    };

    await h.observatory.scanNetwork(net.id, { ...OFFLINE_DISCOVERY, profile: 'stealth' });
    expect(h.native.pingBatchSizes).toEqual([]);
    const ev = h.eventsOfKind('scan_completed').at(-1)!;
    expect(ev.title).toBe('Discovery stopped on Lab');
    expect(ev.detail).toBe('Kept 1 device(s) (1 new), but stopped before the last steps finished.');
  });

  it('stops a sweep between chunks and keeps what it found', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.40.0.0/22' });
    h.native.alive = new Set(['10.40.0.10', '10.40.1.20', '10.40.3.30']);
    h.native.afterPingBatch = () => {
      if (h.native.pingBatchSizes.length === 2) expect(h.observatory.cancelScan(net.id)).toBe(true);
    };

    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.cancelled).toBe(true);
    expect(h.native.pingedTargets).toHaveLength(512);
    expect(
      h.observatory
        .getHosts()
        .map((x) => x.ip)
        .sort(),
    ).toEqual(['10.40.0.10', '10.40.1.20']);
    const stopped = h.eventsOfKind('scan_completed').at(-1)!;
    expect(stopped.title).toBe('Discovery stopped on Lab');
    expect(stopped.detail).toContain('Stopped after 512 of 1,022 addresses');

    // A stopped baseline is still a baseline, so the next full sweep doesn't flood "new device" alerts.
    const after = h.observatory.getNetworks().find((n) => n.id === net.id)!;
    expect(after.lastScanAt).toBeUndefined();
    expect(after.scanStatus).toBe('idle');
    h.native.afterPingBatch = null;
    const full = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(full.cancelled).toBeUndefined();
    expect(h.eventsOfKind('host_discovered')).toHaveLength(0);
    expect(h.observatory.getHosts()).toHaveLength(3);
  });

  it('keeps an edit made while the sweep runs, and the network can be swept again afterwards', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.41.0.0/24' });
    h.native.alive = new Set(['10.41.0.10']);
    h.native.afterPingBatch = () => {
      h.native.afterPingBatch = null;
      h.observatory.updateNetwork(net.id, { name: 'Lab bench', color: '#a78bfa' });
    };
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    const after = h.observatory.getNetworks().find((n) => n.id === net.id)!;
    expect(after).toMatchObject({ name: 'Lab bench', color: '#a78bfa', scanStatus: 'idle' });
    expect(after.lastScanAt).toBeDefined();
    expect(h.db.loadNetworks().find((n) => n.id === net.id)).toMatchObject({ name: 'Lab bench', color: '#a78bfa' });
    expect(h.eventsOfKind('scan_completed').at(-1)!.title).toBe('Baseline discovery complete on Lab bench');

    // Not stuck "scanning": a second sweep runs.
    const batchesBefore = h.native.pingBatchSizes.length;
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.native.pingBatchSizes.length).toBeGreaterThan(batchesBefore);
  });

  it('does not bring back a watchlist target removed while the sweep runs', async () => {
    const net = h.observatory.addNetwork({
      name: 'Watchlist',
      kind: 'custom',
      cidr: '2 targets',
      customTargets: ['10.60.0.1', '10.60.0.2'],
    });
    h.native.alive = new Set(['10.60.0.1', '10.60.0.2']);
    h.native.afterPingBatch = () => {
      h.native.afterPingBatch = null;
      h.observatory.updateNetwork(net.id, { customTargets: ['10.60.0.1'] });
    };
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(
      h.observatory
        .getHosts()
        .filter((x) => x.networkId === net.id)
        .map((x) => x.ip),
    ).toEqual(['10.60.0.1']);
    expect(h.db.loadHosts().filter((x) => x.networkId === net.id)).toHaveLength(1);
  });

  it('does not add devices from the old range when the range is changed while the sweep runs', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'custom', cidr: '10.61.0.0/24' });
    h.native.alive = new Set(['10.61.0.5']);
    h.native.afterPingBatch = () => {
      h.native.afterPingBatch = null;
      h.observatory.updateNetwork(net.id, { cidr: '10.62.0.0/24' });
    };
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.observatory.getHosts().filter((x) => x.networkId === net.id)).toEqual([]);
  });

  it('still finds devices on an adapter network after the adapter moved to another subnet', async () => {
    // Hyper-V / WSL switches get a new /20 at each reboot but keep their adapter id.
    h.native.interfaces = [makeAdapter({ address: '172.29.120.5', cidr: '172.29.112.0/20' })];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    h.native.interfaces = [makeAdapter({ address: '172.25.48.1', cidr: '172.25.48.0/20' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(h.observatory.getNetworks().find((n) => n.id === net.id)!.sourceIp).toBe('172.25.48.1'));

    h.native.alive = new Set(['172.25.48.10', '172.25.48.11']);
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.foundCount).toBe(2);
    expect(
      h.observatory
        .getHosts()
        .filter((x) => x.networkId === net.id)
        .map((x) => x.ip)
        .sort(),
    ).toEqual(['172.25.48.10', '172.25.48.11']);
  });

  it("keeps a watchlist sweep to the watchlist's own targets", async () => {
    const net = h.observatory.addNetwork({
      name: 'Watchlist',
      kind: 'custom',
      cidr: '1 targets',
      customTargets: ['10.63.0.1'],
    });
    h.native.alive = new Set(['10.63.0.1']);
    h.native.arpTable = [{ ip: '192.168.1.20', mac: 'AA:BB:CC:00:00:20' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(
      h.observatory
        .getHosts()
        .filter((x) => x.networkId === net.id)
        .map((x) => x.ip),
    ).toEqual(['10.63.0.1']);
  });

  it('stops a sweep when its network is deleted, without bringing the network back', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.42.0.0/22' });
    h.native.alive = new Set(['10.42.0.10', '10.42.3.30']);
    h.native.afterPingBatch = () => {
      h.native.afterPingBatch = null;
      h.observatory.deleteNetwork(net.id);
    };
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);

    expect(res.cancelled).toBe(true);
    expect(h.native.pingBatchSizes).toHaveLength(1);
    expect(h.observatory.getNetworks().some((n) => n.id === net.id)).toBe(false);
    expect(h.db.loadNetworks().some((n) => n.id === net.id)).toBe(false);
    expect(h.observatory.getHosts().filter((x) => x.networkId === net.id)).toHaveLength(0);
    expect(h.db.loadHosts().filter((x) => x.networkId === net.id)).toHaveLength(0);
    expect(h.eventsOfKind('scan_completed').filter((e) => e.networkId === net.id)).toHaveLength(0);
  });

  it('only stops a sweep that is running', () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '10.50.0.0/24' });
    expect(h.observatory.cancelScan(net.id)).toBe(false);
    expect(h.observatory.cancelScan('missing')).toBe(false);
  });

  it('narrows a big adapter subnet to the /24 around this PC and says so', async () => {
    h.native.interfaces = [makeAdapter({ address: '172.29.120.5', cidr: '172.29.112.0/20', name: 'vEthernet (WSL)', type: 'Ethernet' })];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.cidr === '172.29.112.0/20')!;
    expect(net.isSystemManaged).toBe(true);
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.limitedNote).toContain('Swept only 172.29.120.0/24');
    expect(res.limitedNote).toContain('4,094 addresses');
    expect(h.native.pingedTargets).toHaveLength(254);
  });

  it('sweeps a range the user typed in as given, even with a source adapter', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab /20', kind: 'custom', cidr: '172.29.112.0/20', sourceIp: '172.29.120.5' });
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.limitedNote).toBeUndefined();
    expect(h.native.pingedTargets).toHaveLength(4094);
  });

  describe('IPv6 neighbours', () => {
    const v6 = (ip: string, mac: string | null, state: 'reachable' | 'stale' | 'incomplete' = 'reachable') => ({
      ip,
      scopedIp: ip.startsWith('fe80') ? `${ip}%12` : ip,
      family: 6 as const,
      mac,
      interfaceIndex: 12,
      state,
      isRouter: false,
    });

    it('attaches IPv6 addresses to the device with that MAC, global first, without sending traffic', async () => {
      const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.80.0/24' });
      const { host } = h.observatory.upsertHost(net.id, '192.168.80.20', { mac: 'aa:bb:cc:00:00:20', discoveredBy: ['arp'] });
      h.native.neighborTable = [
        v6('fe80::1c2:3ff:fe04:520', 'AA:BB:CC:00:00:20'),
        v6('2001:db8::20', 'AA:BB:CC:00:00:20', 'stale'),
        v6('fd00::20', 'AA:BB:CC:00:00:20'),
        v6('2001:db8::99', 'AA:BB:CC:00:00:20', 'incomplete'), // not confirmed: skipped
        v6('ff02::1:ff04:520', '33:33:FF:04:05:20'), // multicast: skipped
        v6('2001:db8::77', 'AA:BB:CC:00:00:77'), // unknown device: not created
      ];

      expect(await h.observatory.attachIpv6Neighbors()).toBe(1);
      expect(h.observatory.getHost(host.id)!.ipv6Addresses).toEqual(['2001:db8::20', 'fd00::20', 'fe80::1c2:3ff:fe04:520']);
      expect(h.observatory.getHosts()).toHaveLength(1);
      expect(h.native.pingedTargets).toHaveLength(0);

      // Nothing changed: no write, no state broadcast.
      expect(await h.observatory.attachIpv6Neighbors()).toBe(0);
    });

    it('keeps the newest addresses first and drops the oldest past the cap', async () => {
      const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.81.0/24' });
      const { host } = h.observatory.upsertHost(net.id, '192.168.81.20', { mac: 'AA:BB:CC:00:01:20', discoveredBy: ['arp'] });
      for (let day = 1; day <= 8; day++) {
        h.native.neighborTable = [v6(`2001:db8::${day}`, 'AA:BB:CC:00:01:20')];
        await h.observatory.attachIpv6Neighbors();
      }
      const list = h.observatory.getHost(host.id)!.ipv6Addresses!;
      expect(list).toHaveLength(MAX_IPV6_PER_HOST);
      expect(list[0]).toBe('2001:db8::8');
      expect(list).not.toContain('2001:db8::1');
    });

    it('skips a MAC shared by several devices, and engines without the command', async () => {
      const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.82.0/24' });
      h.observatory.upsertHost(net.id, '192.168.82.30', { mac: 'AA:BB:CC:00:02:00', discoveredBy: ['arp'] });
      h.observatory.upsertHost(net.id, '192.168.82.31', { mac: 'AA:BB:CC:00:02:00', discoveredBy: ['arp'] });
      h.native.neighborTable = [v6('2001:db8::30', 'AA:BB:CC:00:02:00')];
      expect(await h.observatory.attachIpv6Neighbors()).toBe(0);

      h.native.neighborTable = null;
      expect(await h.observatory.attachIpv6Neighbors()).toBe(0);
    });

    it('picks up IPv6 addresses at the end of a sweep', async () => {
      const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.83.0/24' });
      h.native.arpSweepHits = [{ ip: '192.168.83.40', mac: 'AA:BB:CC:00:03:40' }];
      h.native.neighborTable = [v6('2001:db8::40', 'AA:BB:CC:00:03:40')];
      await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
      expect(h.observatory.getHosts().find((x) => x.ip === '192.168.83.40')!.ipv6Addresses).toEqual(['2001:db8::40']);
    });
  });

  it('reports a failed sweep as an event instead of failing silently', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.70.0/24' });
    h.native.failWith = 'Native engine not found';
    await expect(h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY)).rejects.toThrow('Native engine not found');
    const failed = h.fired.find((f) => f.event.title.startsWith('Discovery failed'));
    expect(failed?.event.detail).toContain('Native engine not found');
    expect(h.observatory.getNetworks().find((n) => n.id === net.id)!.scanStatus).toBe('idle');
  });

  it('creates adapter networks with periodic sweeps off, and picks up adapters that appear later', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    const lan = h.observatory.getNetworks().find((n) => n.isSystemManaged && n.kind === 'local');
    expect(lan).toBeDefined();
    expect(lan!.autoScanMinutes).toBe(0);
    expect(h.observatory.getSettings().autoDiscoverOnStartup).toBe(false);

    // Plug in a dock: a second adapter shows up while Orb is running.
    h.native.interfaces.push(
      makeAdapter({ id: '{ADAPTER-2}', name: 'Ethernet', description: 'USB-C dock', address: '10.0.5.20', cidr: '10.0.5.0/24' }),
    );
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(
      () => {
        expect(h.observatory.getNetworks().some((n) => n.cidr === '10.0.5.0/24')).toBe(true);
      },
      { timeout: 5000 },
    );
  });

  it('picks up the first adapter when Orb started with no usable network', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24', status: 'Down' })];
    await h.observatory.initialize();
    expect(h.observatory.getNetworks().some((n) => n.cidr === '192.168.1.0/24')).toBe(false);

    // Wi-Fi connects after Orb started.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(
      () => {
        expect(h.observatory.getNetworks().some((n) => n.cidr === '192.168.1.0/24')).toBe(true);
      },
      { timeout: 5000 },
    );
  });

  it("moves found devices to this PC's new address when its DHCP lease changes, so they are not probed from one it no longer has", async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.50', cidr: '192.168.1.0/24' })];
    h.native.arpTable = [{ ip: '192.168.1.10', mac: 'AA:AA:AA:00:00:10', interfaceIndex: 1, type: 'dynamic' }];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const found = h.observatory.findHost(net.id, '192.168.1.10')!;
    expect(found.probe.sourceIp).toBe('192.168.1.50');
    // A monitor the user pointed at another adapter on purpose keeps its own source.
    const { host: pinned } = h.observatory.upsertHost(net.id, '192.168.1.20', { discoveredBy: ['manual'] });
    h.observatory.updateHost(pinned.id, { probe: { ...pinned.probe, sourceIp: '10.8.0.2' } });

    h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(h.observatory.getHost(found.id)!.probe.sourceIp).toBe('192.168.1.77'));
    expect(h.observatory.getHost(pinned.id)!.probe.sourceIp).toBe('10.8.0.2');
    // Saved, so the next launch does not go back to the old address.
    expect(h.db.loadHosts().find((x) => x.id === found.id)!.probe.sourceIp).toBe('192.168.1.77');
  });

  it('saves a device whose save failed during an address change without waiting for its next probe', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.50', cidr: '192.168.1.0/24' })];
    h.native.arpTable = [{ ip: '192.168.1.10', mac: 'AA:AA:AA:00:00:10', interfaceIndex: 1, type: 'dynamic' }];
    await h.observatory.initialize();
    const host = h.observatory.getHosts().find((x) => x.ip === '192.168.1.10')!;
    // Not monitored, so no probe result will ever save it.
    host.monitoringEnabled = false;
    const saveHost = vi.spyOn(h.db, 'saveHost').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(h.observatory.getHost(host.id)!.probe.sourceIp).toBe('192.168.1.77'));
    expect(h.db.loadHosts().find((x) => x.id === host.id)!.probe.sourceIp).toBe('192.168.1.50');
    // The network's saved address stays the old one until its devices are saved. If Orb closed now, the next
    // launch would see the address change again and move the device then.
    const savedNetwork = () => h.db.loadNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    expect(savedNetwork().sourceIp).toBe('192.168.1.50');
    {
      const relaunched = new ObservatoryManager(
        h.native as never,
        h.db,
        h.alerts,
        () => {},
        () => {},
      );
      saveHost.mockRestore();
      await relaunched.initialize();
      relaunched.stop();
      expect(h.db.loadHosts().find((x) => x.id === host.id)!.probe.sourceIp).toBe('192.168.1.77');
      expect(savedNetwork().sourceIp).toBe('192.168.1.77');
    }
    // Put the disk back as the failed save left it, to follow the copy that stayed open.
    h.db.saveHost({ ...h.observatory.getHost(host.id)!, probe: { ...host.probe, sourceIp: '192.168.1.50' } });
    h.db.saveNetwork({ ...savedNetwork(), sourceIp: '192.168.1.50' });

    // The next adapter read, with nothing changed, catches both up.
    await vi.waitFor(async () => {
      await h.observatory.refreshAdapters(true);
      expect(h.db.loadHosts().find((x) => x.id === host.id)!.probe.sourceIp).toBe('192.168.1.77');
      expect(savedNetwork().sourceIp).toBe('192.168.1.77');
    });
  });

  it('moves every device to the new address even when saving fails, and tries a failed sync again', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.50', cidr: '192.168.1.0/24' })];
    h.native.arpTable = [
      { ip: '192.168.1.10', mac: 'AA:AA:AA:00:00:10', interfaceIndex: 1, type: 'dynamic' },
      { ip: '192.168.1.11', mac: 'AA:AA:AA:00:00:11', interfaceIndex: 1, type: 'dynamic' },
    ];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    const saveHost = vi.spyOn(h.db, 'saveHost').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    const saveNetwork = vi.spyOn(h.db, 'saveNetwork').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    // A device that is not monitored has no next probe to save it with.
    h.observatory.getHosts().find((x) => x.ip === '192.168.1.11')!.monitoringEnabled = false;
    try {
      h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24', gateways: ['192.168.1.1'] })];
      await h.observatory.refreshAdapters(true);
      const sources = () =>
        h.observatory
          .getHosts()
          .filter((x) => x.networkId === net.id)
          .map((x) => x.probe.sourceIp);
      await vi.waitFor(() => expect(sources()).toEqual(['192.168.1.77', '192.168.1.77']));

      // The disk recovers: the same adapter state, read again, is synced and saved this time.
      saveHost.mockRestore();
      saveNetwork.mockRestore();
      await h.observatory.refreshAdapters(true);
      await vi.waitFor(() => expect(h.db.loadNetworks().find((n) => n.id === net.id)!.gatewayIp).toBe('192.168.1.1'));
      await vi.waitFor(() =>
        expect(
          h.db
            .loadHosts()
            .filter((x) => x.networkId === net.id)
            .map((x) => x.probe.sourceIp),
        ).toEqual(['192.168.1.77', '192.168.1.77']),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it('sweeps the range the adapter is on now after it joins another network, not the one it left', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.50', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;

    // The laptop moves from home to the office Wi-Fi: same adapter, another /24.
    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(h.observatory.getNetworks().find((n) => n.id === net.id)!.cidr).toBe('10.0.0.0/24'));
    expect(h.db.loadNetworks().find((n) => n.id === net.id)!.cidr).toBe('10.0.0.0/24');

    h.native.alive = new Set(['10.0.0.9']);
    h.native.arpTable = [{ ip: '10.0.0.12', mac: 'AA:AA:AA:00:00:12', interfaceIndex: 1, type: 'dynamic' }];
    h.native.pingedTargets = [];
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.native.pingedTargets.length).toBe(254);
    expect(h.native.pingedTargets.every((ip) => ip.startsWith('10.0.0.'))).toBe(true);
    // Both the device that answered a ping and the one only in the ARP cache are in the new range.
    expect(res.foundCount).toBe(2);
  });

  it('counts devices of the range the adapter left as away, but not one added outside the range on purpose', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.initialize();
    const net = () => h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const found = h.observatory.upsertHost(net().id, '192.168.50.20', { discoveredBy: ['arp'] }).host;
    const added = h.observatory.upsertHost(net().id, '192.168.50.30', { discoveredBy: ['manual'] }).host;
    // The cable modem behind the home router, and a NAS by name: outside the range from the start.
    const modem = h.observatory.upsertHost(net().id, '192.168.1.1', { discoveredBy: ['manual'] }).host;
    const named = h.observatory.upsertHost(net().id, 'nas.home.example', { discoveredBy: ['manual'] }).host;
    // A device discovery found first and the user then added by hand: it was inside the range when they did.
    const both = h.observatory.upsertHost(net().id, '192.168.50.40', { discoveredBy: ['arp'] }).host;
    h.observatory.upsertHost(net().id, '192.168.50.40', { discoveredBy: ['manual'] });
    expect(h.observatory.getHost(both.id)!.discoveredBy).toContain('manual');
    // Its own source address, so nothing but the away bookkeeping has a reason to save it later.
    h.observatory.updateHost(added.id, { probe: { ...added.probe, sourceIp: '' } });
    const away = (id: string, m = h.observatory) =>
      m.isHostAway(
        m.getHost(id)!,
        m.getNetworks().find((n) => n.id === net().id),
      );
    for (const d of [found, added, modem, named]) expect(away(d.id)).toBe(false);
    // Where each hand-added device was added is saved with it, so it survives a restart.
    const saved = (id: string) => h.db.loadHosts().find((x) => x.id === id)!;
    expect(saved(added.id).homeRange).toBe('192.168.50.0/24');
    expect(saved(modem.id).homeRange).toBe('');
    expect(saved(found.id).homeRange).toBeUndefined();

    // A cafe whose range happens to hold the modem's address.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(net().cidr).toBe('192.168.1.0/24'));
    expect(away(found.id)).toBe(true);
    expect(away(added.id)).toBe(true);
    expect(away(modem.id)).toBe(false);
    expect(away(named.id)).toBe(false);
    expect(away(both.id)).toBe(true);

    // Orb is closed at the cafe and opened at the office: a third range, learned at launch.
    h.native.interfaces = [makeAdapter({ address: '10.20.0.5', cidr: '10.20.0.0/24' })];
    const relaunched = new ObservatoryManager(
      h.native as never,
      h.db,
      h.alerts,
      () => {},
      () => {},
    );
    await relaunched.initialize();
    try {
      expect(relaunched.getNetworks().find((n) => n.id === net().id)!.cidr).toBe('10.20.0.0/24');
      expect(away(found.id, relaunched)).toBe(true);
      expect(away(added.id, relaunched)).toBe(true);
      // Having been inside the cafe's range for a while does not make the modem one of the cafe's devices.
      expect(away(modem.id, relaunched)).toBe(false);
    } finally {
      relaunched.stop();
    }

    // Home again: nothing is away, the modem included.
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(net().cidr).toBe('192.168.50.0/24'));
    for (const d of [found, added, modem, named]) expect(away(d.id)).toBe(false);
  });

  it('judges where a hand-added device from an older version belongs by the range Orb last ran on', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.initialize();
    const netId = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!.id;
    const added = h.observatory.upsertHost(netId, '192.168.50.30', { discoveredBy: ['manual'] }).host;
    const modem = h.observatory.upsertHost(netId, '192.168.1.1', { discoveredBy: ['manual'] }).host;
    // As an older version saved them: no record of where they were added, and a source address of their own.
    for (const d of [added, modem]) {
      const legacy = { ...h.observatory.getHost(d.id)!, probe: { ...d.probe, sourceIp: '' } };
      delete legacy.homeRange;
      h.db.saveHost(legacy);
    }
    h.observatory.stop();

    // The new version first starts at a cafe whose range holds the modem's address.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24' })];
    const upgraded = new ObservatoryManager(
      h.native as never,
      h.db,
      h.alerts,
      () => {},
      () => {},
    );
    await upgraded.initialize();
    try {
      const net = upgraded.getNetworks().find((n) => n.id === netId)!;
      expect(net.cidr).toBe('192.168.1.0/24');
      expect(upgraded.isHostAway(upgraded.getHost(added.id)!, net)).toBe(true);
      expect(upgraded.isHostAway(upgraded.getHost(modem.id)!, net)).toBe(false);
      expect(h.db.loadHosts().find((x) => x.id === added.id)!.homeRange).toBe('192.168.50.0/24');
      expect(h.db.loadHosts().find((x) => x.id === modem.id)!.homeRange).toBe('');
    } finally {
      upgraded.stop();
    }
  });

  it('saves where an older hand-added device belongs even when nothing about the adapter changed', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.initialize();
    const netId = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!.id;
    const added = h.observatory.upsertHost(netId, '192.168.50.30', { discoveredBy: ['manual'] }).host;
    const legacy = { ...h.observatory.getHost(added.id)! };
    delete legacy.homeRange;
    h.db.saveHost(legacy);
    h.observatory.stop();

    const upgraded = new ObservatoryManager(
      h.native as never,
      h.db,
      h.alerts,
      () => {},
      () => {},
    );
    await upgraded.initialize();
    upgraded.stop();
    expect(h.db.loadHosts().find((x) => x.id === added.id)!.homeRange).toBe('192.168.50.0/24');
  });

  it('counts a device as away as soon as the adapter reports another range, before the network record follows', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.initialize();
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const found = h.observatory.upsertHost(net.id, '192.168.50.20', { discoveredBy: ['arp'] }).host;
    // The adapter read lands; the sync that moves the network waits on the Tailscale CLI.
    (h.observatory as unknown as { adapters: unknown }).adapters = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    expect(net.cidr).toBe('192.168.50.0/24');
    expect(h.observatory.isHostAway(found, net)).toBe(true);
  });

  it('does not deep-scan a device left on a range the adapter is no longer on', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.50.5', cidr: '192.168.50.0/24' })];
    await h.observatory.initialize();
    const net = () => h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const found = h.observatory.upsertHost(net().id, '192.168.50.20', { hostname: 'home-printer', discoveredBy: ['arp'] }).host;
    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(() => expect(net().cidr).toBe('10.0.0.0/24'));
    // A scan that went ahead would wait out its port and name lookups (about half a second at least).
    const started = Date.now();
    const res = await h.observatory.deepScanHost(found.id, [9]);
    expect(res!.id).toBe(found.id);
    expect(Date.now() - started).toBeLessThan(300);
    expect(h.observatory.getHost(found.id)!.hostname).toBe('home-printer');
  });

  it('leaves the tailnet out of a sweep of everything when Tailscale is switched off in the sweep options', async () => {
    h.native.interfaces = [
      makeAdapter({ address: '192.168.1.50', cidr: '192.168.1.0/24' }),
      makeAdapter({
        id: '{ADAPTER-TS}',
        name: 'Tailscale',
        description: 'Tailscale Tunnel',
        address: '100.101.102.103',
        cidr: '100.64.0.0/10',
      }),
    ];
    await h.observatory.initialize();
    const lan = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const tailnet = () => h.observatory.getNetworks().find((n) => n.id === 'net-tailscale')!;
    expect(tailnet()).toBeDefined();

    await h.observatory.scanAllNetworks({ ...OFFLINE_DISCOVERY, useTailscale: false });
    expect(h.observatory.getNetworks().find((n) => n.id === lan.id)!.lastScanAt).toBeDefined();
    expect(tailnet().lastScanAt).toBeUndefined();

    await h.observatory.scanAllNetworks({ ...OFFLINE_DISCOVERY, useTailscale: true });
    expect(tailnet().lastScanAt).toBeDefined();
  });

  it('picks up adapters once the engine answers, when it was unavailable at startup', async () => {
    h.native.failWith = 'Native engine not found';
    await h.observatory.initialize();
    h.native.failWith = null;
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.refreshAdapters(true);
    await vi.waitFor(
      () => {
        expect(h.observatory.getNetworks().some((n) => n.cidr === '192.168.1.0/24')).toBe(true);
      },
      { timeout: 5000 },
    );
  });

  it('edits a custom CIDR network, propagates inherited sourceIp, and re-arms truncation warnings', async () => {
    const net = h.observatory.addNetwork({
      name: 'Typo VLAN',
      kind: 'local',
      cidr: '10.20.0.0/16',
      sourceIp: '192.168.1.5',
    });
    const { host: inherited } = h.observatory.upsertHost(net.id, '10.20.0.1', { discoveredBy: ['manual'] });
    const { host: customSrc } = h.observatory.upsertHost(net.id, '10.20.0.2', {
      discoveredBy: ['manual'],
      probe: {
        mode: 'icmp',
        intervalMs: 2000,
        timeoutMs: 1200,
        payloadSize: 32,
        ttl: 128,
        dontFragment: false,
        sourceIp: '192.168.1.99',
      },
    });
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('scan_limited')).toHaveLength(1);

    const updated = h.observatory.updateNetwork(net.id, {
      name: 'Fixed VLAN 20',
      kind: 'custom',
      cidr: '10.30.0.0/16',
      color: '#a78bfa',
      sourceIp: '192.168.1.6',
      autoScanMinutes: 10,
    });
    expect(updated).toMatchObject({
      name: 'Fixed VLAN 20',
      kind: 'custom',
      cidr: '10.30.0.0/16',
      color: '#a78bfa',
      sourceIp: '192.168.1.6',
      autoScanMinutes: 10,
    });
    expect(h.observatory.getHost(inherited.id)!.probe.sourceIp).toBe('192.168.1.6');
    expect(h.observatory.getHost(customSrc.id)!.probe.sourceIp).toBe('192.168.1.99');

    // Because CIDR changed, a new sweep warns about truncation again.
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('scan_limited')).toHaveLength(2);
  });

  it('syncs hosts when editing watchlist targets and supports switching back to a CIDR', () => {
    const net = h.observatory.addNetwork({
      name: 'Watchlist',
      kind: 'custom',
      cidr: '2 targets',
      customTargets: ['10.99.0.1', '10.99.0.2'],
    });
    expect(
      h.observatory
        .getHosts()
        .map((x) => x.ip)
        .sort(),
    ).toEqual(['10.99.0.1', '10.99.0.2']);

    // Fix a typo in the watchlist: 10.99.0.2 -> 10.99.0.20
    const edited = h.observatory.updateNetwork(net.id, {
      customTargets: ['10.99.0.1', '10.99.0.20'],
      cidr: '2 targets',
    });
    expect(edited!.cidr).toBe('2 targets');
    expect(
      h.observatory
        .getHosts()
        .map((x) => x.ip)
        .sort(),
    ).toEqual(['10.99.0.1', '10.99.0.20']);

    // Clearing customTargets without supplying a valid CIDR is rejected.
    expect(() => h.observatory.updateNetwork(net.id, { customTargets: undefined })).toThrow('CIDR block');

    // Switching to a CIDR keeps targets inside the CIDR and drops ones outside it.
    const asCidr = h.observatory.updateNetwork(net.id, {
      customTargets: undefined,
      cidr: '10.99.0.0/28', // .1 is inside, .20 is outside
    });
    expect(asCidr!.cidr).toBe('10.99.0.0/28');
    expect(asCidr!.customTargets).toBeUndefined();
    expect(h.observatory.getHosts().map((x) => x.ip)).toEqual(['10.99.0.1']);
  });

  it('allows renaming system-managed networks while protecting their CIDR and interface binding', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    const lan = h.observatory.getNetworks().find((n) => n.isSystemManaged && n.kind === 'local')!;

    const updated = h.observatory.updateNetwork(lan.id, {
      name: 'Office LAN',
      color: '#f59e0b',
      autoScanMinutes: 5,
      cidr: '10.0.0.0/8',
      kind: 'custom',
      sourceIp: '10.0.0.1',
    });
    expect(updated!.name).toBe('Office LAN');
    expect(updated!.color).toBe('#f59e0b');
    expect(updated!.autoScanMinutes).toBe(5);
    expect(updated!.cidr).toBe('192.168.1.0/24');
    expect(updated!.kind).toBe('local');
    expect(updated!.sourceIp).toBe('192.168.1.5');
  });

  it('removes a deleted network together with its hosts and stored samples', async () => {
    const net = h.observatory.addNetwork({ name: 'Lab', kind: 'local', cidr: '192.168.80.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.80.2', { discoveredBy: ['manual'] });
    h.db.appendSamples([{ hostId: host.id, sample: { t: Date.now(), ok: true, rttMs: 1, status: 'Success', mode: 'icmp' } }]);
    expect(h.db.getStorageStats().sampleCount).toBe(1);

    h.observatory.deleteNetwork(net.id);
    expect(h.observatory.getHost(host.id)).toBeUndefined();
    expect(h.db.loadHosts().some((x) => x.id === host.id)).toBe(false);
    expect(h.db.getStorageStats().sampleCount).toBe(0);
  });
});

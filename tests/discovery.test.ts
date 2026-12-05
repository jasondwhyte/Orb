import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, makeAdapter, OFFLINE_DISCOVERY, type Harness } from './helpers/harness';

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

    const host = h.observatory.getHost(`${net.id}::192.168.50.7`)!;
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

  it('raises a MAC change on a known address', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.60.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.60.1', mac: 'AA:BB:CC:00:00:01' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    h.native.arpSweepHits = [{ ip: '192.168.60.1', mac: 'DE:AD:BE:EF:00:01' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('mac_changed')).toHaveLength(1);
  });

  it('says so when a large range is only partly swept, once per network', async () => {
    const net = h.observatory.addNetwork({ name: 'Campus', kind: 'custom', cidr: '10.20.0.0/16' });
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.limitedNote).toMatch(/first 512 of 65,534 addresses in 10\.20\.0\.0\/16/);
    expect(h.native.pingedTargets).toHaveLength(512);

    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.eventsOfKind('scan_limited')).toHaveLength(1);
  });

  it('explains when a big adapter subnet is narrowed to the /24 around this PC', async () => {
    const net = h.observatory.addNetwork({ name: 'WSL', kind: 'virtual', cidr: '172.29.112.0/20', sourceIp: '172.29.120.5' });
    const res = await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(res.limitedNote).toContain('Swept only 172.29.120.0/24');
    expect(res.limitedNote).toContain('4,094 addresses');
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
    await new Promise((r) => setTimeout(r, 50)); // sync runs in the background
    expect(h.observatory.getNetworks().some((n) => n.cidr === '10.0.5.0/24')).toBe(true);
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

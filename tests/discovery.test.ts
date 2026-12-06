import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    await vi.waitFor(
      () => {
        expect(h.observatory.getNetworks().some((n) => n.cidr === '10.0.5.0/24')).toBe(true);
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
    expect(h.observatory.getHosts().map((x) => x.ip).sort()).toEqual(['10.99.0.1', '10.99.0.2']);

    // Fix a typo in the watchlist: 10.99.0.2 -> 10.99.0.20
    const edited = h.observatory.updateNetwork(net.id, {
      customTargets: ['10.99.0.1', '10.99.0.20'],
      cidr: '2 targets',
    });
    expect(edited!.cidr).toBe('2 targets');
    expect(h.observatory.getHosts().map((x) => x.ip).sort()).toEqual(['10.99.0.1', '10.99.0.20']);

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

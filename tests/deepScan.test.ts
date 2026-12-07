import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, OFFLINE_DISCOVERY, type Harness } from './helpers/harness';
import { scanHostPorts } from '../src/main/discovery/ports';
import { reverseDnsLookup } from '../src/main/discovery/netbios';

vi.mock('../src/main/discovery/ports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/ports')>()),
  scanHostPorts: vi.fn(),
}));
vi.mock('../src/main/discovery/netbios', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/netbios')>()),
  probeNetbios: vi.fn(async () => null),
  reverseDnsLookup: vi.fn(async () => undefined),
}));

describe('Deep Scan', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
    vi.mocked(scanHostPorts).mockReset();
  });

  it('joins a scan that is already running instead of scanning the device twice', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.74.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.74.20', { discoveredBy: ['manual'] });
    let finish!: () => void;
    vi.mocked(scanHostPorts).mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([{ port: 22, protocol: 'tcp', open: true, service: 'ssh' }]))),
    );

    const first = h.observatory.deepScanHost(host.id);
    const second = h.observatory.deepScanHost(host.id);
    expect(scanHostPorts).toHaveBeenCalledTimes(1);
    finish();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(a!.ports.map((p) => p.port)).toEqual([22]);

    // Once it has finished, the next request scans again.
    vi.mocked(scanHostPorts).mockResolvedValue([]);
    await h.observatory.deepScanHost(host.id);
    expect(scanHostPorts).toHaveBeenCalledTimes(2);
  });

  /** Hold the port scan open until the returned function is called. */
  function holdScan(): () => void {
    let finish!: () => void;
    vi.mocked(scanHostPorts).mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([{ port: 80, protocol: 'tcp', open: true, service: 'http' }]))),
    );
    return () => finish();
  }

  it('does not bring back a device deleted while its scan ran', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.76.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.76.20', { discoveredBy: ['manual'] });
    const finish = holdScan();
    const scan = h.observatory.deepScanHost(host.id);
    h.observatory.deleteHost(host.id);
    finish();
    await scan;
    expect(h.observatory.getHosts().filter((x) => x.ip === '192.168.76.20')).toHaveLength(0);
    expect(h.db.loadHosts().filter((x) => x.ip === '192.168.76.20')).toHaveLength(0);
  });

  it('leaves nothing behind when the network is deleted while a scan runs', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.77.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.77.20', { discoveredBy: ['manual'] });
    const finish = holdScan();
    const scan = h.observatory.deepScanHost(host.id);
    h.observatory.deleteNetwork(net.id);
    finish();
    await scan;
    expect(h.db.loadHosts().filter((x) => x.networkId === net.id)).toHaveLength(0);
  });

  it("does not write the old address's results onto a device that DHCP moved during the scan", async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.79.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.79.10', mac: 'AA:AA:AA:00:00:79' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const a = h.observatory.getHosts().find((x) => x.networkId === net.id)!;

    const finish = holdScan();
    const scan = h.observatory.deepScanHost(a.id);
    expect(scanHostPorts).toHaveBeenCalledWith('192.168.79.10', expect.anything(), expect.anything());
    h.native.arpTable = [{ ip: '192.168.79.11', mac: 'AA:AA:AA:00:00:79' }];
    await h.observatory.reconcileFromArpCache();
    expect(h.observatory.getHost(a.id)!.ip).toBe('192.168.79.11');
    finish();
    await scan;

    expect(h.observatory.getHost(a.id)!.ports).toEqual([]);
    expect(h.observatory.getHosts().filter((x) => x.networkId === net.id)).toHaveLength(1);
  });

  it("does not write a parked record's scan onto the device that took its address", async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.78.0/24' });
    h.native.arpSweepHits = [{ ip: '192.168.78.10', mac: 'AA:AA:AA:00:00:0A' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    const a = h.observatory.getHosts().find((x) => x.networkId === net.id)!;

    const finish = holdScan();
    const scan = h.observatory.deepScanHost(a.id);
    // Another device takes .10 while the scan runs: A is parked.
    h.native.arpSweepHits = [{ ip: '192.168.78.10', mac: 'BB:BB:BB:00:00:0B' }];
    await h.observatory.scanNetwork(net.id, OFFLINE_DISCOVERY);
    expect(h.observatory.getHost(a.id)!.stale).toBe(true);
    finish();
    await scan;

    const b = h.observatory.getHosts().find((x) => x.networkId === net.id && x.id !== a.id)!;
    expect(b.mac).toBe('BB:BB:BB:00:00:0B');
    expect(b.previousMacs ?? []).toEqual([]);
    expect(b.ports).toEqual([]);
    expect(h.observatory.getHost(a.id)!.ports).toEqual([]);
  });
});

describe('Watchlist sweep with name lookups and port checks on', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
    vi.mocked(scanHostPorts).mockReset();
  });

  it('only looks up and port-checks its own targets, not every device in the ARP cache', async () => {
    const net = h.observatory.addNetwork({ name: 'Watchlist', kind: 'custom', cidr: '1 targets', customTargets: ['10.64.0.1'] });
    h.native.alive = new Set(['10.64.0.1']);
    h.native.arpTable = [
      { ip: '192.168.1.20', mac: 'AA:BB:CC:00:00:20' },
      { ip: '192.168.1.21', mac: 'AA:BB:CC:00:00:21' },
    ];
    vi.mocked(scanHostPorts).mockResolvedValue([]);
    vi.mocked(reverseDnsLookup).mockClear();

    const res = await h.observatory.scanNetwork(net.id, { ...OFFLINE_DISCOVERY, usePortScan: true, useReverseDns: true });
    expect(res.foundCount).toBe(1);
    expect(vi.mocked(scanHostPorts).mock.calls.map(([ip]) => ip)).toEqual(['10.64.0.1']);
    expect(vi.mocked(reverseDnsLookup).mock.calls.map(([ip]) => ip)).toEqual(['10.64.0.1']);
  });
});

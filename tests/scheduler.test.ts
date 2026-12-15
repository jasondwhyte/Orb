import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, makeAdapter, type Harness } from './helpers/harness';

// These tests run on a fake clock, which cannot wait for a real process: with the real Tailscale CLI lookup a
// network sync finishes whenever the operating system gets round to it (never, by the fake clock, on Windows).
vi.mock('../src/main/discovery/tailscale', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/tailscale')>()),
  discoverTailscalePeers: vi.fn(async () => ({ available: false, running: false, peers: [] })),
}));

describe('MonitorScheduler + alert rules (fake engine, fake clock)', () => {
  let h: Harness;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') });
    h = createHarness();
  });

  afterEach(() => {
    h.close();
    vi.useRealTimers();
  });

  /** Alert on the first missed probe, the setting under which a stray late failure is most visible. */
  function oneFailureAlerts() {
    h.observatory.updateSettings({ offlineAfterFailures: 1 });
    const rule = h.alerts.getRules().find((r) => r.condition === 'host_offline')!;
    h.alerts.upsertRule({ ...rule, threshold: 1 });
  }

  function addMonitoredHost(ip: string, intervalMs = 3000) {
    const net = h.observatory.addNetwork({ name: 'Home LAN', kind: 'local', cidr: '192.168.1.0/24' });
    const { host } = h.observatory.upsertHost(net.id, ip, { discoveredBy: ['manual'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, intervalMs } });
    return host.id;
  }

  it('computes loss, latency stats and online/degraded/offline status', async () => {
    const id = addMonitoredHost('192.168.1.10');
    h.native.alive.add('192.168.1.10');
    h.native.rttMs.set('192.168.1.10', 4);
    h.scheduler.start();

    await vi.advanceTimersByTimeAsync(30_000);
    let host = h.observatory.getHost(id)!;
    expect(host.status).toBe('online');
    expect(host.stats.lossPct).toBe(0);
    expect(host.stats.avgRttMs).toBe(4);
    expect(host.stats.sent).toBeGreaterThanOrEqual(9);

    h.native.rttMs.set('192.168.1.10', 150); // above degradedRttMs (80)
    await vi.advanceTimersByTimeAsync(3_500);
    expect(h.observatory.getHost(id)!.status).toBe('degraded');

    h.native.alive.delete('192.168.1.10');
    await vi.advanceTimersByTimeAsync(10_000); // offlineAfterFailures = 3
    host = h.observatory.getHost(id)!;
    expect(host.status).toBe('offline');
    expect(host.stats.consecutiveFailures).toBeGreaterThanOrEqual(3);
    expect(host.stats.lossPct).toBeGreaterThan(0);
  });

  it('prunes old history soon after launch, not only after a full hour of running', async () => {
    const id = addMonitoredHost('192.168.1.10', 3_600_000);
    const now = Date.now();
    h.db.appendSamples([
      { hostId: id, sample: { t: now - 48 * 3600_000, ok: true, rttMs: 3, status: 'Success', mode: 'icmp' } },
      { hostId: id, sample: { t: now - 60_000, ok: true, rttMs: 3, status: 'Success', mode: 'icmp' } },
    ]);
    h.scheduler.setPaused(true);
    h.scheduler.start();
    expect(h.db.getStorageStats().sampleCount).toBe(2);

    // A laptop that has Orb open for ten minutes at a time must still get its history trimmed.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.db.getStorageStats().sampleCount).toBe(1);
  });

  it('keeps monitoring when results cannot be saved, and saves them once the database answers again', async () => {
    const id = addMonitoredHost('192.168.1.10', 1000);
    h.native.alive.add('192.168.1.10');
    const saveHost = h.db.saveHost.bind(h.db);
    const failing = vi.spyOn(h.db, 'saveHost').mockImplementation(() => {
      throw new Error('database or disk is full');
    });
    h.scheduler.start();

    // Thrown from a timer, this would be an uncaught error in the main process on every flush.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(failing).toHaveBeenCalled();
    expect(h.observatory.getHost(id)!.status).toBe('online');
    expect(h.observatory.getHost(id)!.stats.sent).toBeGreaterThan(20);

    // Nothing new is probed from here, so only a retry of what failed can bring the saved copy up to date.
    h.scheduler.setPaused(true);
    await vi.advanceTimersByTimeAsync(5_000);
    const sent = h.observatory.getHost(id)!.stats.sent;
    expect(h.db.loadHosts().find((x) => x.id === id)!.stats.sent).toBeLessThan(sent);
    failing.mockImplementation(saveHost);
    h.scheduler.stop(); // closing Orb flushes what is still unsaved
    expect(h.db.loadHosts().find((x) => x.id === id)!.stats.sent).toBe(sent);
  });

  it('alerts once per outage instead of every cooldown, and once on recovery', async () => {
    const id = addMonitoredHost('192.168.1.20');
    h.native.alive.add('192.168.1.20');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.observatory.getHost(id)!.status).toBe('online');

    h.native.alive.delete('192.168.1.20');
    await vi.advanceTimersByTimeAsync(60 * 60_000); // down for an hour

    expect(h.eventsOfKind('host_down')).toHaveLength(1);
    // A host that is fully down is covered by the offline rule, not the packet-loss rule.
    expect(h.eventsOfKind('packet_loss')).toHaveLength(0);

    h.native.alive.add('192.168.1.20');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.eventsOfKind('host_recovered')).toHaveLength(1);

    // A second outage (after the rule's cooldown) is a new incident and alerts again.
    h.native.alive.delete('192.168.1.20');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.eventsOfKind('host_down')).toHaveLength(2);
  });

  it('never alerts on a host that has not answered once', async () => {
    addMonitoredHost('192.168.1.30');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('does not mark hosts offline when the engine itself fails', async () => {
    const id = addMonitoredHost('192.168.1.40');
    h.native.alive.add('192.168.1.40');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);

    h.native.failWith = 'Native engine exited unexpectedly';
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const host = h.observatory.getHost(id)!;
    expect(host.status).toBe('online');
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it("judges 'degraded' by the host's own latency threshold when it has one", async () => {
    const id = addMonitoredHost('192.168.1.40');
    h.native.alive.add('192.168.1.40');
    h.native.rttMs.set('192.168.1.40', 150); // above the global 80 ms
    h.observatory.updateHost(id, { latencyThresholdMs: 250 });
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(id)!.status).toBe('online');
    h.native.rttMs.set('192.168.1.40', 260);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(h.observatory.getHost(id)!.status).toBe('degraded');
  });

  it('monitors an IPv6 target like any other', async () => {
    const net = h.observatory.addNetwork({ name: 'Internet v6', kind: 'wan', cidr: 'Internet' });
    const { host } = h.observatory.upsertHost(net.id, '2606:4700:4700::1111', { discoveredBy: ['manual'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, intervalMs: 3000 } });
    h.native.alive.add('2606:4700:4700::1111');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.native.pingedTargets).toContain('2606:4700:4700::1111');
    expect(h.observatory.getHost(host.id)!.status).toBe('online');
  });

  it('keeps probing a device at its new address after DHCP moves it', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.1.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.60', { mac: 'AA:BB:CC:00:00:60', discoveredBy: ['arp'] });
    h.native.alive.add('192.168.1.60');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);

    h.native.alive.clear();
    h.native.alive.add('192.168.1.61');
    h.native.arpTable = [{ ip: '192.168.1.61', mac: 'AA:BB:CC:00:00:60' }];
    await h.observatory.reconcileFromArpCache();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)).toMatchObject({ ip: '192.168.1.61', status: 'online' });
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('parks hosts instead of alerting when their network adapter goes down', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize(); // creates the adapter-bound network and polls adapters every 2s
    h.observatory.updateNetwork('net-wan', { enabled: false }); // keep the seeded internet probes out of the test
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    h.native.alive.add('192.168.1.50');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    // Laptop leaves home: the adapter drops and nothing on that subnet answers.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24', status: 'Down' })];
    h.native.alive.clear();
    await vi.advanceTimersByTimeAsync(2_500);
    h.native.pingedTargets = [];
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(h.native.pingedTargets).not.toContain('192.168.1.50');
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.eventsOfKind('host_down')).toHaveLength(0);

    // Back home: probing resumes on its own.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    h.native.alive.add('192.168.1.50');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');
  });

  it('parks the devices of the network the laptop left when it joins another Wi-Fi, and resumes them back home', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const found = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] }).host;
    const added = h.observatory.upsertHost(net.id, '192.168.1.60', { discoveredBy: ['manual'] }).host;
    // Reached through the home router on purpose: outside the range from the start.
    const routed = h.observatory.upsertHost(net.id, '172.16.9.9', { discoveredBy: ['manual'] }).host;
    h.native.alive = new Set(['192.168.1.50', '192.168.1.60', '172.16.9.9']);
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    for (const d of [found, added, routed]) expect(h.observatory.getHost(d.id)!.status).toBe('online');

    // Off to a cafe: same adapter, up, on another range. Nothing from home answers there.
    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    h.native.alive = new Set(['10.0.0.9']);
    await vi.advanceTimersByTimeAsync(2_500);
    const cafe = h.observatory.upsertHost(net.id, '10.0.0.9', { discoveredBy: ['arp'] }).host;
    h.native.pingedTargets = [];
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(h.native.pingedTargets).not.toContain('192.168.1.50');
    expect(h.native.pingedTargets).not.toContain('192.168.1.60');
    expect(h.observatory.getHost(found.id)!.status).toBe('unknown');
    expect(h.observatory.getHost(added.id)!.status).toBe('unknown');
    // The cafe's own device and the one that was never in the home range are still watched.
    expect(h.native.pingedTargets).toContain('10.0.0.9');
    expect(h.observatory.getHost(cafe.id)!.status).toBe('online');
    expect(h.native.pingedTargets).toContain('172.16.9.9');
    expect(h.eventsOfKind('host_down').map((e) => e.hostIp)).toEqual(['172.16.9.9']);

    // Back home: the home devices pick up where they left off, and the cafe's device is parked in turn.
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    h.native.alive = new Set(['192.168.1.50', '192.168.1.60']);
    await vi.advanceTimersByTimeAsync(2_500);
    h.native.pingedTargets = [];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(found.id)!.status).toBe('online');
    expect(h.observatory.getHost(added.id)!.status).toBe('online');
    expect(h.observatory.getHost(cafe.id)!.status).toBe('unknown');
    expect(h.native.pingedTargets).not.toContain('10.0.0.9');
    expect(h.eventsOfKind('host_down').map((e) => e.hostIp)).toEqual(['172.16.9.9']);
  });

  it('parks devices while the adapter is up but has no address yet', async () => {
    oneFailureAlerts();
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    h.native.alive.add('192.168.1.50');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    // Joining a Wi-Fi with a captive portal: connected, but only a self-assigned address for a while.
    h.native.interfaces = [makeAdapter({ address: '169.254.10.20', cidr: '169.254.0.0/16' })];
    await vi.advanceTimersByTimeAsync(2_500);
    h.native.alive.clear();
    h.native.pingedTargets = [];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.native.pingedTargets).not.toContain('192.168.1.50');
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('waits for a slow network sync before probing again back home, instead of probing from the address it left', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    // Like the real engine: a ping sent from an address this PC does not have gets no answer.
    const ping = h.native.pingBatch.bind(h.native);
    const sources: string[] = [];
    h.native.pingBatch = async (params) => {
      const own = h.native.interfaces[0].ipv4[0].address;
      const results = await ping(params);
      return results.map((r, i) => {
        const source = (params.targets[i] as { sourceIp?: string }).sourceIp;
        if (source) sources.push(source);
        return source && source !== own ? { ...r, alive: false, status: 'TimedOut', statusCode: 11010, rttMs: null } : r;
      });
    };
    h.native.alive.add('192.168.1.50');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)!.probe.sourceIp).toBe('10.0.0.5');

    // Home again, but the sync that moves the network back is held up (the Tailscale CLI can take 8 s).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const manager = h.observatory as unknown as { syncSystemNetworksInner: (...args: unknown[]) => Promise<void> };
    const sync = manager.syncSystemNetworksInner.bind(h.observatory);
    manager.syncSystemNetworksInner = async (...args) => {
      await held;
      return sync(...args);
    };
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    sources.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sources).not.toContain('10.0.0.5');
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');

    release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.observatory.getHost(host.id)).toMatchObject({ status: 'online', probe: { sourceIp: '192.168.1.5' } });
    expect(h.observatory.getHost(host.id)!.stats.lost).toBe(0);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('drops a ping that was in flight when the laptop joined another Wi-Fi', async () => {
    oneFailureAlerts();
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, intervalMs: 60_000 } });
    h.native.alive.add('192.168.1.50');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ping = h.native.pingBatch.bind(h.native);
    let inFlight = false;
    h.native.pingBatch = async (params) => {
      inFlight = true;
      await held;
      return ping(params);
    };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inFlight).toBe(true);

    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    h.native.alive.clear();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');

    release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.observatory.getHost(host.id)!.stats.lost).toBe(0);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('drops a ping that was in flight when the network adapter went down', async () => {
    oneFailureAlerts();
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, intervalMs: 60_000 } });
    h.native.alive.add('192.168.1.50');
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    // Hold the next ping in flight; the adapter drops before it times out.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ping = h.native.pingBatch.bind(h.native);
    let inFlight = false;
    h.native.pingBatch = async (params) => {
      inFlight = true;
      await held;
      return ping(params);
    };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inFlight).toBe(true);

    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24', status: 'Down' })];
    h.native.alive.clear();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');

    release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.observatory.getHost(host.id)!.stats.lost).toBe(0);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });
});

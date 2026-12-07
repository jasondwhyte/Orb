import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, makeAdapter, type Harness } from './helpers/harness';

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

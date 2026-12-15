import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, makeAdapter, type Harness } from './helpers/harness';
import { probeHttpTiming, probeTcpConnect } from '../src/main/monitoring/probes';

vi.mock('../src/main/monitoring/probes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/monitoring/probes')>()),
  probeTcpConnect: vi.fn(),
  probeHttpTiming: vi.fn(),
}));

// These tests run on a fake clock, which cannot wait for a real process: with the real Tailscale CLI lookup a
// network sync finishes whenever the operating system gets round to it (never, by the fake clock, on Windows).
vi.mock('../src/main/discovery/tailscale', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/tailscale')>()),
  discoverTailscalePeers: vi.fn(async () => ({ available: false, running: false, peers: [] })),
}));

describe('MonitorScheduler: results that arrive after the network went away', () => {
  let h: Harness;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') });
    h = createHarness();
  });

  afterEach(() => {
    h.close();
    vi.useRealTimers();
    vi.mocked(probeTcpConnect).mockReset();
    vi.mocked(probeHttpTiming).mockReset();
  });

  /** Alert on the first missed probe, the setting under which a stray late failure is most visible. */
  function oneFailureAlerts() {
    h.observatory.updateSettings({ offlineAfterFailures: 1 });
    const rule = h.alerts.getRules().find((r) => r.condition === 'host_offline')!;
    h.alerts.upsertRule({ ...rule, threshold: 1 });
  }

  it('drops a TCP check that was in flight when the network adapter went down', async () => {
    oneFailureAlerts();
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['manual'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, mode: 'tcp', tcpPort: 22, intervalMs: 60_000 } });

    vi.mocked(probeTcpConnect).mockResolvedValue({ ok: true, rttMs: 3, status: 'Connected' });
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    // Hold the next check in flight; the adapter drops before it fails.
    let fail!: () => void;
    let inFlight = false;
    vi.mocked(probeTcpConnect).mockImplementation(() => {
      inFlight = true;
      return new Promise((resolve) => (fail = () => resolve({ ok: false, rttMs: null, status: 'Timeout' })));
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inFlight).toBe(true);

    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24', status: 'Down' })];
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');

    fail();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.observatory.getHost(host.id)!.stats.lost).toBe(0);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });

  it('drops a TCP check that was in flight when its network was disabled', async () => {
    oneFailureAlerts();
    const net = h.observatory.addNetwork({ name: 'Servers', kind: 'custom', cidr: '10.9.0.0/24' });
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const { host } = h.observatory.upsertHost(net.id, '10.9.0.5', { discoveredBy: ['manual'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, mode: 'tcp', tcpPort: 22, intervalMs: 60_000 } });

    vi.mocked(probeTcpConnect).mockResolvedValue({ ok: true, rttMs: 3, status: 'Connected' });
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');

    let fail!: () => void;
    vi.mocked(probeTcpConnect).mockImplementation(
      () => new Promise((resolve) => (fail = () => resolve({ ok: false, rttMs: null, status: 'Timeout' }))),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    h.observatory.updateNetwork(net.id, { enabled: false });
    fail();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');
    expect(h.observatory.getHost(host.id)!.stats.lost).toBe(0);
    expect(h.eventsOfKind('host_down')).toHaveLength(0);
  });
  it('does not raise a certificate alert from an HTTPS check that finishes after the laptop joined another Wi-Fi', async () => {
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await h.observatory.initialize();
    h.observatory.updateNetwork('net-wan', { enabled: false });
    const rule = h.alerts.getRules().find((r) => r.condition === 'tls_expiring_days');
    h.alerts.upsertRule({
      ...(rule ?? h.alerts.getRules()[0]),
      id: rule?.id ?? 'tls',
      condition: 'tls_expiring_days',
      threshold: 30,
      enabled: true,
    });
    const net = h.observatory.getNetworks().find((n) => n.interfaceId === '{ADAPTER-1}')!;
    const { host } = h.observatory.upsertHost(net.id, '192.168.1.50', { discoveredBy: ['arp'] });
    h.observatory.updateHost(host.id, { probe: { ...host.probe, mode: 'http', httpUrl: 'https://192.168.1.50', intervalMs: 60_000 } });

    // Whatever answers at that address is about to lose its certificate; the check is still in flight.
    const expiring = { ok: true, statusCode: 200, totalMs: 12, tlsDaysRemaining: 5, tlsSubject: 'cafe-portal' } as never;
    let finish!: () => void;
    let inFlight = false;
    vi.mocked(probeHttpTiming).mockImplementation(() => {
      inFlight = true;
      return new Promise((resolve) => (finish = () => resolve(expiring)));
    });
    h.scheduler.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(inFlight).toBe(true);

    h.native.interfaces = [makeAdapter({ address: '10.0.0.5', cidr: '10.0.0.0/24' })];
    await vi.advanceTimersByTimeAsync(2_500);
    finish();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('unknown');
    expect(h.eventsOfKind('tls_expiring')).toHaveLength(0);

    // Back home the same result does count: the alert is only held back while the device is parked.
    vi.mocked(probeHttpTiming).mockResolvedValue(expiring);
    h.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await vi.advanceTimersByTimeAsync(70_000);
    expect(h.observatory.getHost(host.id)!.status).toBe('online');
    expect(h.eventsOfKind('tls_expiring')).toHaveLength(1);
  });
});

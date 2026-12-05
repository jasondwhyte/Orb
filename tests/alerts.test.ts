import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialStats, createDefaultProbe } from '../src/main/discovery/manager';
import { DEFAULT_SETTINGS } from '../src/main/storage/database';
import type { HostRecord, ProbeSample } from '../src/shared/types';
import { createHarness, type Harness } from './helpers/harness';

function makeHost(overrides: Partial<HostRecord> = {}): HostRecord {
  return {
    id: 'net-x::10.0.0.9',
    networkId: 'net-x',
    ip: '10.0.0.9',
    tags: [],
    deviceClass: 'server',
    status: 'online',
    trusted: true,
    pinned: false,
    muted: false,
    monitoringEnabled: true,
    discoveredBy: ['manual'],
    ports: [],
    probe: createDefaultProbe(DEFAULT_SETTINGS),
    stats: { ...createInitialStats(), sent: 10, received: 10 },
    recentSamples: [],
    ...overrides,
  };
}

const sample = (rttMs: number | null): ProbeSample => ({
  t: Date.now(),
  ok: rttMs !== null,
  rttMs,
  status: rttMs === null ? 'TimedOut' : 'Success',
  mode: 'icmp',
});

describe('AlertEngine telemetry rules', () => {
  let h: Harness;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') });
    h = createHarness();
  });
  afterEach(() => {
    h.close();
    vi.useRealTimers();
  });
  // Each evaluation is 10 s apart, so the rules' 180 s cooldowns expire many times over.
  const tick = () => vi.setSystemTime(Date.now() + 10_000);

  it('fires a latency alert once while latency stays high and re-arms after it settles', () => {
    const host = makeHost();
    const feed = (rtt: number, n: number) => {
      for (let i = 0; i < n; i++) {
        host.recentSamples.push(sample(rtt));
        host.stats.lastRttMs = rtt;
        tick();
        h.alerts.evaluateHostTelemetry(host, 'online');
      }
    };
    feed(10, 5);
    feed(300, 50); // default rule: >= 120 ms for 3 samples
    expect(h.eventsOfKind('latency_spike')).toHaveLength(1);
    feed(300, 50);
    expect(h.eventsOfKind('latency_spike')).toHaveLength(1);

    feed(10, 3); // settled: re-armed
    feed(300, 3);
    expect(h.eventsOfKind('latency_spike')).toHaveLength(2);
  });

  it('fires a packet-loss alert once per lossy period', () => {
    const host = makeHost({ status: 'degraded' });
    for (let i = 0; i < 100; i++) {
      host.stats.lossPct = 30;
      tick();
      h.alerts.evaluateHostTelemetry(host, 'degraded');
    }
    expect(h.eventsOfKind('packet_loss')).toHaveLength(1);
  });

  it('stays quiet for muted hosts', () => {
    const host = makeHost({ muted: true, status: 'offline' });
    host.stats.consecutiveFailures = 50;
    h.alerts.evaluateHostTelemetry(host, 'online');
    expect(h.fired).toHaveLength(0);
  });

  it('only sends a recovery notice for an outage it alerted on', () => {
    const host = makeHost({ status: 'online' });
    h.alerts.evaluateHostTelemetry(host, 'offline');
    expect(h.eventsOfKind('host_recovered')).toHaveLength(0);

    host.status = 'offline';
    host.stats.consecutiveFailures = 3;
    h.alerts.evaluateHostTelemetry(host, 'online');
    host.status = 'online';
    host.stats.consecutiveFailures = 0;
    h.alerts.evaluateHostTelemetry(host, 'offline');
    expect(h.eventsOfKind('host_down')).toHaveLength(1);
    expect(h.eventsOfKind('host_recovered')).toHaveLength(1);
  });

  describe('quiet hours, snooze and per-host thresholds', () => {
    const goDown = (host: HostRecord) => {
      host.status = 'offline';
      host.stats.consecutiveFailures = 5;
      tick();
      h.alerts.evaluateHostTelemetry(host, 'online');
    };
    const comeBack = (host: HostRecord) => {
      host.status = 'online';
      host.stats.consecutiveFailures = 0;
      tick();
      h.alerts.evaluateHostTelemetry(host, 'offline');
    };

    it('logs alerts during quiet hours but holds back toasts and sounds', () => {
      // 12:00 UTC is inside 00:00-23:59 local whatever the test machine's zone.
      h.observatory.updateSettings({
        soundEnabled: true,
        quietHours: { enabled: true, start: '00:00', end: '23:59', allowCritical: false },
      });
      goDown(makeHost());
      const [down] = h.fired;
      expect(down.event.kind).toBe('host_down');
      expect(down.toast).toBe(false);
      expect(down.sound).toBe(false);
    });

    it('lets critical alerts through quiet hours when asked', () => {
      h.observatory.updateSettings({
        soundEnabled: true,
        quietHours: { enabled: true, start: '00:00', end: '23:59', allowCritical: true },
      });
      goDown(makeHost()); // default offline rule is critical
      expect(h.fired[0].event.severity).toBe('critical');
      expect(h.fired[0].toast).toBe(true);
    });

    it('says nothing while snoozed, then alerts if the host is still down when the snooze ends', () => {
      const host = makeHost({ mutedUntil: Date.now() + 60_000 });
      goDown(host);
      goDown(host);
      expect(h.fired).toHaveLength(0);
      vi.setSystemTime(Date.now() + 60_000);
      goDown(host);
      expect(h.eventsOfKind('host_down')).toHaveLength(1);
    });

    it('does not announce a late recovery for an outage that ended during the snooze', () => {
      const host = makeHost();
      goDown(host);
      expect(h.eventsOfKind('host_down')).toHaveLength(1);
      host.mutedUntil = Date.now() + 60_000;
      comeBack(host);
      vi.setSystemTime(Date.now() + 120_000);
      comeBack(host);
      expect(h.eventsOfKind('host_recovered')).toHaveLength(0);
    });

    it("uses the host's own latency threshold instead of the rule's", () => {
      const host = makeHost({ latencyThresholdMs: 400 });
      const feed = (rtt: number, n: number) => {
        for (let i = 0; i < n; i++) {
          host.recentSamples.push(sample(rtt));
          host.stats.lastRttMs = rtt;
          tick();
          h.alerts.evaluateHostTelemetry(host, 'online');
        }
      };
      feed(300, 10); // above the rule's 120 ms, below this host's 400 ms
      expect(h.eventsOfKind('latency_spike')).toHaveLength(0);
      feed(450, 3);
      const [spike] = h.eventsOfKind('latency_spike');
      expect(spike.detail).toContain('threshold 400 ms, set on this host');
    });
  });
});

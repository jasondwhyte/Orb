import type { GlobalSummary, HostRecord, ProbeSample, TelemetryTickPayload } from '../../shared/types';
import type { NativeBridge } from '../nativeBridge';
import type { OrbDatabase } from '../storage/database';
import type { AlertEngine } from './alerts';
import type { ObservatoryManager } from '../discovery/manager';
import { probeDnsServer, probeHttpTiming, probeTcpConnect } from './probes';

/** Long enough after launch that pruning never competes with the window opening. */
const FIRST_PRUNE_DELAY_MS = 60_000;

export class MonitorScheduler {
  private native: NativeBridge;
  private db: OrbDatabase;
  private alerts: AlertEngine;
  private observatory: ObservatoryManager;
  private onTick: (payload: TelemetryTickPayload) => void;

  private paused = false;
  private loopTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private firstPruneTimer: NodeJS.Timeout | null = null;

  private nextRunAt = new Map<string, number>();
  private inFlight = new Set<string>();
  private pendingDbSamples: Array<{ hostId: string; sample: ProbeSample }> = [];
  private pendingUiUpdates = new Map<string, TelemetryTickPayload['hostUpdates'][number]>();
  private dirtyHosts = new Set<string>();

  constructor(
    native: NativeBridge,
    db: OrbDatabase,
    alerts: AlertEngine,
    observatory: ObservatoryManager,
    onTick: (payload: TelemetryTickPayload) => void,
  ) {
    this.native = native;
    this.db = db;
    this.alerts = alerts;
    this.observatory = observatory;
    this.onTick = onTick;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setPaused(paused: boolean): boolean {
    this.paused = paused;
    this.emitUiFlush(true);
    return this.paused;
  }

  public start(): void {
    if (this.loopTimer) return;
    // Fast 250ms scheduling tick to support sub-second intervals smoothly
    this.loopTimer = setInterval(() => void this.scheduleTick(), 250);
    // Coalesce telemetry updates to renderer & SQLite every 350ms
    this.flushTimer = setInterval(() => this.emitUiFlush(false), 350);
    // Prune old time-series samples hourly, and once soon after launch: a PC that never has Orb open for a
    // whole hour at a stretch would otherwise never prune, and its history would grow without limit.
    this.pruneTimer = setInterval(() => this.pruneHistory(), 3600 * 1000);
    this.firstPruneTimer = setTimeout(() => this.pruneHistory(), FIRST_PRUNE_DELAY_MS);
  }

  private pruneHistory(): void {
    try {
      const settings = this.observatory.getSettings();
      this.db.pruneHistory(settings.historyRetentionHours, settings.rollupRetentionDays);
    } catch {
      // Tried again at the next hour.
    }
  }

  public stop(): void {
    if (this.loopTimer) clearInterval(this.loopTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    if (this.firstPruneTimer) clearTimeout(this.firstPruneTimer);
    this.firstPruneTimer = null;
    this.loopTimer = null;
    this.flushTimer = null;
    this.pruneTimer = null;
    this.flushDb();
  }

  public triggerHostNow(hostId: string): void {
    this.nextRunAt.set(hostId, 0);
  }

  public getSummary(): GlobalSummary {
    const hosts = this.observatory.getHosts();
    const nets = this.observatory.getNetworks();
    const adapters = this.observatory.getAdapters();
    const events = this.alerts.getEvents();

    let online = 0;
    let degraded = 0;
    let offline = 0;
    let unknown = 0;
    let rttSum = 0;
    let rttCount = 0;

    for (const h of hosts) {
      if (h.status === 'online') online++;
      else if (h.status === 'degraded') degraded++;
      else if (h.status === 'offline') offline++;
      else unknown++;

      if (h.stats.lastRttMs !== null && (h.status === 'online' || h.status === 'degraded')) {
        rttSum += h.stats.lastRttMs;
        rttCount++;
      }
    }

    let totalTxBps = 0;
    let totalRxBps = 0;
    for (const a of adapters) {
      if (a.status === 'Up') {
        totalTxBps += a.txBps || 0;
        totalRxBps += a.rxBps || 0;
      }
    }

    return {
      totalHosts: hosts.length,
      onlineHosts: online,
      degradedHosts: degraded,
      offlineHosts: offline,
      unknownHosts: unknown,
      avgRttMs: rttCount > 0 ? Math.round((rttSum / rttCount) * 100) / 100 : null,
      activeNetworks: nets.filter((n) => n.enabled).length,
      activeScans: nets.filter((n) => n.scanStatus === 'scanning').length,
      totalTxBps: Math.round(totalTxBps),
      totalRxBps: Math.round(totalRxBps),
      unacknowledgedAlerts: events.filter((e) => !e.acknowledged && (e.severity === 'warning' || e.severity === 'critical')).length,
    };
  }

  private async scheduleTick(): Promise<void> {
    if (this.paused) return;
    const now = Date.now();
    const hosts = this.observatory.getHosts();
    const networks = this.observatory.getNetworks();
    const enabledNetIds = new Set(networks.filter((n) => n.enabled).map((n) => n.id));
    const netById = new Map(networks.map((n) => [n.id, n]));
    const unreachableNetIds = new Set(
      networks.filter((n) => !this.observatory.isNetworkReachable(n) || this.observatory.isNetworkCatchingUp(n)).map((n) => n.id),
    );

    const dueIcmp: HostRecord[] = [];
    const dueOther: HostRecord[] = [];

    for (const h of hosts) {
      if (!h.monitoringEnabled || h.stale || !enabledNetIds.has(h.networkId)) continue;
      if (unreachableNetIds.has(h.networkId) || this.observatory.isHostAway(h, netById.get(h.networkId))) {
        // The adapter for this network is down (laptop left the Wi-Fi, VPN disconnected), it has just changed
        // address and the network has not caught up yet, or it is up on another range than the one this device
        // lives in (laptop joined a different Wi-Fi).
        // Probing would only produce a burst of false "offline" alerts, so park the host.
        this.parkHost(h);
        continue;
      }
      if (this.inFlight.has(h.id)) continue;

      const due = this.nextRunAt.get(h.id) ?? 0;
      if (now >= due) {
        const interval = Math.max(250, h.probe.intervalMs || 3000);
        // Add tiny stagger on initial run so 40 hosts don't burst at exact same ms
        this.nextRunAt.set(h.id, now + interval + (due === 0 ? Math.floor(Math.random() * 450) : 0));
        this.inFlight.add(h.id);
        if (h.probe.mode === 'icmp') dueIcmp.push(h);
        else dueOther.push(h);
      }
    }

    // Batch all due ICMP probes into a single fast Win32 pingBatch call
    if (dueIcmp.length > 0) {
      void this.runIcmpBatch(dueIcmp);
    }

    // Run due TCP / HTTP / DNS probes concurrently
    for (const h of dueOther) {
      void this.runNonIcmpProbe(h);
    }
  }

  private async runIcmpBatch(hosts: HostRecord[]): Promise<void> {
    try {
      const specs = hosts.map((h) => ({
        id: h.id,
        target: h.ip,
        sourceIp: h.probe.sourceIp || undefined,
        timeoutMs: h.probe.timeoutMs || 1000,
        payloadSize: h.probe.payloadSize ?? 32,
        ttl: h.probe.ttl ?? 128,
        dontFragment: Boolean(h.probe.dontFragment),
      }));

      const results = await this.native.pingBatch({
        targets: specs,
        concurrency: Math.min(64, specs.length),
      });

      const byId = new Map(results.map((r) => [r.id || r.target, r]));
      for (const spec of specs) {
        const h = this.stillMonitored(spec.id, spec.target);
        if (!h) continue;
        const res = byId.get(h.id);
        const sample: ProbeSample = {
          t: Date.now(),
          ok: Boolean(res?.alive),
          rttMs: res?.alive ? res.rttMs : null,
          status: res?.status || 'TimedOut',
          mode: 'icmp',
        };
        this.recordSample(h, sample, res?.responderTtl ?? null);
      }
    } catch {
      // ignore transient error
    } finally {
      for (const h of hosts) this.inFlight.delete(h.id);
    }
  }

  private async runNonIcmpProbe(host: HostRecord): Promise<void> {
    const probedIp = host.ip;
    try {
      const p = host.probe;
      let sample: ProbeSample;
      let tlsExpiry: { days: number; detail: string } | undefined;

      if (p.mode === 'tcp') {
        const res = await probeTcpConnect(host.ip, p.tcpPort || 443, p.timeoutMs || 1200, p.sourceIp);
        sample = { t: Date.now(), ok: res.ok, rttMs: res.rttMs, status: res.status, mode: 'tcp' };
      } else if (p.mode === 'http') {
        const url = p.httpUrl || `https://${host.ip}`;
        const res = await probeHttpTiming(url, Math.max(2000, p.timeoutMs || 3500), p.httpExpectedStatus);
        sample = {
          t: Date.now(),
          ok: res.ok,
          rttMs: res.ok ? res.totalMs : null,
          status: res.ok ? `HTTP ${res.statusCode}` : res.error || `HTTP ${res.statusCode || 'ERR'}`,
          mode: 'http',
          httpStatus: res.statusCode,
        };
        if (res.tlsDaysRemaining !== undefined && res.tlsDaysRemaining <= 30) {
          tlsExpiry = {
            days: res.tlsDaysRemaining,
            detail: `${url} TLS certificate (${res.tlsSubject || host.ip}) expires in ${res.tlsDaysRemaining} days`,
          };
        }
      } else {
        const res = await probeDnsServer(host.ip, p.dnsQueryDomain || 'cloudflare.com', p.dnsRecordType || 'A', p.timeoutMs || 2000);
        sample = {
          t: Date.now(),
          ok: res.ok,
          rttMs: res.rttMs,
          status: res.ok ? `DNS OK (${res.answers.length})` : res.error || 'DNSError',
          mode: 'dns',
        };
      }

      // Nothing a late result says counts once the host is no longer monitored: not its sample, and not the
      // certificate either, which may belong to whatever answers at that address on the network joined since.
      const current = this.stillMonitored(host.id, probedIp);
      if (!current) return;
      if (tlsExpiry) this.alerts.evaluateDiscoveryEvent('tls_expiring_days', current, tlsExpiry.detail, tlsExpiry.days);
      this.recordSample(current, sample, null);
    } catch {
      // ignore
    } finally {
      this.inFlight.delete(host.id);
    }
  }

  /**
   * The host a finished probe should be recorded against, or undefined when the result no longer counts:
   * while the probe ran, the host may have been deleted, moved to a new IP, gone stale, had monitoring
   * turned off, or lost its network (adapter down or moved to another range, network disabled). A late failure from a network that
   * just dropped would otherwise replace the parked "unknown" status and raise a false outage alert.
   */
  private stillMonitored(hostId: string, probedIp: string): HostRecord | undefined {
    const host = this.observatory.getHost(hostId);
    if (!host || host.ip !== probedIp || host.stale || !host.monitoringEnabled) return undefined;
    const net = this.observatory.getNetworks().find((n) => n.id === host.networkId);
    if (!net || !net.enabled || !this.observatory.isNetworkReachable(net) || this.observatory.isNetworkCatchingUp(net)) return undefined;
    if (this.observatory.isHostAway(host, net)) return undefined;
    return host;
  }

  private recordSample(host: HostRecord, sample: ProbeSample, responderTtl: number | null): void {
    const prevStatus = host.status;
    const prevRtt = host.stats.lastRttMs;
    const settings = this.observatory.getSettings();

    host.recentSamples.push(sample);
    if (host.recentSamples.length > 180) {
      host.recentSamples.shift();
    }

    host.stats.sent += 1;
    if (sample.ok) {
      host.stats.received += 1;
      host.stats.consecutiveSuccesses += 1;
      host.stats.consecutiveFailures = 0;
      host.stats.lastSeenAt = sample.t;
      if (responderTtl !== null) host.stats.lastResponderTtl = responderTtl;

      if (sample.rttMs !== null) {
        host.stats.lastRttMs = sample.rttMs;
        host.stats.minRttMs = host.stats.minRttMs === null ? sample.rttMs : Math.min(host.stats.minRttMs, sample.rttMs);
        host.stats.maxRttMs = host.stats.maxRttMs === null ? sample.rttMs : Math.max(host.stats.maxRttMs, sample.rttMs);

        // RFC 3550 smoothed jitter estimator: J(i) = J(i-1) + (|D| - J(i-1)) / 16
        if (prevRtt !== null) {
          const delta = Math.abs(sample.rttMs - prevRtt);
          host.stats.jitterMs =
            host.stats.jitterMs === null
              ? Math.round(delta * 100) / 100
              : Math.round((host.stats.jitterMs + (delta - host.stats.jitterMs) / 16) * 100) / 100;
        }
      }
    } else {
      host.stats.lost += 1;
      host.stats.consecutiveFailures += 1;
      host.stats.consecutiveSuccesses = 0;
      host.stats.lastRttMs = null;
    }

    // Rolling window (last 60 samples) for accurate recent loss % and P95/Avg
    const window = host.recentSamples.slice(-60);
    const windowLost = window.filter((s) => !s.ok).length;
    host.stats.lossPct = Math.round((windowLost / window.length) * 1000) / 10;
    host.stats.uptimePct = Math.round((host.stats.received / host.stats.sent) * 1000) / 10;

    const validRtts = window.map((s) => s.rttMs).filter((v): v is number => v !== null);
    if (validRtts.length > 0) {
      host.stats.avgRttMs = Math.round((validRtts.reduce((a, b) => a + b, 0) / validRtts.length) * 100) / 100;
      const sorted = [...validRtts].sort((a, b) => a - b);
      const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
      host.stats.p95RttMs = sorted[p95Idx];
    }

    // Status classification
    if (host.stats.consecutiveFailures >= Math.max(1, settings.offlineAfterFailures)) {
      host.status = 'offline';
    } else if (
      !sample.ok ||
      host.stats.lossPct >= settings.degradedLossPct ||
      (sample.rttMs !== null && sample.rttMs >= (host.latencyThresholdMs ?? settings.degradedRttMs))
    ) {
      host.status = 'degraded';
    } else {
      host.status = 'online';
    }

    this.alerts.evaluateHostTelemetry(host, prevStatus);

    this.pendingDbSamples.push({ hostId: host.id, sample });
    this.dirtyHosts.add(host.id);
    this.pendingUiUpdates.set(host.id, {
      id: host.id,
      status: host.status,
      stats: { ...host.stats },
      latestSample: sample,
    });
  }

  private parkHost(host: HostRecord): void {
    if (host.status === 'unknown' && host.stats.consecutiveFailures === 0) return;
    host.status = 'unknown';
    host.stats.consecutiveFailures = 0;
    host.stats.consecutiveSuccesses = 0;
    host.stats.lastRttMs = null;
    this.nextRunAt.set(host.id, 0);
    this.dirtyHosts.add(host.id);
    this.pendingUiUpdates.set(host.id, { id: host.id, status: host.status, stats: { ...host.stats } });
  }

  private emitUiFlush(force: boolean): void {
    if (this.pendingDbSamples.length >= 25 || (force && this.pendingDbSamples.length > 0)) {
      this.flushDb();
    }

    if (!force && this.pendingUiUpdates.size === 0) return;

    const updates = Array.from(this.pendingUiUpdates.values());
    this.pendingUiUpdates.clear();

    this.onTick({
      timestamp: Date.now(),
      paused: this.paused,
      hostUpdates: updates,
      summary: this.getSummary(),
    });
  }

  /**
   * Saves what the probes produced. Runs on a timer, where an error nobody catches would put up a crash
   * dialog on every tick, so a disk that is full or a database that is locked costs the unsaved history and
   * nothing else. Hosts that could not be saved stay marked and are tried again at the next flush.
   */
  private flushDb(): void {
    if (this.pendingDbSamples.length > 0) {
      const batch = this.pendingDbSamples.splice(0, this.pendingDbSamples.length);
      try {
        this.db.appendSamples(batch);
      } catch {
        // appendSamples rolls back on its own; these samples are lost.
      }
    }
    // Persist updated host stats periodically
    if (this.dirtyHosts.size > 0) {
      const ids = Array.from(this.dirtyHosts).slice(0, 40);
      for (const id of ids) {
        const h = this.observatory.getHost(id);
        try {
          if (h) this.db.saveHost(h);
        } catch {
          continue;
        }
        this.dirtyHosts.delete(id);
      }
    }
  }
}

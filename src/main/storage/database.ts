import fs from 'node:fs';
import path from 'node:path';
import type {
  AlertRule,
  AppSettings,
  HostRecord,
  HourlyRollup,
  NetworkGroup,
  NetworkSnapshot,
  OrbEvent,
  ProbeSample,
} from '../../shared/types';

export const HOUR_MS = 3_600_000;

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'obsidian',
  defaultProbeIntervalMs: 3000,
  defaultTimeoutMs: 1000,
  defaultPayloadSize: 32,
  defaultTtl: 128,
  defaultDontFragment: false,
  degradedRttMs: 80,
  degradedLossPct: 10,
  offlineAfterFailures: 3,
  historyRetentionHours: 24,
  rollupRetentionDays: 90,
  quietHours: { enabled: false, start: '22:00', end: '07:00', allowCritical: false },
  minimizeToTray: true,
  autoUpdate: true,
  windowsNotifications: true,
  soundEnabled: false,
  soundVolume: 0.35,
  webhookUrl: '',
  webhookFormat: 'generic',
  // Active sweeps send traffic to every address on the subnet; only do that when asked.
  autoDiscoverOnStartup: false,
  discoveryDefaults: {
    profile: 'standard',
    useIcmp: true,
    useArp: true,
    useMdns: true,
    useSsdp: true,
    useNetbios: true,
    useReverseDns: true,
    useTailscale: true,
    // Port scanning is opt-in (Discovery Lab "Deep Audit" or a custom profile).
    usePortScan: false,
    portPreset: 'top12',
    customPorts: [22, 80, 443, 3389, 8080],
    icmpTimeoutMs: 750,
    icmpPayloadSize: 32,
    icmpTtl: 128,
    icmpDontFragment: false,
    concurrency: 64,
  },
};

export const DEFAULT_ALERT_RULES: AlertRule[] = [
  {
    id: 'rule-host-offline',
    name: 'Monitored Host Unreachable',
    enabled: true,
    condition: 'host_offline',
    threshold: 3,
    consecutiveCount: 3,
    severity: 'critical',
    notifyWindows: true,
    notifySound: true,
    notifyWebhook: true,
    cooldownSec: 120,
  },
  {
    id: 'rule-high-latency',
    name: 'Latency Threshold Exceeded (>120ms)',
    enabled: true,
    condition: 'latency_above',
    threshold: 120,
    consecutiveCount: 3,
    severity: 'warning',
    notifyWindows: false,
    notifySound: false,
    notifyWebhook: false,
    cooldownSec: 180,
  },
  {
    id: 'rule-packet-loss',
    name: 'Packet Loss Spike (>15%)',
    enabled: true,
    condition: 'loss_above',
    threshold: 15,
    consecutiveCount: 2,
    severity: 'warning',
    notifyWindows: true,
    notifySound: false,
    notifyWebhook: false,
    cooldownSec: 180,
  },
  {
    id: 'rule-unknown-device',
    name: 'New Unknown Device Discovered',
    enabled: true,
    condition: 'new_unknown_device',
    threshold: 1,
    consecutiveCount: 1,
    severity: 'info',
    notifyWindows: true,
    notifySound: false,
    notifyWebhook: true,
    cooldownSec: 30,
  },
  {
    id: 'rule-mac-changed',
    name: 'MAC Address Change / ARP Spoof Guard',
    enabled: true,
    condition: 'mac_changed',
    threshold: 1,
    consecutiveCount: 1,
    severity: 'critical',
    notifyWindows: true,
    notifySound: true,
    notifyWebhook: true,
    cooldownSec: 60,
  },
  {
    id: 'rule-tls-expiry',
    name: 'TLS Certificate Expiring (<14 Days)',
    enabled: true,
    condition: 'tls_expiring_days',
    threshold: 14,
    consecutiveCount: 1,
    severity: 'warning',
    notifyWindows: true,
    notifySound: false,
    notifyWebhook: false,
    cooldownSec: 3600,
  },
];

interface SqliteDbLike {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  };
  close(): void;
}

export class OrbDatabase {
  private dataDir: string;
  private dbPath: string;
  private db: SqliteDbLike | null = null;
  private useSqlite = false;
  /** When each host was deleted. Samples already queued for it when it went must not bring its history back. */
  private deletedAt = new Map<string, number>();
  private jsonFallbackPath: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'orb.db');
    this.jsonFallbackPath = path.join(dataDir, 'orb-state.json');
    this.init();
  }

  private init(): void {
    try {
      // Node's built-in SQLite (Node 22+, so Electron 35+): no native module to rebuild for Electron's ABI.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDbLike };
      this.db = new sqlite.DatabaseSync(this.dbPath);
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS networks (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS hosts (
          id TEXT PRIMARY KEY,
          network_id TEXT NOT NULL,
          ip TEXT NOT NULL,
          json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS probe_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          host_id TEXT NOT NULL,
          t INTEGER NOT NULL,
          ok INTEGER NOT NULL,
          rtt_ms REAL,
          status TEXT NOT NULL,
          mode TEXT NOT NULL,
          http_status INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_samples_host_t ON probe_samples(host_id, t);

        CREATE TABLE IF NOT EXISTS probe_hourly (
          host_id TEXT NOT NULL,
          hour INTEGER NOT NULL,
          sent INTEGER NOT NULL,
          ok INTEGER NOT NULL,
          rtt_sum REAL NOT NULL,
          rtt_count INTEGER NOT NULL,
          rtt_min REAL,
          rtt_max REAL,
          PRIMARY KEY (host_id, hour)
        );

        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          timestamp INTEGER NOT NULL,
          json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp DESC);

        CREATE TABLE IF NOT EXISTS alert_rules (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS snapshots (
          id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL,
          json TEXT NOT NULL
        );
      `);
      this.useSqlite = true;
    } catch {
      this.useSqlite = false;
      this.db = null;
    }
    this.migrate();
  }

  private getSchemaVersion(): number {
    if (this.useSqlite && this.db) {
      const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('schemaVersion');
      return row ? Number(row.value) || 1 : 1;
    }
    return Number((this.readFallback() as { schemaVersion?: number }).schemaVersion) || 1;
  }

  private setSchemaVersion(v: number): void {
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('schemaVersion', String(v));
      return;
    }
    const fb = this.readFallback() as Record<string, unknown>;
    fb.schemaVersion = v;
    this.writeFallback(fb);
  }

  /**
   * v1 -> v2: v0.1.0 swept every local subnet at launch and every 10 minutes by default.
   * Those were defaults, not choices, so turn them off; anything the user set differently is kept.
   */
  private migrate(): void {
    const from = this.getSchemaVersion();
    if (from < 2) this.migrateToV2();
    if (from < 3) this.migrateToV3();
  }

  /** v2 -> v3: hourly summaries. Seed them from the raw samples already on disk. */
  private migrateToV3(): void {
    if (this.useSqlite && this.db) {
      this.db.exec(`
        INSERT OR REPLACE INTO probe_hourly(host_id, hour, sent, ok, rtt_sum, rtt_count, rtt_min, rtt_max)
        SELECT host_id,
               (t / ${HOUR_MS}) * ${HOUR_MS},
               COUNT(*),
               SUM(ok),
               COALESCE(SUM(CASE WHEN ok = 1 AND rtt_ms IS NOT NULL THEN rtt_ms END), 0),
               SUM(CASE WHEN ok = 1 AND rtt_ms IS NOT NULL THEN 1 ELSE 0 END),
               MIN(CASE WHEN ok = 1 THEN rtt_ms END),
               MAX(CASE WHEN ok = 1 THEN rtt_ms END)
        FROM probe_samples
        GROUP BY host_id, t / ${HOUR_MS};
      `);
    }
    this.setSchemaVersion(3);
  }

  private migrateToV2(): void {
    for (const net of this.loadNetworks()) {
      if (net.isSystemManaged && net.kind === 'local' && net.autoScanMinutes === 10) {
        this.saveNetwork({ ...net, autoScanMinutes: 0 });
      }
    }
    const hasSavedSettings =
      this.useSqlite && this.db
        ? Boolean(this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings'))
        : Boolean(this.readFallback().settings);
    if (hasSavedSettings) {
      const settings = this.loadSettings();
      if (settings.autoDiscoverOnStartup) this.saveSettings({ ...settings, autoDiscoverOnStartup: false });
    }
    this.setSchemaVersion(2);
  }

  public getStorageStats(): { engine: 'sqlite' | 'json'; dbPath: string; sizeBytes: number; sampleCount: number } {
    const file = this.useSqlite ? this.dbPath : this.jsonFallbackPath;
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(file).size;
    } catch {
      // ignore
    }
    let sampleCount = 0;
    if (this.useSqlite && this.db) {
      const row = this.db.prepare('SELECT COUNT(*) as c FROM probe_samples').get();
      sampleCount = Number(row?.c || 0);
    }
    return {
      engine: this.useSqlite ? 'sqlite' : 'json',
      dbPath: file,
      sizeBytes,
      sampleCount,
    };
  }

  public loadSettings(): AppSettings {
    if (this.useSqlite && this.db) {
      const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings');
      if (row && typeof row.value === 'string') {
        try {
          const parsed = JSON.parse(row.value) as Partial<AppSettings>;
          return {
            ...DEFAULT_SETTINGS,
            ...parsed,
            discoveryDefaults: {
              ...DEFAULT_SETTINGS.discoveryDefaults,
              ...(parsed.discoveryDefaults || {}),
            },
            quietHours: { ...DEFAULT_SETTINGS.quietHours, ...(parsed.quietHours || {}) },
          };
        } catch {
          // fallback
        }
      }
      return structuredClone(DEFAULT_SETTINGS);
    }

    const fb = this.readFallback();
    return fb.settings
      ? {
          ...DEFAULT_SETTINGS,
          ...fb.settings,
          discoveryDefaults: {
            ...DEFAULT_SETTINGS.discoveryDefaults,
            ...(fb.settings.discoveryDefaults || {}),
          },
          quietHours: { ...DEFAULT_SETTINGS.quietHours, ...(fb.settings.quietHours || {}) },
        }
      : structuredClone(DEFAULT_SETTINGS);
  }

  public saveSettings(settings: AppSettings): void {
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('settings', JSON.stringify(settings));
      return;
    }
    const fb = this.readFallback();
    fb.settings = settings;
    this.writeFallback(fb);
  }

  public loadNetworks(): NetworkGroup[] {
    if (this.useSqlite && this.db) {
      const rows = this.db.prepare('SELECT json FROM networks').all();
      return rows
        .map((r) => {
          try {
            return JSON.parse(String(r.json)) as NetworkGroup;
          } catch {
            return null;
          }
        })
        .filter((n): n is NetworkGroup => Boolean(n));
    }
    return this.readFallback().networks || [];
  }

  public saveNetwork(net: NetworkGroup): void {
    const clean: NetworkGroup = { ...net, scanStatus: 'idle', scanProgress: 0, scanStage: undefined };
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO networks(id, json) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(clean.id, JSON.stringify(clean));
      return;
    }
    const fb = this.readFallback();
    fb.networks = (fb.networks || []).filter((n) => n.id !== clean.id);
    fb.networks.push(clean);
    this.writeFallback(fb);
  }

  public deleteNetwork(id: string): void {
    if (this.useSqlite && this.db) {
      const now = Date.now();
      for (const row of this.db.prepare('SELECT id FROM hosts WHERE network_id = ?').all(id) as Array<{ id: string }>) {
        this.deletedAt.set(row.id, now);
      }
      this.db.prepare('DELETE FROM probe_samples WHERE host_id IN (SELECT id FROM hosts WHERE network_id = ?)').run(id);
      this.db.prepare('DELETE FROM probe_hourly WHERE host_id IN (SELECT id FROM hosts WHERE network_id = ?)').run(id);
      this.db.prepare('DELETE FROM networks WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM hosts WHERE network_id = ?').run(id);
      return;
    }
    const fb = this.readFallback();
    fb.networks = (fb.networks || []).filter((n) => n.id !== id);
    fb.hosts = (fb.hosts || []).filter((h) => h.networkId !== id);
    this.writeFallback(fb);
  }

  public loadHosts(): HostRecord[] {
    if (this.useSqlite && this.db) {
      const rows = this.db.prepare('SELECT json FROM hosts').all();
      return rows
        .map((r) => {
          try {
            return JSON.parse(String(r.json)) as HostRecord;
          } catch {
            return null;
          }
        })
        .filter((h): h is HostRecord => Boolean(h));
    }
    return this.readFallback().hosts || [];
  }

  public saveHost(host: HostRecord): void {
    const trimmed: HostRecord = {
      ...host,
      recentSamples: host.recentSamples.slice(-120),
    };
    if (this.useSqlite && this.db) {
      this.db
        .prepare(
          'INSERT INTO hosts(id, network_id, ip, json) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET network_id=excluded.network_id, ip=excluded.ip, json=excluded.json',
        )
        .run(trimmed.id, trimmed.networkId, trimmed.ip, JSON.stringify(trimmed));
      return;
    }
    const fb = this.readFallback();
    fb.hosts = (fb.hosts || []).filter((h) => h.id !== trimmed.id);
    fb.hosts.push(trimmed);
    this.writeFallback(fb);
  }

  public deleteHost(id: string): void {
    this.deletedAt.set(id, Date.now());
    if (this.useSqlite && this.db) {
      this.db.prepare('DELETE FROM hosts WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM probe_samples WHERE host_id = ?').run(id);
      this.db.prepare('DELETE FROM probe_hourly WHERE host_id = ?').run(id);
      return;
    }
    const fb = this.readFallback();
    fb.hosts = (fb.hosts || []).filter((h) => h.id !== id);
    this.writeFallback(fb);
  }

  public appendSamples(batch: Array<{ hostId: string; sample: ProbeSample }>): void {
    if (this.deletedAt.size > 0) {
      // Drop samples taken before their host was deleted. A host re-created later under the same id
      // (rediscovered at the same address) keeps the samples it takes from then on.
      batch = batch.filter((item) => {
        const gone = this.deletedAt.get(item.hostId);
        return gone === undefined || item.sample.t > gone;
      });
    }
    if (!this.useSqlite || !this.db || batch.length === 0) return;
    try {
      const stmt = this.db.prepare(
        'INSERT INTO probe_samples(host_id, t, ok, rtt_ms, status, mode, http_status) VALUES(?, ?, ?, ?, ?, ?, ?)',
      );
      const rollup = this.db.prepare(
        `INSERT INTO probe_hourly(host_id, hour, sent, ok, rtt_sum, rtt_count, rtt_min, rtt_max) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(host_id, hour) DO UPDATE SET
           sent = sent + excluded.sent,
           ok = ok + excluded.ok,
           rtt_sum = rtt_sum + excluded.rtt_sum,
           rtt_count = rtt_count + excluded.rtt_count,
           rtt_min = MIN(COALESCE(rtt_min, excluded.rtt_min), COALESCE(excluded.rtt_min, rtt_min)),
           rtt_max = MAX(COALESCE(rtt_max, excluded.rtt_max), COALESCE(excluded.rtt_max, rtt_max))`,
      );
      // One rollup write per host-hour per batch, not per sample.
      const buckets = new Map<
        string,
        { hostId: string; hour: number; sent: number; ok: number; sum: number; count: number; min: number | null; max: number | null }
      >();
      this.db.exec('BEGIN TRANSACTION');
      for (const item of batch) {
        stmt.run(
          item.hostId,
          item.sample.t,
          item.sample.ok ? 1 : 0,
          item.sample.rttMs,
          item.sample.status,
          item.sample.mode,
          item.sample.httpStatus ?? null,
        );
        const hour = Math.floor(item.sample.t / HOUR_MS) * HOUR_MS;
        const key = `${item.hostId}\u0000${hour}`;
        let b = buckets.get(key);
        if (!b) {
          b = { hostId: item.hostId, hour, sent: 0, ok: 0, sum: 0, count: 0, min: null, max: null };
          buckets.set(key, b);
        }
        b.sent++;
        if (item.sample.ok) {
          b.ok++;
          const rtt = item.sample.rttMs;
          if (rtt !== null && Number.isFinite(rtt)) {
            b.sum += rtt;
            b.count++;
            b.min = b.min === null ? rtt : Math.min(b.min, rtt);
            b.max = b.max === null ? rtt : Math.max(b.max, rtt);
          }
        }
      }
      for (const b of buckets.values()) {
        rollup.run(b.hostId, b.hour, b.sent, b.ok, b.sum, b.count, b.min, b.max);
      }
      this.db.exec('COMMIT');
    } catch {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
    }
  }

  public getHostHistory(hostId: string, sinceMs: number, maxPoints = 600): ProbeSample[] {
    if (!this.useSqlite || !this.db) return [];
    const rows = this.db
      .prepare('SELECT t, ok, rtt_ms, status, mode, http_status FROM probe_samples WHERE host_id = ? AND t >= ? ORDER BY t ASC')
      .all(hostId, sinceMs);

    const samples: ProbeSample[] = rows.map((r) => ({
      t: Number(r.t),
      ok: Number(r.ok) === 1,
      rttMs: r.rtt_ms === null || r.rtt_ms === undefined ? null : Number(r.rtt_ms),
      status: String(r.status),
      mode: String(r.mode) as ProbeSample['mode'],
      httpStatus: r.http_status === null || r.http_status === undefined ? undefined : Number(r.http_status),
    }));

    if (samples.length <= maxPoints) return samples;
    // Uniform downsampling preserving failures
    const step = samples.length / maxPoints;
    const out: ProbeSample[] = [];
    for (let i = 0; i < maxPoints; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(samples.length, Math.floor((i + 1) * step));
      const slice = samples.slice(start, Math.max(start + 1, end));
      const failed = slice.find((s) => !s.ok);
      if (failed) {
        out.push(failed);
      } else {
        const validRtts = slice.map((s) => s.rttMs).filter((v): v is number => v !== null);
        const avg = validRtts.length ? Math.round((validRtts.reduce((a, b) => a + b, 0) / validRtts.length) * 100) / 100 : null;
        out.push({ ...slice[slice.length - 1], rttMs: avg });
      }
    }
    return out;
  }

  public getHostRollups(hostId: string, sinceMs: number): HourlyRollup[] {
    if (!this.useSqlite || !this.db) return [];
    const rows = this.db
      .prepare(
        'SELECT hour, sent, ok, rtt_sum, rtt_count, rtt_min, rtt_max FROM probe_hourly WHERE host_id = ? AND hour >= ? ORDER BY hour ASC',
      )
      .all(hostId, Math.floor(sinceMs / HOUR_MS) * HOUR_MS);
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return rows.map((r) => {
      const count = Number(r.rtt_count);
      return {
        t: Number(r.hour),
        sent: Number(r.sent),
        ok: Number(r.ok),
        avgRttMs: count > 0 ? Math.round((Number(r.rtt_sum) / count) * 100) / 100 : null,
        minRttMs: num(r.rtt_min),
        maxRttMs: num(r.rtt_max),
      };
    });
  }

  /** Raw samples older than retentionHours are deleted; hourly summaries are kept for rollupRetentionDays. */
  public pruneHistory(retentionHours: number, rollupRetentionDays?: number): number {
    if (!this.useSqlite || !this.db) return 0;
    const cutoff = Date.now() - Math.max(1, retentionHours) * HOUR_MS;
    const res = this.db.prepare('DELETE FROM probe_samples WHERE t < ?').run(cutoff) as { changes?: number };
    if (rollupRetentionDays !== undefined) {
      this.db.prepare('DELETE FROM probe_hourly WHERE hour < ?').run(Date.now() - Math.max(1, rollupRetentionDays) * 24 * HOUR_MS);
    }
    return Number(res?.changes || 0);
  }

  public loadEvents(limit = 300): OrbEvent[] {
    if (this.useSqlite && this.db) {
      const rows = this.db.prepare('SELECT json FROM events ORDER BY timestamp DESC LIMIT ?').all(limit);
      return rows
        .map((r) => {
          try {
            return JSON.parse(String(r.json)) as OrbEvent;
          } catch {
            return null;
          }
        })
        .filter((e): e is OrbEvent => Boolean(e));
    }
    return (this.readFallback().events || []).slice(0, limit);
  }

  public saveEvent(ev: OrbEvent): void {
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO events(id, timestamp, json) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(ev.id, ev.timestamp, JSON.stringify(ev));
      this.db.prepare('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY timestamp DESC LIMIT 1000)').run();
      return;
    }
    const fb = this.readFallback();
    fb.events = [ev, ...(fb.events || []).filter((e) => e.id !== ev.id)].slice(0, 500);
    this.writeFallback(fb);
  }

  public clearEvents(): void {
    if (this.useSqlite && this.db) {
      this.db.prepare('DELETE FROM events').run();
      return;
    }
    const fb = this.readFallback();
    fb.events = [];
    this.writeFallback(fb);
  }

  public loadAlertRules(): AlertRule[] {
    if (this.useSqlite && this.db) {
      const rows = this.db.prepare('SELECT json FROM alert_rules').all();
      if (rows.length === 0) {
        for (const r of DEFAULT_ALERT_RULES) this.saveAlertRule(r);
        return structuredClone(DEFAULT_ALERT_RULES);
      }
      return rows
        .map((r) => {
          try {
            return JSON.parse(String(r.json)) as AlertRule;
          } catch {
            return null;
          }
        })
        .filter((r): r is AlertRule => Boolean(r));
    }
    const fb = this.readFallback();
    if (!fb.alertRules || fb.alertRules.length === 0) return structuredClone(DEFAULT_ALERT_RULES);
    return fb.alertRules;
  }

  public saveAlertRule(rule: AlertRule): void {
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO alert_rules(id, json) VALUES(?, ?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(rule.id, JSON.stringify(rule));
      return;
    }
    const fb = this.readFallback();
    fb.alertRules = (fb.alertRules || []).filter((r) => r.id !== rule.id);
    fb.alertRules.push(rule);
    this.writeFallback(fb);
  }

  public deleteAlertRule(id: string): void {
    if (this.useSqlite && this.db) {
      this.db.prepare('DELETE FROM alert_rules WHERE id = ?').run(id);
      return;
    }
    const fb = this.readFallback();
    fb.alertRules = (fb.alertRules || []).filter((r) => r.id !== id);
    this.writeFallback(fb);
  }

  public loadSnapshots(): NetworkSnapshot[] {
    if (this.useSqlite && this.db) {
      const rows = this.db.prepare('SELECT json FROM snapshots ORDER BY created_at DESC').all();
      return rows
        .map((r) => {
          try {
            return JSON.parse(String(r.json)) as NetworkSnapshot;
          } catch {
            return null;
          }
        })
        .filter((s): s is NetworkSnapshot => Boolean(s));
    }
    return this.readFallback().snapshots || [];
  }

  public saveSnapshot(snap: NetworkSnapshot): void {
    if (this.useSqlite && this.db) {
      this.db
        .prepare('INSERT INTO snapshots(id, created_at, json) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
        .run(snap.id, snap.createdAt, JSON.stringify(snap));
      return;
    }
    const fb = this.readFallback();
    fb.snapshots = [snap, ...(fb.snapshots || []).filter((s) => s.id !== snap.id)];
    this.writeFallback(fb);
  }

  public deleteSnapshot(id: string): void {
    if (this.useSqlite && this.db) {
      this.db.prepare('DELETE FROM snapshots WHERE id = ?').run(id);
      return;
    }
    const fb = this.readFallback();
    fb.snapshots = (fb.snapshots || []).filter((s) => s.id !== id);
    this.writeFallback(fb);
  }

  public close(): void {
    try {
      this.db?.close();
    } catch {
      // ignore
    }
  }

  private readFallback(): {
    settings?: AppSettings;
    networks?: NetworkGroup[];
    hosts?: HostRecord[];
    events?: OrbEvent[];
    alertRules?: AlertRule[];
    snapshots?: NetworkSnapshot[];
  } {
    try {
      if (fs.existsSync(this.jsonFallbackPath)) {
        return JSON.parse(fs.readFileSync(this.jsonFallbackPath, 'utf8'));
      }
    } catch {
      // ignore
    }
    return {};
  }

  private writeFallback(data: unknown): void {
    try {
      fs.writeFileSync(this.jsonFallbackPath, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // ignore
    }
  }
}

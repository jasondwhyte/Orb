import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HOUR_MS, OrbDatabase } from '../src/main/storage/database';
import { formatUptime, summarizeRollups } from '../src/shared/rollups';
import type { ProbeSample } from '../src/shared/types';

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const sample = (t: number, ok: boolean, rttMs: number | null = ok ? 10 : null): ProbeSample => ({
  t,
  ok,
  rttMs,
  status: ok ? 'Success' : 'TimedOut',
  mode: 'icmp',
});

describe('hourly rollups', () => {
  const dirs: string[] = [];
  const opened: OrbDatabase[] = [];
  const open = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-rollup-'));
    dirs.push(dir);
    const db = new OrbDatabase(dir);
    opened.push(db);
    return { dir, db };
  };
  afterEach(() => {
    vi.useRealTimers();
    // Windows can't delete a database file that is still open.
    for (const db of opened.splice(0)) db.close();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('does not bring back history from samples still queued when a host was deleted', () => {
    vi.useFakeTimers({ now: T0 + 10_000, toFake: ['Date'] });
    const { db } = open();
    db.appendSamples([{ hostId: 'h1', sample: sample(T0 + 1_000, true) }]);
    db.deleteHost('h1');
    db.appendSamples([{ hostId: 'h1', sample: sample(T0 + 2_000, true) }]); // queued before the delete
    expect(db.getHostRollups('h1', T0 - HOUR_MS)).toEqual([]);
    expect(db.getHostHistory('h1', T0 - HOUR_MS)).toEqual([]);

    // Rediscovered later under the same id: new samples count again.
    db.appendSamples([{ hostId: 'h1', sample: sample(T0 + 20_000, true) }]);
    expect(db.getHostRollups('h1', T0 - HOUR_MS)).toHaveLength(1);
  });

  it('does the same when the whole network is deleted', () => {
    vi.useFakeTimers({ now: T0 + 10_000, toFake: ['Date'] });
    const { db } = open();
    db.saveNetwork({ id: 'n1' } as never);
    db.saveHost({ id: 'n1::10.0.0.1', networkId: 'n1', ip: '10.0.0.1', recentSamples: [] } as never);
    db.deleteNetwork('n1');
    db.appendSamples([{ hostId: 'n1::10.0.0.1', sample: sample(T0 + 2_000, true) }]);
    expect(db.getHostRollups('n1::10.0.0.1', T0 - HOUR_MS)).toEqual([]);
  });

  it('summarises every probe into its hour, across batches', () => {
    const { db } = open();
    db.appendSamples([
      { hostId: 'h1', sample: sample(T0 + 1_000, true, 8) },
      { hostId: 'h1', sample: sample(T0 + 2_000, true, 12) },
      { hostId: 'h1', sample: sample(T0 + 3_000, false) },
      { hostId: 'h2', sample: sample(T0 + 3_000, true, 50) },
    ]);
    db.appendSamples([
      { hostId: 'h1', sample: sample(T0 + 4_000, true, 4) },
      { hostId: 'h1', sample: sample(T0 + HOUR_MS + 1, true, 20) },
    ]);

    const r = db.getHostRollups('h1', T0);
    expect(r).toEqual([
      { t: T0, sent: 4, ok: 3, avgRttMs: 8, minRttMs: 4, maxRttMs: 12 },
      { t: T0 + HOUR_MS, sent: 1, ok: 1, avgRttMs: 20, minRttMs: 20, maxRttMs: 20 },
    ]);
    expect(db.getHostRollups('h2', T0)).toHaveLength(1);
    db.close();
  });

  it('keeps summaries after raw samples expire, and drops them after their own retention', () => {
    vi.useFakeTimers({ now: T0 + 40 * 24 * HOUR_MS });
    const { db } = open();
    db.appendSamples([
      { hostId: 'h1', sample: sample(T0, true) }, // 40 days old
      { hostId: 'h1', sample: sample(Date.now() - 3 * 24 * HOUR_MS, true) }, // 3 days old
      { hostId: 'h1', sample: sample(Date.now() - 60_000, true) }, // fresh
    ]);
    expect(db.pruneHistory(24, 30)).toBe(2);
    expect(db.getHostHistory('h1', 0)).toHaveLength(1);
    const left = db.getHostRollups('h1', 0);
    expect(left).toHaveLength(2);
    expect(left[0].t).toBeGreaterThan(T0);

    db.deleteHost('h1');
    expect(db.getHostRollups('h1', 0)).toHaveLength(0);
    db.close();
  });

  it('builds summaries from samples already on disk when upgrading', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-rollup-mig-'));
    dirs.push(dir);
    const raw = new DatabaseSync(path.join(dir, 'orb.db'));
    raw.exec(`
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO kv(key, value) VALUES('schemaVersion', '2');
      CREATE TABLE probe_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, host_id TEXT NOT NULL, t INTEGER NOT NULL, ok INTEGER NOT NULL,
        rtt_ms REAL, status TEXT NOT NULL, mode TEXT NOT NULL, http_status INTEGER);
    `);
    const ins = raw.prepare('INSERT INTO probe_samples(host_id, t, ok, rtt_ms, status, mode) VALUES(?, ?, ?, ?, ?, ?)');
    ins.run('h1', T0 + 10, 1, 6, 'Success', 'icmp');
    ins.run('h1', T0 + 20, 1, 10, 'Success', 'icmp');
    ins.run('h1', T0 + 30, 0, null, 'TimedOut', 'icmp');
    ins.run('h1', T0 + HOUR_MS + 5, 0, null, 'TimedOut', 'icmp');
    raw.close();

    const db = new OrbDatabase(dir);
    expect(db.getHostRollups('h1', 0)).toEqual([
      { t: T0, sent: 3, ok: 2, avgRttMs: 8, minRttMs: 6, maxRttMs: 10 },
      { t: T0 + HOUR_MS, sent: 1, ok: 0, avgRttMs: null, minRttMs: null, maxRttMs: null },
    ]);
    db.close();
  });

  it('summarises a window into uptime and weighted latency', () => {
    const s = summarizeRollups([
      { t: 0, sent: 1200, ok: 1200, avgRttMs: 10, minRttMs: 5, maxRttMs: 20 },
      { t: 1, sent: 1200, ok: 1199, avgRttMs: 20, minRttMs: 5, maxRttMs: 90 },
      { t: 2, sent: 0, ok: 0, avgRttMs: null, minRttMs: null, maxRttMs: null },
    ]);
    expect(s.hours).toBe(2);
    expect(s.sent).toBe(2400);
    expect(s.avgRttMs).toBe(15);
    expect(formatUptime(s.uptimePct)).toBe('99.95%');
    expect(formatUptime((99_999 / 100_000) * 100)).toBe('99.99%'); // never rounds up to 100
    expect(formatUptime(100)).toBe('100%');
    expect(formatUptime((57 / 100) * 100)).toBe('57.00%'); // 56.99999999999999 in floating point
    expect(formatUptime((29 / 100) * 100)).toBe('29.00%');
    expect(formatUptime(99.99999999999)).toBe('99.99%');
    expect(summarizeRollups([]).uptimePct).toBe(100);
  });
});

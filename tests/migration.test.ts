import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS, OrbDatabase } from '../src/main/storage/database';

describe('database migration from v0.1.0', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('turns off the old default sweeps but keeps choices the user made', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-migrate-'));
    dirs.push(dir);
    const raw = new DatabaseSync(path.join(dir, 'orb.db'));
    raw.exec(
      'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE networks (id TEXT PRIMARY KEY, json TEXT NOT NULL);',
    );
    const net = (id: string, extra: object) =>
      JSON.stringify({
        id,
        name: id,
        kind: 'local',
        cidr: '192.168.1.0/24',
        color: '#fff',
        enabled: true,
        scanStatus: 'idle',
        scanProgress: 0,
        ...extra,
      });
    const insert = raw.prepare('INSERT INTO networks(id, json) VALUES(?, ?)');
    insert.run('net-nic-old-default', net('net-nic-old-default', { isSystemManaged: true, autoScanMinutes: 10 }));
    insert.run('net-nic-user-choice', net('net-nic-user-choice', { isSystemManaged: true, autoScanMinutes: 30 }));
    insert.run('net-custom', net('net-custom', { isSystemManaged: false, autoScanMinutes: 10 }));
    raw
      .prepare('INSERT INTO kv(key, value) VALUES(?, ?)')
      .run('settings', JSON.stringify({ ...DEFAULT_SETTINGS, autoDiscoverOnStartup: true }));
    raw.close();

    const db = new OrbDatabase(dir);
    const byId = new Map(db.loadNetworks().map((n) => [n.id, n]));
    expect(byId.get('net-nic-old-default')!.autoScanMinutes).toBe(0);
    expect(byId.get('net-nic-user-choice')!.autoScanMinutes).toBe(30);
    expect(byId.get('net-custom')!.autoScanMinutes).toBe(10);
    expect(db.loadSettings().autoDiscoverOnStartup).toBe(false);

    // Runs once: a later opt-in survives a restart.
    db.saveSettings({ ...db.loadSettings(), autoDiscoverOnStartup: true });
    db.close();
    const reopened = new OrbDatabase(dir);
    expect(reopened.loadSettings().autoDiscoverOnStartup).toBe(true);
    reopened.close();
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrbDatabase } from '../src/main/storage/database';
import { generateExportContent } from '../src/main/storage/exporter';
import { createDefaultProbe, createInitialStats } from '../src/main/discovery/manager';
import type { HostRecord, NetworkGroup } from '../src/shared/types';

describe('SQLite Persistence & Diagnostic Report Exporter', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('persists networks, hosts, probe time-series samples, and settings in SQLite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-db-test-'));
    tmpDirs.push(dir);

    const db = new OrbDatabase(dir);
    const settings = db.loadSettings();
    expect(settings.theme).toBe('obsidian');
    db.saveSettings({ ...settings, theme: 'phosphor' });
    expect(db.loadSettings().theme).toBe('phosphor');

    const net: NetworkGroup = {
      id: 'net-test',
      name: 'Lab VLAN',
      kind: 'local',
      cidr: '192.168.50.0/24',
      color: '#22d3a7',
      enabled: true,
      autoScanMinutes: 0,
      scanStatus: 'idle',
      scanProgress: 0,
    };
    db.saveNetwork(net);
    expect(db.loadNetworks().length).toBe(1);

    const host: HostRecord = {
      id: 'net-test::192.168.50.1',
      networkId: 'net-test',
      ip: '192.168.50.1',
      alias: 'Core Gateway',
      mac: '60:CF:84:44:C5:80',
      vendor: 'ASUS',
      tags: ['infra'],
      deviceClass: 'router',
      status: 'online',
      trusted: true,
      pinned: true,
      muted: false,
      monitoringEnabled: true,
      discoveredBy: ['arp', 'icmp'],
      ports: [{ port: 443, protocol: 'tcp', service: 'HTTPS', open: true }],
      probe: createDefaultProbe(settings),
      stats: { ...createInitialStats(), lastRttMs: 2.4, avgRttMs: 2.5, p95RttMs: 3.1, jitterMs: 0.3 },
      recentSamples: [],
    };
    db.saveHost(host);
    expect(db.loadHosts().length).toBe(1);

    const now = Date.now();
    db.appendSamples([
      { hostId: host.id, sample: { t: now - 2000, ok: true, rttMs: 2.2, status: 'Success', mode: 'icmp' } },
      { hostId: host.id, sample: { t: now - 1000, ok: true, rttMs: 2.8, status: 'Success', mode: 'icmp' } },
    ]);
    const hist = db.getHostHistory(host.id, now - 10000);
    expect(hist.length).toBe(2);
    expect(db.getStorageStats().engine).toBe('sqlite');

    // Verify all 4 export formats
    for (const fmt of ['csv', 'json', 'markdown', 'html'] as const) {
      const exp = generateExportContent({ format: fmt, includeEvents: true }, [net], [host], []);
      expect(exp.content.length).toBeGreaterThan(50);
      expect(exp.content).toContain('192.168.50.1');
    }

    db.close();
  });
});

import { describe, expect, it } from 'vitest';
import { csvCell, generateExportContent, mdCell } from '../src/main/storage/exporter';
import { createDefaultProbe, createInitialStats } from '../src/main/discovery/manager';
import { DEFAULT_SETTINGS } from '../src/main/storage/database';
import type { HostRecord, NetworkGroup } from '../src/shared/types';

describe('report export hardening', () => {
  it('neutralises spreadsheet formulas in CSV cells', () => {
    expect(csvCell('=HYPERLINK("http://evil","x")')).toBe(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('router-1')).toBe('router-1');
    expect(csvCell(-5)).toBe('-5'); // real numbers stay numbers
    expect(csvCell(null)).toBe('');
  });

  it('keeps device names from breaking Markdown tables', () => {
    expect(mdCell('evil | <img src=x>\nnext')).toBe('evil \\| \\<img src=x\\> next');
  });

  it('applies both in full reports', () => {
    const net: NetworkGroup = {
      id: 'n',
      name: 'LAN',
      kind: 'local',
      cidr: '10.0.0.0/24',
      color: '#22d3a7',
      enabled: true,
      autoScanMinutes: 0,
      scanStatus: 'idle',
      scanProgress: 0,
    };
    const host: HostRecord = {
      id: 'n::10.0.0.5',
      networkId: 'n',
      ip: '10.0.0.5',
      hostname: '=cmd|"/c calc"!A1',
      tags: [],
      deviceClass: 'iot',
      status: 'online',
      trusted: false,
      pinned: false,
      muted: false,
      monitoringEnabled: true,
      discoveredBy: ['mdns'],
      ports: [],
      probe: createDefaultProbe(DEFAULT_SETTINGS),
      stats: createInitialStats(),
      recentSamples: [],
    };
    const csv = generateExportContent({ format: 'csv' }, [net], [host], []).content;
    expect(csv).toContain(`"'=cmd|""/c calc""!A1"`);
    const md = generateExportContent({ format: 'markdown' }, [net], [host], []).content;
    expect(md).toContain('=cmd\\|"/c calc"!A1');
  });
});

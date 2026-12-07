import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, type Harness } from './helpers/harness';
import { scanHostPorts } from '../src/main/discovery/ports';

vi.mock('../src/main/discovery/ports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/ports')>()),
  scanHostPorts: vi.fn(),
}));
vi.mock('../src/main/discovery/netbios', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/netbios')>()),
  probeNetbios: vi.fn(async () => null),
  reverseDnsLookup: vi.fn(async () => undefined),
}));

describe('Deep Scan', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  afterEach(() => {
    h.close();
    vi.mocked(scanHostPorts).mockReset();
  });

  it('joins a scan that is already running instead of scanning the device twice', async () => {
    const net = h.observatory.addNetwork({ name: 'LAN', kind: 'local', cidr: '192.168.74.0/24' });
    const { host } = h.observatory.upsertHost(net.id, '192.168.74.20', { discoveredBy: ['manual'] });
    let finish!: () => void;
    vi.mocked(scanHostPorts).mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([{ port: 22, protocol: 'tcp', open: true, service: 'ssh' }]))),
    );

    const first = h.observatory.deepScanHost(host.id);
    const second = h.observatory.deepScanHost(host.id);
    expect(scanHostPorts).toHaveBeenCalledTimes(1);
    finish();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(a!.ports.map((p) => p.port)).toEqual([22]);

    // Once it has finished, the next request scans again.
    vi.mocked(scanHostPorts).mockResolvedValue([]);
    await h.observatory.deepScanHost(host.id);
    expect(scanHostPorts).toHaveBeenCalledTimes(2);
  });
});

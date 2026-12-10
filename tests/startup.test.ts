import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StartupTimer, runStartup, saveReportFile, type StartupSteps } from '../src/main/startup';
import { OFFLINE_DISCOVERY, createHarness, makeAdapter } from './helpers/harness';
import { ObservatoryManager } from '../src/main/discovery/manager';
import type { NativeBridge } from '../src/main/nativeBridge';
import type { TailscaleStatusSnapshot } from '../src/main/discovery/tailscale';

const tailscale = vi.hoisted(() => ({ discover: vi.fn() }));
vi.mock('../src/main/discovery/tailscale', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/discovery/tailscale')>()),
  discoverTailscalePeers: tailscale.discover,
}));

const NO_TAILSCALE: TailscaleStatusSnapshot = { available: false, running: false, peers: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function steps(overrides: Partial<StartupSteps> = {}) {
  const calls: string[] = [];
  const all: StartupSteps = {
    openWindow: () => calls.push('window'),
    discover: async () => {
      calls.push('discover');
    },
    onDiscoverError: () => calls.push('error'),
    startMonitoring: () => calls.push('monitoring'),
    isQuitting: () => false,
    ...overrides,
  };
  return { calls, all };
}

describe('launch order', () => {
  // The slow start: v0.1.1 opened its window only after adapters, Tailscale and the ARP cache had been read.
  it('opens the window without waiting for discovery', async () => {
    const discovery = deferred<void>();
    const { calls, all } = steps({ discover: () => discovery.promise });

    const background = runStartup(all);
    expect(calls).toEqual(['window']);

    // However long discovery takes, the window is already open and nothing is probed yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(['window']);

    discovery.resolve();
    await background;
    expect(calls).toEqual(['window', 'monitoring']);
  });

  it('starts monitoring only after discovery has finished', async () => {
    const { calls, all } = steps();
    await runStartup(all);
    expect(calls).toEqual(['window', 'discover', 'monitoring']);
  });

  it('reports a failed discovery and still starts monitoring', async () => {
    const { calls, all } = steps({ discover: () => Promise.reject(new Error('no adapters')) });
    await runStartup(all);
    expect(calls).toEqual(['window', 'error', 'monitoring']);
  });

  it('starts nothing more once the app is quitting', async () => {
    const discovery = deferred<void>();
    let quitting = false;
    const { calls, all } = steps({ discover: () => discovery.promise, isQuitting: () => quitting });
    const background = runStartup(all);
    quitting = true;
    discovery.reject(new Error('database closed'));
    await background;
    expect(calls).toEqual(['window']);
  });

  it('does not start monitoring when the app quits while discovery is finishing', async () => {
    const discovery = deferred<void>();
    let quitting = false;
    const { calls, all } = steps({ discover: () => discovery.promise, isQuitting: () => quitting });
    const background = runStartup(all);
    quitting = true;
    discovery.resolve();
    await background;
    expect(calls).toEqual(['window']);
  });

  it('passes on an error from starting monitoring', async () => {
    const { all } = steps({
      startMonitoring: () => {
        throw new Error('boom');
      },
    });
    await expect(runStartup(all)).rejects.toThrow('boom');
  });
});

describe('discovery at launch', () => {
  it('asks Tailscale while the engine reads the adapters, not after', async () => {
    const h = createHarness();
    try {
      const order: string[] = [];
      const adapters = deferred<void>();
      const ts = deferred<TailscaleStatusSnapshot>();
      h.native.interfaces = [makeAdapter({ address: '192.168.1.10', cidr: '192.168.1.0/24' })];
      const readInterfaces = h.native.getInterfaces.bind(h.native);
      h.native.getInterfaces = async () => {
        order.push('adapters');
        await adapters.promise;
        return readInterfaces();
      };
      tailscale.discover.mockImplementation(() => {
        order.push('tailscale');
        return ts.promise;
      });

      const done = h.observatory.initialize();
      await new Promise((r) => setTimeout(r, 20));
      // Both are under way before either has answered.
      expect(order.sort()).toEqual(['adapters', 'tailscale']);

      adapters.resolve();
      ts.resolve(NO_TAILSCALE);
      await done;
      expect(h.observatory.getNetworks().map((n) => n.cidr)).toContain('192.168.1.0/24');
      // Asked once at launch, not a second time for the same answer.
      expect(tailscale.discover).toHaveBeenCalledTimes(1);
    } finally {
      h.close();
    }
  });
});

describe('a sweep asked for while Orb is still starting', () => {
  // Review finding on PR 4: with the window open before discovery, "Sweep All" could run on the adapter
  // address saved by the previous session.
  it('waits for the adapters to be read, then uses the address the PC has now', async () => {
    const h = createHarness();
    try {
      tailscale.discover.mockResolvedValue(NO_TAILSCALE);
      // Last session: the PC was 192.168.1.10.
      h.native.interfaces = [makeAdapter({ address: '192.168.1.10', cidr: '192.168.1.0/24' })];
      await h.observatory.initialize();
      h.observatory.stop();

      // This session: the address changed while Orb was closed, and the engine is slow to say so.
      const sweepSources: Array<string | undefined> = [];
      const arpSweep = h.native.arpSweep.bind(h.native);
      h.native.arpSweep = async (params: { ips: string[]; sourceIp?: string }) => {
        sweepSources.push(params.sourceIp);
        return arpSweep(params);
      };
      const adapters = deferred<void>();
      const readInterfaces = h.native.getInterfaces.bind(h.native);
      h.native.interfaces = [makeAdapter({ address: '192.168.1.77', cidr: '192.168.1.0/24' })];
      h.native.getInterfaces = async () => {
        await adapters.promise;
        return readInterfaces();
      };
      const relaunched = new ObservatoryManager(
        h.native as unknown as NativeBridge,
        h.db,
        h.alerts,
        () => {},
        () => {},
      );
      try {
        const started = relaunched.initialize();
        const sweep = relaunched.scanAllNetworks(OFFLINE_DISCOVERY);
        await new Promise((r) => setTimeout(r, 30));
        expect(sweepSources).toEqual([]);
        expect(h.native.pingBatchSizes).toEqual([]);
        expect(relaunched.getNetworks().every((n) => n.scanStatus !== 'scanning')).toBe(true);

        adapters.resolve();
        await started;
        await sweep;
        expect(sweepSources.length).toBeGreaterThan(0);
        expect(new Set(sweepSources)).toEqual(new Set(['192.168.1.77']));
      } finally {
        relaunched.stop();
      }
    } finally {
      h.close();
    }
  });

  it('does not hold a sweep back once startup is over, even if it failed', async () => {
    const h = createHarness();
    try {
      tailscale.discover.mockRejectedValue(new Error('tailscale broke'));
      await expect(h.observatory.initialize()).rejects.toThrow('tailscale broke');
      await h.observatory.scanAllNetworks(OFFLINE_DISCOVERY);
    } finally {
      h.close();
    }
  });
});

describe('StartupTimer', () => {
  it('records each step once, in milliseconds since the process started', () => {
    let now = 1_000;
    const timer = new StartupTimer('1.2.3', 1_000, () => now);
    now = 1_450;
    timer.mark('windowShown');
    now = 9_000;
    timer.mark('windowShown');
    expect(timer.has('windowShown')).toBe(true);
    expect(timer.has('windowShown', 'discoveryDone')).toBe(false);
    timer.mark('discoveryDone');
    expect(timer.report()).toEqual({
      version: '1.2.3',
      startedAt: new Date(1_000).toISOString(),
      marks: { windowShown: 450, discoveryDone: 8_000 },
      stalls: [],
      notes: [],
    });
  });

  // Jason's 22 s launch was mostly a blank window, which the step times alone cannot explain.
  it('records when the main thread stopped answering, and for how long', () => {
    let now = 5_000;
    const timer = new StartupTimer('1.2.3', 5_000, () => now);
    for (let i = 0; i < 10; i++) {
      timer.beat(50);
      now += 50;
    }
    // A slightly late beat is normal; a 20 s gap is the app being stuck.
    now += 120;
    timer.beat(50);
    now += 20_000;
    timer.beat(50);
    now += 50;
    timer.beat(50);
    expect(timer.report().stalls).toEqual([{ atMs: 620, forMs: 20_000 }]);
  });

  it('counts a block between the very first beat and the next one', () => {
    let now = 100;
    const timer = new StartupTimer('1.2.3', 0, () => now);
    timer.beat(50);
    now += 20_000;
    timer.beat(50);
    expect(timer.report().stalls).toEqual([{ atMs: 100, forMs: 20_000 }]);
  });

  it('keeps notes with the time they were made', () => {
    let now = 0;
    const timer = new StartupTimer('1.2.3', 0, () => now);
    now = 1_234;
    timer.note('GPU process gone: crashed (exit code 5)');
    expect(timer.report().notes).toEqual(['1234 ms: GPU process gone: crashed (exit code 5)']);
  });
});

describe('saving the timing report', () => {
  // Review finding on PR 6: writing straight over the file left broken JSON behind when the write failed.
  it('keeps the previous report when the new one cannot be written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-timing-'));
    try {
      const file = path.join(dir, 'startup-timing.json');
      expect(saveReportFile(file, { run: 1 })).toBe(true);

      const diskFull = {
        ...fs,
        writeFileSync: (target: fs.PathOrFileDescriptor) => {
          // Half a report reaches the disk, then the write fails.
          fs.writeFileSync(target, '{"run": 2, "ma');
          throw new Error('ENOSPC: no space left on device');
        },
      };
      expect(saveReportFile(file, { run: 2 }, diskFull)).toBe(false);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ run: 1 });
      expect(fs.readdirSync(dir)).toEqual(['startup-timing.json']);

      expect(saveReportFile(file, { run: 3 })).toBe(true);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ run: 3 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

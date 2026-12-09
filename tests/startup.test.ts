import { describe, expect, it, vi } from 'vitest';
import { StartupTimer, runStartup, type StartupSteps } from '../src/main/startup';
import { createHarness, makeAdapter } from './helpers/harness';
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
    });
  });
});

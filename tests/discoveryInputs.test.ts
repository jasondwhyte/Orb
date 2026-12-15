import { EventEmitter } from 'node:events';
import http from 'node:http';
import type net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
  dialog: {},
  shell: { openExternal: vi.fn() },
}));

/** Every tool Orb tried to start, and a way to make starting it fail the way Windows reports it. */
const spawned: Array<{ file: string; args: string[] }> = [];
let failToStart = new Set<string>();
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (file: string, args: string[]) => {
    spawned.push({ file, args });
    const child = new EventEmitter() as EventEmitter & { unref: () => void };
    child.unref = () => {};
    if (failToStart.has(file)) {
      setImmediate(() => child.emit('error', Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' })));
    }
    return child;
  },
}));

import { registerIpcHandlers, type IpcDependencies } from '../src/main/ipc';
import { parseMdnsPacket } from '../src/main/discovery/mdns';
import { fetchXmlMetadata } from '../src/main/discovery/ssdp';
import { validateDiscoveryOptions, validateSettingsPatch } from '../src/shared/validation';
import { createHarness, makeAdapter, OFFLINE_DISCOVERY, type Harness } from './helpers/harness';

const trusted = { senderFrame: { url: 'file:///orb/index.html', parent: null } };

describe('sweep options and settings from the window', () => {
  it('lets known sweep options through, typed and in range, and drops the rest', () => {
    expect(
      validateDiscoveryOptions({
        profile: 'deep',
        useIcmp: 1,
        usePortScan: 0,
        portPreset: 'web',
        customPorts: [443, 443, 22],
        icmpTimeoutMs: 99_999,
        icmpPayloadSize: -5,
        icmpTtl: 64.4,
        concurrency: 5000,
        sourceIp: '192.168.1.5',
        somethingElse: 'x',
        ...JSON.parse('{"__proto__":{"polluted":true},"constructor":1}'),
      }),
    ).toEqual({
      profile: 'deep',
      useIcmp: true,
      usePortScan: false,
      portPreset: 'web',
      customPorts: [443, 22],
      icmpTimeoutMs: 15_000,
      icmpPayloadSize: 0,
      icmpTtl: 64,
      concurrency: 256,
      sourceIp: '192.168.1.5',
    });
    expect(validateDiscoveryOptions(undefined)).toEqual({});
    // The Lab's port box has no length limit and is sent with every sweep.
    const many = Array.from({ length: 3000 }, (_, i) => i + 1);
    expect(validateDiscoveryOptions({ customPorts: many }).customPorts).toHaveLength(1024);
    expect(() => validateDiscoveryOptions('all')).toThrow(/Sweep options/);
    expect(() => validateDiscoveryOptions({ profile: 'everything' })).toThrow(/profile/);
    // An unknown port list used to reach the sweep and fail it halfway through.
    expect(() => validateDiscoveryOptions({ portPreset: 'everything' })).toThrow(/Port list/);
    expect(() => validateDiscoveryOptions({ customPorts: [70_000] })).toThrow(/Port/);
    expect(() => validateDiscoveryOptions({ concurrency: 'lots' })).toThrow(/number/);
    expect(() => validateDiscoveryOptions({ sourceIp: '-oProxyCommand=x' })).toThrow(/IPv4/);
  });

  it('stores only settings Orb knows, and checks saved sweep defaults like a sweep request', () => {
    expect(
      validateSettingsPatch({ theme: 'sapphire', minimizeToTray: 0, injected: { a: 1 }, discoveryDefaults: { concurrency: 9999, x: 1 } }),
    ).toEqual({
      theme: 'sapphire',
      minimizeToTray: false,
      discoveryDefaults: { concurrency: 256 },
    });
    expect(() => validateSettingsPatch({ theme: 'hotdog' })).toThrow(/Theme/);
    expect(() => validateSettingsPatch({ webhookFormat: ['slack'] })).toThrow(/format/);
    expect(() => validateSettingsPatch({ discoveryDefaults: { portPreset: 'nope' } })).toThrow(/Port list/);
    expect(validateSettingsPatch({ webhookUrl: '' })).toEqual({ webhookUrl: '' });
  });
});

describe('IPC: sweeps and launched tools', () => {
  let h: Harness | undefined;
  afterEach(() => {
    h?.close();
    h = undefined;
    handlers.clear();
    spawned.length = 0;
    failToStart = new Set();
  });

  function register() {
    h = createHarness();
    const deps: IpcDependencies = {
      isTrustedSender: () => true,
      native: h.native as never,
      db: h.db,
      alerts: h.alerts,
      observatory: h.observatory,
      scheduler: h.scheduler,
      tracer: { startSession: vi.fn(), stopSession: vi.fn(), runPathMtu: vi.fn() } as never,
      getBootstrap: () => ({ ok: true }) as never,
      broadcastState: () => {},
      updater: { check: vi.fn(async () => ({ channel: 'direct', state: 'idle' }) as const), installNow: vi.fn(() => true) },
      windowControls: { minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn(), toggleHud: vi.fn(), focusMain: vi.fn() },
    };
    registerIpcHandlers(deps);
    return h;
  }

  it('refuses a sweep with options it does not understand before anything is sent', async () => {
    const harness = register();
    harness.native.interfaces = [makeAdapter({ address: '192.168.1.5', cidr: '192.168.1.0/24' })];
    await harness.observatory.initialize();
    const net = harness.observatory.getNetworks().find((n) => n.kind === 'local')!;
    const scan = handlers.get('orb:network:scan')!;
    const scanAll = handlers.get('orb:network:scanAll')!;

    expect(() => scan(trusted, net.id, { ...OFFLINE_DISCOVERY, usePortScan: true, portPreset: 'everything' })).toThrow(/Port list/);
    expect(() => scanAll(trusted, { customPorts: 'all of them' })).toThrow(/Ports/);
    expect(harness.native.pingedTargets).toEqual([]);

    harness.native.alive = new Set(['192.168.1.9']);
    await expect(scan(trusted, net.id, OFFLINE_DISCOVERY)).resolves.toMatchObject({ foundCount: 1 });
  });

  it('stays up when a Windows tool cannot be started, and falls back to PowerShell for SSH', async () => {
    register();
    const launch = handlers.get('orb:win:launchTool')!;
    failToStart = new Set(['mstsc.exe', 'explorer.exe', 'wt.exe', 'powershell.exe']);
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      await expect(launch(trusted, { tool: 'rdp', target: '192.168.1.10' })).resolves.toEqual({ ok: true });
      await expect(launch(trusted, { tool: 'smb', target: 'nas' })).resolves.toEqual({ ok: true });
      await expect(launch(trusted, { tool: 'ssh', target: '192.168.1.10', port: 2222 })).resolves.toEqual({ ok: true });
      // Let the start failures arrive.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off('uncaughtException', onUncaught);
    }
    expect(uncaught).toEqual([]);
    expect(spawned.map((s) => s.file)).toEqual(['mstsc.exe', 'explorer.exe', 'wt.exe', 'powershell.exe']);
    expect(spawned[3].args).toEqual(['-NoExit', '-Command', 'ssh -p 2222 192.168.1.10']);
  });
});

describe('packets and addresses that devices on the network supply', () => {
  let server: http.Server | null = null;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  it('reads a UPnP description only from the device that announced it', async () => {
    let requests = 0;
    const port = await new Promise<number>((resolve) => {
      server = http.createServer((_req, res) => {
        requests++;
        res.end('<root><device><friendlyName>Router admin</friendlyName></device></root>');
      });
      server.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port));
    });
    const location = `http://127.0.0.1:${port}/desc.xml`;

    // A device at 192.168.1.66 announces a description that lives on another machine: not fetched.
    await expect(fetchXmlMetadata(location, '192.168.1.66')).resolves.toEqual({});
    expect(requests).toBe(0);

    await expect(fetchXmlMetadata(location, '127.0.0.1')).resolves.toMatchObject({ friendlyName: 'Router admin' });
    expect(requests).toBe(1);
  });

  it('reads mDNS answers, and never fails on a packet of junk', () => {
    // A response with one A record: printer.local -> 192.168.1.40
    const name = Buffer.concat([Buffer.from([7]), Buffer.from('printer'), Buffer.from([5]), Buffer.from('local'), Buffer.from([0])]);
    const header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    const record = Buffer.from([0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 192, 168, 1, 40]);
    const parsed = parseMdnsPacket(Buffer.concat([header, name, record]));
    expect(parsed.hostnames.get('192.168.1.40')).toBe('printer');

    // Same bytes every run: a small generator, not Math.random.
    let seed = 0x2f6e2b1;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let i = 0; i < 20_000; i++) {
      const junk = Buffer.alloc(next() % 96);
      for (let j = 0; j < junk.length; j++) junk[j] = next() & 0xff;
      // Claim plenty of records, and sprinkle compression pointers, so the parser is led as far as it will go.
      if (junk.length >= 12) junk.writeUInt16BE(next() % 40, 6);
      if (junk.length > 14 && i % 3 === 0) junk[12 + (next() % (junk.length - 13))] = 0xc0;
      expect(() => parseMdnsPacket(junk)).not.toThrow();
    }
  });
});

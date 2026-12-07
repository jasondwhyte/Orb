import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

// ipc.ts imports electron; stand in a registry so the real handlers can be exercised.
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
  dialog: {},
  shell: { openExternal: vi.fn() },
}));

import { registerIpcHandlers, type IpcDependencies } from '../src/main/ipc';
import { createRendererUrlCheck, hardenWebContents, isTrustedIpcSender } from '../src/main/security';
import { createHarness, type Harness } from './helpers/harness';

const PROD_URL = 'file:///C:/Program%20Files/Orb/resources/app.asar/dist/renderer/index.html';

describe('renderer URL check', () => {
  it('accepts only the bundled index.html in production, with any hash route', () => {
    const ok = createRendererUrlCheck(PROD_URL);
    expect(ok(PROD_URL)).toBe(true);
    expect(ok(`${PROD_URL}#/hud`)).toBe(true);
    expect(ok('file:///C:/Users/me/Downloads/evil.html')).toBe(false);
    expect(ok('https://example.com/')).toBe(false);
    expect(ok('not a url')).toBe(false);
  });

  it('accepts only the Vite origin in development', () => {
    const ok = createRendererUrlCheck('http://127.0.0.1:5173');
    expect(ok('http://127.0.0.1:5173/#/hud')).toBe(true);
    expect(ok('http://127.0.0.1:5174/')).toBe(false);
    expect(ok('http://localhost:5173/')).toBe(false);
  });

  it('trusts IPC only from the top frame of the renderer', () => {
    const ok = createRendererUrlCheck(PROD_URL);
    expect(isTrustedIpcSender({ senderFrame: { url: PROD_URL, parent: null } } as never, ok)).toBe(true);
    expect(isTrustedIpcSender({ senderFrame: { url: PROD_URL, parent: {} } } as never, ok)).toBe(false);
    expect(isTrustedIpcSender({ senderFrame: { url: 'https://example.com/', parent: null } } as never, ok)).toBe(false);
    expect(isTrustedIpcSender({ senderFrame: null } as never, ok)).toBe(false);
  });
});

describe('web contents hardening', () => {
  function fakeContents() {
    const emitter = new EventEmitter() as EventEmitter & { setWindowOpenHandler: (fn: (d: { url: string }) => unknown) => void };
    let openHandler: ((d: { url: string }) => unknown) | undefined;
    emitter.setWindowOpenHandler = (fn) => {
      openHandler = fn;
    };
    return { contents: emitter, openWindow: (url: string) => openHandler?.({ url }) };
  }

  function navigate(contents: EventEmitter, name: string, url: string): boolean {
    let prevented = false;
    contents.emit(name, { preventDefault: () => (prevented = true) }, url);
    return prevented;
  }

  it('keeps the window on Orb and sends web links to the browser', () => {
    const { contents, openWindow } = fakeContents();
    const opened: string[] = [];
    hardenWebContents(contents as never, createRendererUrlCheck(PROD_URL), (u) => opened.push(u));

    expect(navigate(contents, 'will-navigate', `${PROD_URL}#/settings`)).toBe(false);
    expect(navigate(contents, 'will-navigate', 'https://example.com/')).toBe(true);
    expect(navigate(contents, 'will-navigate', 'file:///C:/Windows/System32/')).toBe(true);
    expect(navigate(contents, 'will-redirect', 'https://example.com/')).toBe(true);
    expect(navigate(contents, 'will-attach-webview', 'https://example.com/')).toBe(true);
    expect(opened).toEqual(['https://example.com/']);

    expect(openWindow('https://github.com/')).toEqual({ action: 'deny' });
    expect(openWindow('file:///C:/secret.txt')).toEqual({ action: 'deny' });
    expect(opened).toEqual(['https://example.com/', 'https://github.com/']);
  });
});

describe('IPC gate', () => {
  let h: Harness | undefined;
  afterEach(() => {
    h?.close();
    h = undefined;
    handlers.clear();
  });

  function register() {
    h = createHarness();
    const isRendererUrl = createRendererUrlCheck(PROD_URL);
    const deps: IpcDependencies = {
      isTrustedSender: (event) => isTrustedIpcSender(event, isRendererUrl),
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
    return deps;
  }

  const trusted = { senderFrame: { url: PROD_URL, parent: null } };
  const foreign = { senderFrame: { url: 'https://example.com/', parent: null } };

  it('refuses every channel when the caller is not Orb', async () => {
    const deps = register();
    expect(handlers.size).toBeGreaterThan(30);
    for (const [channel, fn] of handlers) {
      expect(() => fn(foreign), channel).toThrow(/untrusted frame/);
    }
    expect(deps.windowControls.close).not.toHaveBeenCalled();
    expect(deps.updater.check).not.toHaveBeenCalled();
    expect(deps.updater.installNow).not.toHaveBeenCalled();
  });

  it('checks for updates when automatic updates are switched on, and only then', () => {
    const deps = register();
    const update = handlers.get('orb:settings:update')!;
    expect(h!.observatory.getSettings().autoUpdate).toBe(true);
    update(trusted, { autoUpdate: true });
    update(trusted, { soundEnabled: true });
    update(trusted, { autoUpdate: false });
    expect(deps.updater.check).not.toHaveBeenCalled();
    expect(h!.observatory.getSettings().autoUpdate).toBe(false);
    update(trusted, { autoUpdate: 'yes' });
    expect(h!.observatory.getSettings().autoUpdate).toBe(true);
    expect(deps.updater.check).toHaveBeenCalledTimes(1);

    handlers.get('orb:update:check')!(trusted);
    expect(deps.updater.check).toHaveBeenCalledTimes(2);
    expect(handlers.get('orb:update:install')!(trusted)).toBe(true);
  });

  it('answers Orb and validates diagnostic input', async () => {
    const deps = register();
    expect(handlers.get('orb:bootstrap')!(trusted)).toEqual({ ok: true });
    expect(() => handlers.get('orb:diag:traceStart')!(trusted, { target: '1.1.1.1; calc' })).toThrow('Target must be');
    handlers.get('orb:diag:traceStart')!(trusted, { target: '1.1.1.1', maxHops: 30 });
    expect(deps.tracer.startSession).toHaveBeenCalledWith(expect.objectContaining({ target: '1.1.1.1', maxHops: 30 }));
    await expect(Promise.resolve(handlers.get('orb:host:wol')!(trusted, 'nope', undefined))).resolves.toMatchObject({ ok: false });
    await expect(Promise.resolve(handlers.get('orb:host:wol')!(trusted, '00:11:22:33:44:55', 'example.com'))).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('Broadcast address'),
    });
  });

  it('opens IPv6 web targets in brackets and refuses tools that cannot take them', async () => {
    register();
    const { shell } = await import('electron');
    await handlers.get('orb:win:launchTool')!(trusted, { tool: 'https', target: '2001:db8::1', port: 8443 });
    expect(shell.openExternal).toHaveBeenCalledWith('https://[2001:db8::1]:8443');
    await expect(
      Promise.resolve(handlers.get('orb:win:launchTool')!(trusted, { tool: 'smb', target: '2001:db8::1' })),
    ).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      Promise.resolve(handlers.get('orb:win:launchTool')!(trusted, { tool: 'http', target: 'fe80::1%12' })),
    ).resolves.toMatchObject({
      ok: false,
    });
  });
});

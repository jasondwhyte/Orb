import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { NativeBridge, describeExitCode, type NativeEngineStatus } from '../src/main/nativeBridge';

const FAKE_ENGINE = path.resolve(__dirname, 'fixtures/fake-engine.cjs');

describe('NativeBridge lifecycle and failure handling', () => {
  const bridges: NativeBridge[] = [];
  const make = (exe: string, args: string[] = [], respawnMinIntervalMs = 0) => {
    const b = new NativeBridge(exe, args, { respawnMinIntervalMs });
    bridges.push(b);
    return b;
  };

  afterEach(() => {
    for (const b of bridges.splice(0)) b.stop();
  });

  it('reports a missing engine instead of throwing, and rejects calls with the reason', async () => {
    const b = make(path.resolve(__dirname, 'does-not-exist/OrbEngine.exe'));
    expect(b.start()).toBe(false);
    expect(b.getStatus().ok).toBe(false);
    expect(b.getStatus().error).toMatch(/not found/);
    await expect(b.health()).rejects.toThrow(/not found/);
  });

  it('talks to a running engine over line-delimited JSON', async () => {
    const b = make(process.execPath, [FAKE_ENGINE]);
    expect(b.start()).toBe(true);
    const health = await b.health();
    expect(health.version).toBe('fake');
    const ping = await b.ping({ target: '127.0.0.1' });
    expect(ping.alive).toBe(true);
    expect(b.getStatus().ok).toBe(true);
    await expect(b.call('nope')).rejects.toThrow('Unknown command: nope');
  });

  it('survives the engine crashing mid-call and restarts it on the next call', async () => {
    const b = make(process.execPath, [FAKE_ENGINE]);
    const statuses: NativeEngineStatus[] = [];
    b.onStatusChange((s) => statuses.push(s));
    b.start();
    await b.health();

    const hanging = b.call('hang', {}, 10_000);
    await expect(b.call('crash')).rejects.toThrow(/exited unexpectedly \(code 3\): Unhandled exception: simulated crash/);
    await expect(hanging).rejects.toThrow(/exited unexpectedly/);
    expect(statuses.at(-1)?.ok).toBe(false);

    const health = await b.health();
    expect(health.version).toBe('fake');
    expect(statuses.at(-1)?.ok).toBe(true);
  });

  it('does not crash the main process with EPIPE when the engine dies at startup', async () => {
    const b = make(process.execPath, [FAKE_ENGINE, 'exit-immediately'], 60_000);
    b.start();
    // Fire calls into a pipe whose reader is gone; any unhandled 'error' event would fail this test run.
    const results = await Promise.allSettled([b.health(), b.health(), b.call('ping', { target: 'x'.repeat(200_000) })]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(b.getStatus().ok).toBe(false);
    // Respawn is rate-limited so a broken engine cannot spin.
    await expect(b.health()).rejects.toThrow(/exited unexpectedly/);
  });

  it('names the exit codes Windows uses when the engine runs out of memory', () => {
    // 0xC00000FD: "A new guard page for the stack cannot be created".
    expect(describeExitCode(3221225725)).toMatch(/stack overflow: Windows was most likely out of memory/);
    expect(describeExitCode(-1073741571)).toMatch(/stack overflow/);
    expect(describeExitCode(0x800703e9)).toMatch(/stack overflow/);
    expect(describeExitCode(0xc0000017)).toBe('code 3221225495, out of memory');
    expect(describeExitCode(1)).toBe('code 1');
    expect(describeExitCode(null)).toBe('code null');
  });

  it('times out calls the engine never answers', async () => {
    const b = make(process.execPath, [FAKE_ENGINE]);
    b.start();
    await expect(b.call('hang', {}, 150)).rejects.toThrow(/timed out after 150ms/);
  });
});

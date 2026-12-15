import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
// @ts-expect-error plain .mjs script without type declarations
import { checkFuseWire, expectedFuses, FUSE_OFF, FUSE_ON } from '../scripts/check-fuses.mjs';

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-fuses.mjs');
const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-fuses-'));

/** A stand-in for Orb.exe: some bytes, then a V1 fuse wire with Electron's default fuse states. */
function fakeElectron(name: string): string {
  // RunAsNode on, cookie encryption off, NODE_OPTIONS on, --inspect on, asar integrity off, load-only-asar off,
  // browser V8 snapshot off, file:// privileges on, and a ninth fuse (on) that @electron/fuses 1.8 has no name
  // for: the wire read from an unflipped Electron 45.7.0 binary.
  const defaults = [FUSE_ON, FUSE_OFF, FUSE_ON, FUSE_ON, FUSE_OFF, FUSE_OFF, FUSE_OFF, FUSE_ON, FUSE_ON];
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    Buffer.concat([Buffer.alloc(64, 0x90), Buffer.from(SENTINEL), Buffer.from([1, defaults.length, ...defaults]), Buffer.alloc(64)]),
  );
  return file;
}

function runCheck(exe: string): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, exe], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: e.stdout + e.stderr };
  }
}

/** Flip a fake binary the way electron-builder does, from package.json's build.electronFuses. */
async function flipLikeElectronBuilder(file: string, overrides: Partial<Record<FuseV1Options, boolean>> = {}) {
  const want = expectedFuses(path.join(ROOT, 'package.json')) as Record<string, boolean>;
  const config: Record<number, boolean> = {};
  for (const [key, value] of Object.entries(want)) {
    config[FuseV1Options[(key.charAt(0).toUpperCase() + key.slice(1)) as keyof typeof FuseV1Options]] = value;
  }
  await flipFuses(file, { version: FuseVersion.V1, ...config, ...overrides });
}

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Electron fuse check (CI gate for the packaged app)', () => {
  it('package.json locks down the fuses that matter', () => {
    expect(expectedFuses(path.join(ROOT, 'package.json'))).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableCookieEncryption: true,
      onlyLoadAppFromAsar: true,
    });
  });

  it('fails an Electron binary whose fuses were never flipped', () => {
    const { code, out } = runCheck(fakeElectron('unflipped.exe'));
    expect(code).toBe(1);
    for (const name of [
      'RunAsNode: expected off, found on',
      'EnableCookieEncryption: expected on, found off',
      'EnableNodeOptionsEnvironmentVariable: expected off, found on',
      'EnableNodeCliInspectArguments: expected off, found on',
      'OnlyLoadAppFromAsar: expected on, found off',
    ]) {
      expect(out).toContain(name);
    }
  });

  it('passes a binary flipped as electron-builder does from package.json', async () => {
    const file = fakeElectron('flipped.exe');
    await flipLikeElectronBuilder(file);
    const { code, out } = runCheck(file);
    expect(out).toContain('All 5 fuses are set as package.json asks.');
    expect(code).toBe(0);
  });

  it('leaves a fuse it has no name for as the Electron binary shipped it', async () => {
    const file = fakeElectron('ninth-fuse.exe');
    await flipLikeElectronBuilder(file);
    const wire = (await getCurrentFuseWire(file)) as unknown as Record<number, number>;
    expect(wire[8]).toBe(FUSE_ON);
    expect(wire[FuseV1Options.GrantFileProtocolExtraPrivileges]).toBe(FUSE_ON);
  });

  it('fails when a single fuse is wrong', async () => {
    const file = fakeElectron('one-wrong.exe');
    await flipLikeElectronBuilder(file, { [FuseV1Options.RunAsNode]: true });
    const { code, out } = runCheck(file);
    expect(code).toBe(1);
    expect(out).toContain('RunAsNode: expected off, found on');
    expect(out).not.toContain('OnlyLoadAppFromAsar: expected');
  });

  it('fails a file with no fuse wire at all', () => {
    const file = path.join(dir, 'not-electron.exe');
    fs.writeFileSync(file, Buffer.alloc(256, 0x41));
    expect(runCheck(file).code).toBe(1);
  });

  it('still loads when Git checks the script out with Windows line endings', async () => {
    // Windows runners check files out with CRLF; a "#!" line ending in \r broke the import there.
    const crlfDir = fs.mkdtempSync(path.join(ROOT, 'scripts', '.crlf-'));
    try {
      const copy = path.join(crlfDir, 'check-fuses.mjs');
      fs.writeFileSync(copy, fs.readFileSync(SCRIPT, 'utf8').replace(/\r?\n/g, '\r\n'));
      const mod = await import(/* @vite-ignore */ copy);
      expect(mod.checkFuseWire({ version: '1', [FuseV1Options.RunAsNode]: FUSE_OFF }, { runAsNode: false })).toEqual([]);
    } finally {
      fs.rmSync(crlfDir, { recursive: true, force: true });
    }
  });

  it('treats a missing or removed fuse as wrong', () => {
    expect(checkFuseWire({ version: '1', [FuseV1Options.RunAsNode]: 114 }, { runAsNode: false })).toEqual([
      'RunAsNode: expected off, found removed',
    ]);
    expect(checkFuseWire({ version: '1' }, { onlyLoadAppFromAsar: true })).toEqual(['OnlyLoadAppFromAsar: expected on, found missing']);
    expect(checkFuseWire({ version: '2' }, {})).toEqual(['Unknown fuse wire version 2']);
  });
});

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateStatus } from '../src/shared/types';
import { isNewerVersion, isValidPublicKey, verifySignedManifest } from '../src/main/updater/manifest';
import { launchDetached } from '../src/main/updater/launch';
import { tasklistShows, uninstallEntriesMention } from '../src/main/updater/windows';
import { Updater, parseUpdateConfig, resolveUpdateChannel, type UpdateConfig, type UpdaterDeps } from '../src/main/updater/updater';

function makeKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKey,
  };
}

function signManifest(manifest: unknown, privateKey: crypto.KeyObject): string {
  const payload = Buffer.from(JSON.stringify(manifest));
  return JSON.stringify({ payload: payload.toString('base64'), signature: crypto.sign(null, payload, privateKey).toString('base64') });
}

function describeInstaller(file: string, bytes: Buffer, version: string) {
  return { version, file, sha512: crypto.createHash('sha512').update(bytes).digest('base64'), size: bytes.length };
}

const keys = makeKeys();
const INSTALLER = Buffer.from('MZ pretend installer '.repeat(5000));

describe('update manifest', () => {
  const good = describeInstaller('Orb-Setup-1.2.3.exe', INSTALLER, '1.2.3');

  it('accepts a manifest signed with the trusted key', () => {
    expect(verifySignedManifest(signManifest(good, keys.privateKey), keys.publicKey)).toEqual(good);
  });

  it('rejects a manifest signed with any other key', () => {
    const other = makeKeys();
    expect(() => verifySignedManifest(signManifest(good, other.privateKey), keys.publicKey)).toThrow(/signature/);
  });

  it('rejects a payload changed after signing', () => {
    const signed = JSON.parse(signManifest(good, keys.privateKey)) as { payload: string; signature: string };
    signed.payload = Buffer.from(JSON.stringify({ ...good, version: '9.9.9' })).toString('base64');
    expect(() => verifySignedManifest(JSON.stringify(signed), keys.publicKey)).toThrow(/signature/);
  });

  it('rejects unsigned, malformed and oversized input', () => {
    expect(() => verifySignedManifest('not json', keys.publicKey)).toThrow();
    expect(() => verifySignedManifest('null', keys.publicKey)).toThrow();
    expect(() => verifySignedManifest(JSON.stringify(good), keys.publicKey)).toThrow(/payload/);
    expect(() => verifySignedManifest(JSON.stringify({ payload: 'e30=' }), keys.publicKey)).toThrow(/signature/);
    expect(() => verifySignedManifest(' '.repeat(70_000), keys.publicKey)).toThrow(/too large/);
  });

  it.each([
    ['a path instead of a file name', { file: '..\\..\\evil.exe' }],
    ['a nested path', { file: 'sub/Orb.exe' }],
    ['a file that is not an installer', { file: 'Orb.bat' }],
    ['a pre-release version', { version: '1.2.3-beta' }],
    ['a bad hash', { sha512: 'abcd' }],
    ['a zero size', { size: 0 }],
    ['a fractional size', { size: 1.5 }],
  ])('rejects a correctly signed manifest with %s', (_name, change) => {
    expect(() => verifySignedManifest(signManifest({ ...good, ...change }, keys.privateKey), keys.publicKey)).toThrow();
  });

  it('compares versions numerically and never treats junk as newer', () => {
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('2.0.0-beta', '1.0.0')).toBe(false);
    expect(isNewerVersion('latest', '1.0.0')).toBe(false);
    expect(isNewerVersion('2.0.0', 'dev')).toBe(false);
  });

  it('recognises only Ed25519 public keys', () => {
    expect(isValidPublicKey(keys.publicKey)).toBe(true);
    expect(isValidPublicKey('')).toBe(false);
    expect(isValidPublicKey('AAAA')).toBe(false);
    expect(isValidPublicKey(undefined)).toBe(false);
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' });
    expect(isValidPublicKey(rsa.toString('base64'))).toBe(false);
  });

  it('reads manifests written by the release script', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-manifest-'));
    try {
      const installer = path.join(dir, 'Orb-Setup-3.4.5.exe');
      fs.writeFileSync(installer, INSTALLER);
      const script = path.resolve(__dirname, '../scripts/make-update-manifest.mjs');
      const generated = JSON.parse(
        execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/update-keys.mjs'), '--json'], { encoding: 'utf8' }),
      ) as { publicKey: string; privateKey: string };
      const run = (env: Record<string, string>, ...args: string[]) =>
        execFileSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, stdio: 'pipe' });

      run({ UPDATE_SIGNING_KEY: generated.privateKey, UPDATE_PUBLIC_KEY: generated.publicKey }, installer, '--version', '3.4.5');
      const manifest = verifySignedManifest(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'), generated.publicKey);
      expect(manifest).toEqual(describeInstaller('Orb-Setup-3.4.5.exe', INSTALLER, '3.4.5'));

      // A signing key that doesn't match the public key in the build is caught at release time.
      expect(() => run({ UPDATE_SIGNING_KEY: generated.privateKey, UPDATE_PUBLIC_KEY: keys.publicKey }, installer)).toThrow(/not a pair/);
      expect(() => run({ UPDATE_SIGNING_KEY: '' }, installer)).toThrow(/UPDATE_SIGNING_KEY/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('update configuration', () => {
  it('accepts an https feed and normalises it to a folder', () => {
    expect(parseUpdateConfig({ feedUrl: 'https://github.com/o/r/releases/latest/download', publicKey: keys.publicKey })).toEqual({
      feedUrl: 'https://github.com/o/r/releases/latest/download/',
      publicKey: keys.publicKey,
    });
  });

  it('allows plain http only for a feed on this machine', () => {
    expect(parseUpdateConfig({ feedUrl: 'http://127.0.0.1:8377/', publicKey: keys.publicKey })).not.toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'http://example.com/', publicKey: keys.publicKey })).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'http://127.0.0.1.example.com/', publicKey: keys.publicKey })).toBeNull();
  });

  it('refuses a missing or unusable feed or key', () => {
    expect(parseUpdateConfig(undefined)).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'https://example.com/' })).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'https://example.com/', publicKey: 'nope' })).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'file:///C:/feed/', publicKey: keys.publicKey })).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'https://user:pw@example.com/', publicKey: keys.publicKey })).toBeNull();
    expect(parseUpdateConfig({ feedUrl: 'not a url', publicKey: keys.publicKey })).toBeNull();
  });
});

describe('who updates this copy', () => {
  const config: UpdateConfig = { feedUrl: 'https://example.com/', publicKey: keys.publicKey };
  const installed = {
    platform: 'win32',
    isPackaged: true,
    windowsStore: false,
    config,
    installDir: 'C:\\x',
    listDir: () => ['Orb.exe', 'Uninstall Orb.exe'],
  };

  it('lets an installed release build update itself', () => {
    expect(resolveUpdateChannel(installed)).toBe('direct');
  });

  it('leaves a Microsoft Store install to the Store, even if the build carries a feed', () => {
    expect(resolveUpdateChannel({ ...installed, windowsStore: true })).toBe('store');
  });

  it('does nothing for development, unpacked, feedless or non-Windows copies', () => {
    expect(resolveUpdateChannel({ ...installed, isPackaged: false })).toBe('none');
    expect(resolveUpdateChannel({ ...installed, config: null })).toBe('none');
    expect(resolveUpdateChannel({ ...installed, platform: 'linux' })).toBe('none');
    expect(resolveUpdateChannel({ ...installed, listDir: () => ['Orb.exe'] })).toBe('none');
    expect(
      resolveUpdateChannel({
        ...installed,
        listDir: () => {
          throw new Error('gone');
        },
      }),
    ).toBe('none');
  });
});

describe('Updater', () => {
  let dir: string;
  let server: http.Server;
  let feed: Record<string, Buffer | string>;
  let requests: string[];
  let launches: Array<{ file: string; args: string[] }>;
  let statuses: UpdateStatus[];
  let enabled: boolean;
  let writable: boolean;
  let perUser: boolean;
  let runningInstallers: string[];
  let clock: number;
  let config: UpdateConfig;

  const publish = (version: string, bytes: Buffer = INSTALLER, signingKey = keys.privateKey) => {
    const file = `Orb-Setup-${version}.exe`;
    feed[file] = bytes;
    feed['update.json'] = signManifest(describeInstaller(file, bytes, version), signingKey);
    return file;
  };

  const make = (overrides: Partial<UpdaterDeps> = {}) =>
    new Updater({
      channel: 'direct',
      config,
      currentVersion: '1.0.0',
      dir: path.join(dir, 'updates'),
      installDir: dir,
      fetch,
      launchInstaller: (file, args) => launches.push({ file, args }),
      isEnabled: () => enabled,
      onStatus: (s) => statuses.push(s),
      now: () => clock,
      canWriteInstallDir: () => writable,
      isPerUserInstall: () => perUser,
      isProcessRunning: (name) => runningInstallers.includes(name),
      ...overrides,
    });

  const staged = () => {
    try {
      return fs.readdirSync(path.join(dir, 'updates')).sort();
    } catch {
      return [];
    }
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-updater-'));
    feed = {};
    requests = [];
    launches = [];
    statuses = [];
    enabled = true;
    writable = true;
    perUser = true;
    runningInstallers = [];
    clock = Date.UTC(2026, 11, 1);
    server = http.createServer((req, res) => {
      const name = decodeURIComponent((req.url ?? '/').replace(/^\/feed\//, ''));
      requests.push(name);
      const body = feed[name];
      if (body === undefined) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    config = parseUpdateConfig({ feedUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/feed`, publicKey: keys.publicKey })!;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('downloads and verifies a newer version without launching anything', async () => {
    const file = publish('1.1.0');
    const status = await make().checkNow();

    expect(status).toMatchObject({ channel: 'direct', state: 'ready', availableVersion: '1.1.0', lastCheckedAt: clock });
    expect(status.needsAdmin).toBeUndefined();
    expect(staged()).toEqual([file, 'pending.json']);
    expect(fs.readFileSync(path.join(dir, 'updates', file))).toEqual(INSTALLER);
    expect(launches).toEqual([]);
    expect(statuses.map((s) => s.state)).toEqual(['checking', 'downloading', 'ready']);
  });

  it('installs silently when the app closes, without reopening it', async () => {
    const file = publish('1.1.0');
    const updater = make();
    await updater.checkNow();

    expect(updater.applyOnQuit()).toBe(true);
    expect(launches).toEqual([{ file: path.join(dir, 'updates', file), args: ['--updated', '/S', '/currentuser'] }]);
    // Quitting twice (or a second handler) must not start a second installer.
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toHaveLength(1);
  });

  it('installs at the next launch when the app never got to close cleanly, and reopens', async () => {
    const file = publish('1.1.0');
    await make().checkNow();

    // A new process: nothing in memory, only what was staged on disk.
    const next = make();
    expect(next.applyPendingAtStartup()).toBe(true);
    expect(launches).toEqual([{ file: path.join(dir, 'updates', file), args: ['--updated', '/S', '/currentuser', '--force-run'] }]);
    // The app is on its way out; its quit handler must not start the installer again.
    expect(next.applyOnQuit()).toBe(false);
  });

  it('cleans up once the new version is the one running', async () => {
    publish('1.1.0');
    await make().checkNow();
    expect(staged()).not.toEqual([]);

    const updated = make({ currentVersion: '1.1.0' });
    expect(updated.applyPendingAtStartup()).toBe(false);
    expect(launches).toEqual([]);
    expect(staged()).toEqual([]);
    expect((await updated.checkNow()).state).toBe('idle');
  });

  it('does nothing when already up to date, or when the feed offers an older version', async () => {
    publish('1.0.0');
    expect(await make().checkNow()).toMatchObject({ state: 'idle', lastCheckedAt: clock });
    publish('0.9.0');
    expect((await make().checkNow()).state).toBe('idle');
    expect(staged()).toEqual([]);
    expect(requests.filter((r) => r.endsWith('.exe'))).toEqual([]);
  });

  it('refuses a manifest signed with the wrong key', async () => {
    publish('1.1.0', INSTALLER, makeKeys().privateKey);
    const status = await make().checkNow();
    expect(status.state).toBe('error');
    expect(status.error).toMatch(/signature/);
    expect(requests.filter((r) => r.endsWith('.exe'))).toEqual([]);
    expect(staged()).toEqual([]);
  });

  it('refuses an installer that does not match the signed hash', async () => {
    const file = publish('1.1.0');
    const swapped = Buffer.from(INSTALLER);
    swapped[10] ^= 0xff;
    feed[file] = swapped;
    const updater = make();
    const status = await updater.checkNow();

    expect(status.state).toBe('error');
    expect(status.error).toMatch(/signed hash/);
    expect(staged()).toEqual([]);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
  });

  it('stops a download that runs past its signed size', async () => {
    const file = publish('1.1.0');
    feed[file] = Buffer.concat([INSTALLER, Buffer.alloc(200_000)]);
    const status = await make().checkNow();
    expect(status.error).toMatch(/larger than its signed size/);
    expect(staged()).toEqual([]);
  });

  it('never runs a staged installer that was changed on disk', async () => {
    const file = publish('1.1.0');
    await make().checkNow();
    const target = path.join(dir, 'updates', file);
    const tampered = Buffer.from(INSTALLER);
    tampered[0] ^= 0xff;
    fs.writeFileSync(target, tampered);

    const next = make();
    expect(next.applyPendingAtStartup()).toBe(false);
    expect(next.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
    expect(staged()).toEqual([]);
  });

  it('never runs an installer named by a forged pending record', async () => {
    publish('1.1.0');
    await make().checkNow();
    const updates = path.join(dir, 'updates');
    const evil = Buffer.from('evil');
    fs.writeFileSync(path.join(updates, 'evil.exe'), evil);
    const forged = signManifest(describeInstaller('evil.exe', evil, '9.0.0'), makeKeys().privateKey);
    fs.writeFileSync(path.join(updates, 'pending.json'), JSON.stringify({ manifest: forged, attempts: 0, startupAttempts: 0 }));

    expect(make().applyPendingAtStartup()).toBe(false);
    expect(launches).toEqual([]);
  });

  it('reports the failure and keeps running when the feed is down or missing', async () => {
    expect((await make().checkNow()).error).toMatch(/404/);
    await new Promise((resolve) => server.close(resolve));
    const status = await make().checkNow();
    expect(status.state).toBe('error');
    expect(status.error).toMatch(/Couldn't check for updates/);
    server = http.createServer().listen(0, '127.0.0.1');
  });

  it('downloads once, not on every check', async () => {
    publish('1.1.0');
    const updater = make();
    await updater.checkNow();
    await updater.checkNow();
    await make().checkNow();
    expect(requests.filter((r) => r.endsWith('.exe'))).toHaveLength(1);
  });

  it('replaces a staged version when a newer one is published', async () => {
    publish('1.1.0');
    const updater = make();
    await updater.checkNow();
    const newer = publish('1.2.0', Buffer.from('second installer'));
    expect(await updater.checkNow()).toMatchObject({ state: 'ready', availableVersion: '1.2.0' });
    expect(staged()).toEqual([newer, 'pending.json']);
  });

  it('respects the setting: no checks and no installs while automatic updates are off', async () => {
    publish('1.1.0');
    enabled = false;
    const updater = make();
    expect((await updater.checkNow()).state).toBe('idle');
    expect(requests).toEqual([]);

    // Something staged earlier stays put while the setting is off.
    enabled = true;
    await updater.checkNow();
    enabled = false;
    expect(make().applyPendingAtStartup()).toBe(false);
    expect(make().applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
  });

  it('still lets the user check and update by hand while automatic updates are off', async () => {
    const file = publish('1.1.0');
    enabled = false;
    const updater = make();
    expect((await updater.checkNow({ force: true })).state).toBe('ready');
    expect(updater.requestInstallNow()).toBe(true);
    expect(updater.applyOnQuit()).toBe(true);
    expect(launches).toEqual([{ file: path.join(dir, 'updates', file), args: ['--updated', '/S', '/currentuser', '--force-run'] }]);
  });

  it('has nothing to install by hand when nothing is staged', () => {
    const updater = make();
    expect(updater.requestInstallNow()).toBe(false);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
  });

  it('does not install silently into a folder that needs administrator rights', async () => {
    const file = publish('1.1.0');
    writable = false;
    const updater = make();
    expect(await updater.checkNow()).toMatchObject({ state: 'ready', needsAdmin: true });
    expect(updater.applyPendingAtStartup()).toBe(false);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);

    // Asked for by the user, the installer runs visibly so Windows can ask for permission.
    expect(updater.requestInstallNow()).toBe(true);
    expect(updater.applyOnQuit()).toBe(true);
    expect(launches).toEqual([{ file: path.join(dir, 'updates', file), args: ['--updated', '--force-run'] }]);
  });

  it('does not install silently into an all-users copy, even when run as administrator', async () => {
    const file = publish('1.1.0');
    // Elevated, so the folder is writable, but Windows has this copy registered for all users.
    writable = true;
    perUser = false;
    const updater = make();
    expect(await updater.checkNow()).toMatchObject({ state: 'ready', needsAdmin: true });
    expect(updater.applyPendingAtStartup()).toBe(false);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);

    expect(updater.requestInstallNow()).toBe(true);
    expect(updater.applyOnQuit()).toBe(true);
    // Shown, not silent, and without /currentuser, so the installer keeps the all-users scope.
    expect(launches).toEqual([{ file: path.join(dir, 'updates', file), args: ['--updated', '--force-run'] }]);
  });

  it('does not start a second installer while the first is still open, however long that takes', async () => {
    const file = publish('1.1.0');
    await make().checkNow();
    expect(make().applyOnQuit()).toBe(true);

    // An hour later the first installer is still sitting at a prompt.
    clock += 3600_000;
    runningInstallers = [file];
    const blocked = make();
    expect(blocked.applyPendingAtStartup()).toBe(false);
    expect(blocked.requestInstallNow()).toBe(false);
    expect(blocked.getStatus().error).toMatch(/already being installed/);
    expect(blocked.applyOnQuit()).toBe(false);
    expect(launches).toHaveLength(1);

    // Once it has gone (cancelled, say), the update can be tried again.
    runningInstallers = [];
    expect(make().applyOnQuit()).toBe(true);
    expect(launches).toHaveLength(2);
  });

  it('leaves a running installer and its record alone when the feed moves on', async () => {
    const first = publish('1.1.0');
    await make().checkNow();
    expect(make().applyOnQuit()).toBe(true);
    clock += 3600_000;
    runningInstallers = [first];

    // A newer release, and later a withdrawal, arrive while the first installer is still open.
    publish('1.2.0', Buffer.from('second installer'));
    const reopened = make();
    expect(await reopened.checkNow({ force: true })).toMatchObject({ state: 'ready', availableVersion: '1.1.0' });
    publish('1.0.0');
    await reopened.checkNow({ force: true });
    expect(requests).toEqual(['update.json', first]);
    expect(staged()).toEqual([first, 'pending.json']);
    expect(reopened.requestInstallNow()).toBe(false);
    expect(reopened.applyOnQuit()).toBe(false);
    expect(launches).toHaveLength(1);

    // Once that installer has gone, the feed is followed again.
    runningInstallers = [];
    const second = publish('1.2.0', Buffer.from('second installer'));
    expect(await make().checkNow()).toMatchObject({ state: 'ready', availableVersion: '1.2.0' });
    expect(staged()).toEqual([second, 'pending.json']);
  });

  it('tries at launch only once per version, so a failing install cannot keep closing the app', async () => {
    publish('1.1.0');
    await make().checkNow();
    expect(make().applyPendingAtStartup()).toBe(true);
    clock += 10 * 60_000;
    // Still the old version at the next launch: open normally this time.
    expect(make().applyPendingAtStartup()).toBe(false);
    expect(launches).toHaveLength(1);
  });

  it('gives up on a version that will not install, then tries again days later', async () => {
    publish('1.1.0');
    await make().checkNow();
    for (let i = 0; i < 3; i++) {
      expect(make().applyOnQuit()).toBe(true);
      clock += 10 * 60_000;
    }
    const stuck = make();
    expect(stuck.applyOnQuit()).toBe(false);
    expect(launches).toHaveLength(3);
    expect(stuck.getStatus()).toMatchObject({ state: 'error', error: expect.stringMatching(/could not be installed/) });
    expect(staged()).toEqual(['state.json']);

    // The same version is left alone for now...
    const before = requests.filter((r) => r.endsWith('.exe')).length;
    expect((await make().checkNow()).state).toBe('error');
    expect(requests.filter((r) => r.endsWith('.exe'))).toHaveLength(before);
    // ...a newer one is picked up straight away...
    publish('1.1.1');
    expect(await make().checkNow()).toMatchObject({ state: 'ready', availableVersion: '1.1.1' });
    // ...and the stuck one gets another go after the back-off.
    publish('1.1.0');
    fs.rmSync(path.join(dir, 'updates', 'pending.json'));
    clock += 4 * 24 * 3600_000;
    expect(await make().checkNow()).toMatchObject({ state: 'ready', availableVersion: '1.1.0' });
  });

  it('does not start a second installer while one may still be running', async () => {
    publish('1.1.0');
    await make().checkNow();
    expect(make().applyOnQuit()).toBe(true);
    // Relaunched seconds later, while the installer is still replacing files.
    clock += 5_000;
    expect(make().applyPendingAtStartup()).toBe(false);
    expect(make().applyOnQuit()).toBe(false);
    expect(launches).toHaveLength(1);
  });

  it('reports an installer that cannot be started and leaves the app running', async () => {
    publish('1.1.0');
    const updater = make({
      launchInstaller: () => {
        throw new Error('spawn EACCES');
      },
    });
    await updater.checkNow();
    expect(updater.applyOnQuit()).toBe(false);
    expect(updater.getStatus()).toMatchObject({ state: 'error', error: expect.stringMatching(/EACCES/) });
  });

  it('never touches the network or the installer outside the direct build', async () => {
    publish('1.1.0');
    for (const channel of ['store', 'none'] as const) {
      const updater = make({ channel });
      updater.start();
      expect(await updater.checkNow({ force: true })).toEqual({ channel, state: 'idle' });
      expect(updater.applyPendingAtStartup()).toBe(false);
      expect(updater.applyOnQuit()).toBe(false);
      expect(updater.requestInstallNow()).toBe(false);
      updater.stop();
    }
    expect(requests).toEqual([]);
    expect(launches).toEqual([]);
  });

  it('keeps the update that is waiting when a newer download fails', async () => {
    const first = publish('1.1.0');
    const updater = make();
    await updater.checkNow();
    const second = publish('1.2.0', Buffer.from('second installer'));
    delete feed[second];

    const status = await updater.checkNow();
    expect(status).toMatchObject({ state: 'ready', availableVersion: '1.1.0', error: expect.stringMatching(/404/) });
    expect(staged()).toEqual([first, 'pending.json']);
    expect(updater.applyOnQuit()).toBe(true);
    expect(launches[0].file).toBe(path.join(dir, 'updates', first));
  });

  it('drops a waiting update that the feed has withdrawn', async () => {
    publish('1.2.0');
    const updater = make();
    await updater.checkNow();

    // Stepped back to a lower release that is still newer than this copy: that one replaces it.
    const lower = publish('1.1.0', Buffer.from('the safer release'));
    expect(await updater.checkNow()).toMatchObject({ state: 'ready', availableVersion: '1.1.0' });
    expect(staged()).toEqual([lower, 'pending.json']);

    // Stepped back to what this copy already runs: nothing is left to install.
    publish('1.0.0');
    expect((await updater.checkNow()).state).toBe('idle');
    expect(staged()).toEqual([]);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
  });

  it('with automatic updates off, still cleans up after a manual update and still offers a waiting one', async () => {
    publish('1.1.0');
    await make().checkNow();
    enabled = false;

    const sameVersion = make();
    sameVersion.start();
    sameVersion.stop();
    expect(sameVersion.getStatus()).toMatchObject({ state: 'ready', availableVersion: '1.1.0' });

    const updated = make({ currentVersion: '1.1.0' });
    updated.start();
    updated.stop();
    expect(staged()).toEqual([]);
    expect(updated.getStatus().state).toBe('idle');
  });

  it('refuses "restart and update" when the install cannot go ahead, instead of closing the app for nothing', async () => {
    publish('1.1.0');
    await make().checkNow();

    // An installer started moments ago may still be running.
    expect(make().applyOnQuit()).toBe(true);
    clock += 5_000;
    const tooSoon = make();
    expect(tooSoon.requestInstallNow()).toBe(false);
    expect(tooSoon.restartRequested()).toBe(false);
    expect(tooSoon.getStatus()).toMatchObject({ state: 'ready', error: expect.stringMatching(/already being installed/) });

    // After the version has failed for good, there is nothing to restart into.
    for (let i = 0; i < 2; i++) {
      clock += 10 * 60_000;
      expect(make().applyOnQuit()).toBe(true);
    }
    clock += 10 * 60_000;
    const gaveUp = make();
    expect(gaveUp.requestInstallNow()).toBe(false);
    expect(gaveUp.getStatus()).toMatchObject({ state: 'error', error: expect.stringMatching(/could not be installed/) });
    expect(launches).toHaveLength(3);
  });

  it('asks to be reopened when a requested restart cannot start the installer', async () => {
    publish('1.1.0');
    const updater = make({
      launchInstaller: () => {
        throw new Error('spawn EACCES');
      },
    });
    await updater.checkNow();
    expect(updater.requestInstallNow()).toBe(true);
    expect(updater.applyOnQuit()).toBe(false);
    expect(updater.restartRequested()).toBe(true);
    // The failed start doesn't count as an install in progress, so the next try isn't held back.
    clock += 1_000;
    expect(make().applyOnQuit()).toBe(true);
  });

  it('opens the app normally when the staging folder cannot be written', async () => {
    publish('1.1.0');
    await make().checkNow();
    const updates = path.join(dir, 'updates');
    const record = JSON.parse(fs.readFileSync(path.join(updates, 'pending.json'), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(path.join(updates, 'pending.json'), JSON.stringify({ ...record, attempts: 3 }));
    // Giving up writes state.json; a folder in its place makes that write fail.
    fs.mkdirSync(path.join(updates, 'state.json'));

    const updater = make();
    expect(updater.applyPendingAtStartup()).toBe(false);
    expect(updater.requestInstallNow()).toBe(false);
    expect(updater.applyOnQuit()).toBe(false);
    expect(launches).toEqual([]);
    expect(updater.getStatus().state).toBe('error');
  });

  it('shares one check between callers that ask at the same time', async () => {
    publish('1.1.0');
    const updater = make();
    const [a, b] = await Promise.all([updater.checkNow(), updater.checkNow()]);
    expect(a).toEqual(b);
    expect(requests.filter((r) => r === 'update.json')).toHaveLength(1);
  });
});

describe('launching the installer', () => {
  it('throws straight away when the program cannot be started', () => {
    expect(() => launchDetached(path.join(os.tmpdir(), 'orb-no-such-installer.exe'), ['/S'])).toThrow();
  });

  it('starts a real program without waiting for it', () => {
    expect(() => launchDetached(process.execPath, ['-e', ''])).not.toThrow();
  });
});

describe('asking Windows', () => {
  // What "reg export HKCU\\...\\Uninstall" writes: backslashes and quotes inside values are escaped.
  const reg = [
    'Windows Registry Editor Version 5.00',
    '',
    '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\9a1c-guid]',
    '"DisplayName"="Orb 0.1.0"',
    '"UninstallString"="\\"C:\\\\Users\\\\José\\\\AppData\\\\Local\\\\Programs\\\\Orb\\\\Uninstall Orb.exe\\" /currentuser"',
    '"QuietUninstallString"="\\"C:\\\\Users\\\\José\\\\AppData\\\\Local\\\\Programs\\\\Orb\\\\Uninstall Orb.exe\\" /currentuser /S"',
    '"DisplayIcon"="C:\\\\Program Files\\\\Other\\\\Other.exe,0"',
    '',
  ].join('\r\n');

  it('recognises a per-user install by its uninstall entry, whatever the letter case or trailing slash', () => {
    expect(uninstallEntriesMention(reg, 'C:\\Users\\José\\AppData\\Local\\Programs\\Orb')).toBe(true);
    expect(uninstallEntriesMention(reg, 'c:\\users\\josé\\appdata\\local\\programs\\orb\\')).toBe(true);
  });

  it('does not mistake another folder for it', () => {
    expect(uninstallEntriesMention(reg, 'C:\\Program Files\\Orb')).toBe(false);
    // Only uninstallers count, not any value that happens to mention a folder.
    expect(uninstallEntriesMention(reg, 'C:\\Program Files\\Other')).toBe(false);
    // A folder whose name merely starts the same is a different install.
    expect(uninstallEntriesMention(reg, 'C:\\Users\\José\\AppData\\Local\\Programs\\Or')).toBe(false);
    expect(uninstallEntriesMention('', 'C:\\Anything')).toBe(false);
  });

  it('reads tasklist output for a running installer', () => {
    const running = '"Orb-Setup-1.1.0.exe","4242","Console","1","52,100 K"\r\n';
    expect(tasklistShows(running, 'Orb-Setup-1.1.0.exe')).toBe(true);
    expect(tasklistShows(running, 'orb-setup-1.1.0.EXE')).toBe(true);
    expect(tasklistShows(running, 'Orb-Setup-1.1.exe')).toBe(false);
    expect(tasklistShows('INFO: No tasks are running which match the specified criteria.\r\n', 'Orb-Setup-1.1.0.exe')).toBe(false);
  });
});

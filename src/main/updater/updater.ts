/**
 * Silent updates for the direct-download (NSIS installer) build.
 *
 * In the background: fetch the signed manifest, download a newer installer into the user's data folder and
 * check it against the manifest. Nothing is shown. The installer then runs silently at a moment that
 * interrupts nobody: after the app has closed, or right at the next launch if that didn't happen.
 *
 * A Microsoft Store install never gets here: Windows updates it. Everything that touches the outside
 * world (network, clock, launching the installer) is injected so the whole flow runs in tests.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateChannel, UpdateStatus } from '../../shared/types';
import { MANIFEST_NAME, MAX_MANIFEST_BYTES, isNewerVersion, isValidPublicKey, verifySignedManifest, type UpdateManifest } from './manifest';

export interface UpdateConfig {
  /** Folder URL that holds update.json and the installer. */
  feedUrl: string;
  /** Base64 SPKI DER Ed25519 key that manifests must be signed with. */
  publicKey: string;
}

const FIRST_CHECK_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 4 * 3600_000;
const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
/** Launches of the installer for one version before giving up on it. */
const MAX_INSTALL_ATTEMPTS = 3;
/**
 * Installing at launch closes the app the user just opened, so it gets one try per version. If that
 * didn't take, later launches open normally and the update is retried when the app closes.
 */
const MAX_STARTUP_ATTEMPTS = 1;
/** How long a version that would not install is left alone before trying again. */
const FAILED_VERSION_BACKOFF_MS = 3 * 24 * 3600_000;
/**
 * An installer started this recently is taken to be still running, without asking Windows. After that it
 * only counts as running if its process is actually there (it may be sitting at a prompt).
 */
const INSTALL_IN_PROGRESS_MS = 5 * 60_000;

/** Ask for the live file, not a cached copy of an earlier release. */
const NO_CACHE = { 'cache-control': 'no-cache', pragma: 'no-cache' };

const PENDING_FILE = 'pending.json';
const STATE_FILE = 'state.json';

/** Reads the `updates` block the release build writes into package.json. Null when absent or unusable. */
export function parseUpdateConfig(raw: unknown): UpdateConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const { feedUrl, publicKey } = raw as Record<string, unknown>;
  if (typeof feedUrl !== 'string' || !isValidPublicKey(publicKey)) return null;
  let url: URL;
  try {
    url = new URL(feedUrl);
  } catch {
    return null;
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  // Plain http is only for a feed on this machine (the end-to-end test); real feeds must be https.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return { feedUrl: url.href, publicKey };
}

export interface ChannelProbe {
  platform: string;
  isPackaged: boolean;
  /** `process.windowsStore`: true inside an MSIX / Microsoft Store package. */
  windowsStore: boolean;
  config: UpdateConfig | null;
  /** Folder that holds the running executable. */
  installDir: string;
  listDir?: (dir: string) => string[];
}

/**
 * Decides who updates this copy. Only a copy that the NSIS installer put there (it leaves an uninstaller
 * beside the executable) may update itself; running the installer from an unpacked or portable copy would
 * install a second Orb somewhere else.
 */
export function resolveUpdateChannel(probe: ChannelProbe): UpdateChannel {
  if (probe.windowsStore) return 'store';
  if (probe.platform !== 'win32' || !probe.isPackaged || !probe.config) return 'none';
  let names: string[];
  try {
    names = (probe.listDir ?? fs.readdirSync)(probe.installDir);
  } catch {
    return 'none';
  }
  return names.some((n) => /^Uninstall .+\.exe$/i.test(n)) ? 'direct' : 'none';
}

export interface UpdaterDeps {
  channel: UpdateChannel;
  config: UpdateConfig | null;
  currentVersion: string;
  /** Where installers are staged; created on demand. */
  dir: string;
  installDir: string;
  fetch: typeof fetch;
  /** Starts the installer detached from the app. Throws if it can't be started. */
  launchInstaller: (file: string, args: string[]) => void;
  /** The user's "install updates automatically" setting. */
  isEnabled: () => boolean;
  onStatus?: (status: UpdateStatus) => void;
  now?: () => number;
  /** Overridable for tests: can the install folder be written by this process? */
  canWriteInstallDir?: (dir: string) => boolean;
  /** Was this copy installed for the current user only, according to Windows' own records? */
  isPerUserInstall: (dir: string) => boolean;
  /** Is a program with this file name running right now? */
  isProcessRunning: (imageName: string) => boolean;
}

interface PendingRecord {
  /** The signed manifest exactly as downloaded, so it can be verified again before the installer runs. */
  manifest: string;
  attempts: number;
  startupAttempts: number;
  installStartedAt?: number;
}

interface Staged {
  record: PendingRecord;
  manifest: UpdateManifest;
  installer: string;
}

interface FailedRecord {
  failedVersion?: string;
  failedAt?: number;
}

function defaultCanWrite(dir: string): boolean {
  const probe = path.join(dir, `.update-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

function sha512File(file: string): string {
  const hash = crypto.createHash('sha512');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('base64');
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class Updater {
  private status: UpdateStatus;
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<UpdateStatus> | null = null;
  private installerLaunched = false;
  private relaunchRequested = false;
  private readonly now: () => number;

  constructor(private readonly deps: UpdaterDeps) {
    this.now = deps.now ?? Date.now;
    this.status = { channel: deps.channel, state: 'idle' };
  }

  public getStatus(): UpdateStatus {
    return { ...this.status };
  }

  /** True when this copy updates itself and the user hasn't turned that off. */
  private active(): boolean {
    return this.deps.channel === 'direct' && this.deps.config !== null && this.deps.isEnabled();
  }

  private setStatus(next: Omit<UpdateStatus, 'channel'>): void {
    this.status = { channel: this.deps.channel, lastCheckedAt: this.status.lastCheckedAt, ...next };
    this.deps.onStatus?.(this.getStatus());
  }

  // ---- staging folder -------------------------------------------------------------------------

  private file(name: string): string {
    return path.join(this.deps.dir, name);
  }

  private readJson<T>(name: string): T | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(name), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private writeJson(name: string, value: unknown): void {
    fs.mkdirSync(this.deps.dir, { recursive: true });
    fs.writeFileSync(this.file(name), JSON.stringify(value));
  }

  /** Removes staged installers and the pending record; keeps the note about a version that failed. */
  private clearStaged(keep?: string): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.deps.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === STATE_FILE || name === keep) continue;
      try {
        fs.rmSync(this.file(name), { force: true, recursive: true });
      } catch {
        // A locked file is retried on the next clean-up.
      }
    }
  }

  /**
   * The staged update, if there is one that is still worth installing: its manifest is signed by our key,
   * it is newer than this copy, and the installer on disk still has the signed hash.
   */
  private loadPending(): Staged | null {
    const config = this.deps.config;
    if (!config) return null;
    const record = this.readJson<PendingRecord>(PENDING_FILE);
    if (!record) return null;
    try {
      if (typeof record.manifest !== 'string') throw new Error('no manifest');
      const manifest = verifySignedManifest(record.manifest, config.publicKey);
      if (!isNewerVersion(manifest.version, this.deps.currentVersion)) throw new Error('already installed');
      const installer = this.file(manifest.file);
      if (fs.statSync(installer).size !== manifest.size || sha512File(installer) !== manifest.sha512) {
        throw new Error('installer changed on disk');
      }
      const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0);
      const installStartedAt = typeof record.installStartedAt === 'number' ? record.installStartedAt : undefined;
      return {
        record: {
          manifest: record.manifest,
          attempts: count(record.attempts),
          startupAttempts: count(record.startupAttempts),
          installStartedAt,
        },
        manifest,
        installer,
      };
    } catch {
      this.clearStaged();
      return null;
    }
  }

  private recentlyFailed(version: string): boolean {
    const state = this.readJson<FailedRecord>(STATE_FILE);
    if (!state || state.failedVersion !== version || typeof state.failedAt !== 'number') return false;
    const age = this.now() - state.failedAt;
    return age >= 0 && age < FAILED_VERSION_BACKOFF_MS;
  }

  private silentInstallAllowed: boolean | undefined;

  /**
   * True unless this is a per-user install in a folder this process can write. Being able to write is not
   * enough: an all-users copy run as administrator can write its folder too, and must still not be replaced by
   * a silent per-user install. Asked once per run, since neither answer changes while the app is open.
   */
  private needsAdmin(): boolean {
    if (this.silentInstallAllowed === undefined) {
      const dir = this.deps.installDir;
      this.silentInstallAllowed = this.deps.isPerUserInstall(dir) && (this.deps.canWriteInstallDir ?? defaultCanWrite)(dir);
    }
    return !this.silentInstallAllowed;
  }

  // ---- installing -----------------------------------------------------------------------------

  /** True while the installer for the staged update has been started and may still be running. */
  private installUnderWay(pending: Staged): boolean {
    const { record, manifest } = pending;
    if (record.installStartedAt === undefined) return false;
    const sinceStart = this.now() - record.installStartedAt;
    if (sinceStart >= 0 && sinceStart < INSTALL_IN_PROGRESS_MS) return true;
    // Past that window, an installer that is still open (waiting at a prompt, say) still counts.
    return this.deps.isProcessRunning(manifest.file);
  }

  /**
   * Why the staged update can't be installed right now, or null when it can. Giving up on a version that
   * keeps failing is recorded here, so it happens once whoever asks.
   */
  private installBlocker(pending: Staged, atStartup: boolean): 'in-progress' | 'startup-tried' | 'gave-up' | null {
    const { record, manifest } = pending;
    if (this.installUnderWay(pending)) return 'in-progress';
    if (atStartup && record.startupAttempts >= MAX_STARTUP_ATTEMPTS) return 'startup-tried';
    if (record.attempts >= MAX_INSTALL_ATTEMPTS) {
      // It was run and this is still the old version: stop retrying on every launch.
      this.writeJson(STATE_FILE, { failedVersion: manifest.version, failedAt: this.now() } satisfies FailedRecord);
      this.clearStaged();
      this.setStatus({ state: 'error', error: `Version ${manifest.version} could not be installed automatically.` });
      return 'gave-up';
    }
    return null;
  }

  /**
   * Runs the staged installer. `relaunch` reopens the app afterwards; `silent` hides the installer's
   * windows. Returns true when the installer was started, after which the app must get out of its way.
   * Never throws: a failed update must not stop the app from starting or closing.
   */
  private install(options: { relaunch: boolean; silent: boolean; atStartup?: boolean }): boolean {
    if (this.installerLaunched) return false;
    let version: string | undefined;
    try {
      const pending = this.loadPending();
      if (!pending) return false;
      const { record, manifest, installer } = pending;
      version = manifest.version;
      if (this.installBlocker(pending, options.atStartup ?? false)) return false;

      // --updated tells the installer this is an update, so it keeps shortcuts and the install folder.
      const args = ['--updated'];
      // Silent installs only happen for a copy in the user's own folder. Saying so stops the installer from
      // asking for elevation when an all-users copy is also registered on this PC.
      if (options.silent) args.push('/S', '/currentuser');
      if (options.relaunch) args.push('--force-run');
      this.writeJson(PENDING_FILE, {
        ...record,
        attempts: record.attempts + 1,
        startupAttempts: record.startupAttempts + (options.atStartup ? 1 : 0),
        installStartedAt: this.now(),
      } satisfies PendingRecord);
      try {
        this.deps.launchInstaller(installer, args);
      } catch (err) {
        // Nothing is running, so the "may still be installing" window doesn't apply to this attempt.
        this.writeJson(PENDING_FILE, {
          ...record,
          attempts: record.attempts + 1,
          startupAttempts: record.startupAttempts + (options.atStartup ? 1 : 0),
        } satisfies PendingRecord);
        throw err;
      }
    } catch (err) {
      this.setStatus({ state: 'error', availableVersion: version, error: `The update could not be started: ${describe(err)}` });
      return false;
    }
    this.installerLaunched = true;
    return true;
  }

  /**
   * Call first thing at startup, before anything holds files in the install folder open. If an update was
   * staged earlier and has not been installed (the PC shut down, or the app was killed), it installs now and
   * the app reopens on the new version. Returns true when the caller must quit immediately.
   */
  public applyPendingAtStartup(): boolean {
    try {
      // Checked in this order so a launch with nothing waiting asks Windows nothing.
      if (!this.active() || !fs.existsSync(this.file(PENDING_FILE)) || this.needsAdmin()) return false;
    } catch {
      return false;
    }
    return this.install({ relaunch: true, silent: true, atStartup: true });
  }

  /**
   * Call once the app has shut everything down on its way out. Installs a staged update silently, and only
   * reopens the app if the user asked to restart into the update.
   */
  public applyOnQuit(): boolean {
    if (this.deps.channel !== 'direct' || !this.deps.config) return false;
    if (this.relaunchRequested) {
      const elevated = this.needsAdmin();
      // An all-users install needs elevation, so let the installer show itself and ask for it.
      return this.install({ relaunch: true, silent: !elevated });
    }
    if (!this.deps.isEnabled() || this.needsAdmin()) return false;
    return this.install({ relaunch: false, silent: true });
  }

  /** True once the user asked to restart into the update; if the install then can't start, the app should reopen itself. */
  public restartRequested(): boolean {
    return this.relaunchRequested;
  }

  /**
   * The user asked to update now. Returns true when an update is staged and can be installed; the caller then
   * quits the app and applyOnQuit() installs it and reopens Orb. False leaves the app running.
   */
  public requestInstallNow(): boolean {
    if (this.deps.channel !== 'direct' || this.installerLaunched) return false;
    let pending: Staged | null;
    let blocker: ReturnType<Updater['installBlocker']>;
    try {
      pending = this.loadPending();
      blocker = pending ? this.installBlocker(pending, false) : null;
    } catch (err) {
      this.setStatus({ state: 'error', error: `The update could not be started: ${describe(err)}` });
      return false;
    }
    if (!pending) {
      this.setStatus({ state: 'idle' });
      return false;
    }
    if (blocker === 'in-progress') {
      this.setStatus({
        state: 'ready',
        availableVersion: pending.manifest.version,
        needsAdmin: this.needsAdmin() || undefined,
        error: 'An update is already being installed. Try again in a few minutes.',
      });
      return false;
    }
    if (blocker) return false;
    this.relaunchRequested = true;
    return true;
  }

  // ---- checking and downloading ---------------------------------------------------------------

  /** Starts the background schedule. Safe to call for any channel; it only does work for `direct`. */
  public start(): void {
    if (this.deps.channel !== 'direct' || this.timer) return;
    // Also when automatic updates are off: this clears out an installer that has done its job, and lets the
    // user install by hand one that was downloaded before they switched updates off.
    const pending = this.deps.config ? this.loadPending() : null;
    if (pending) this.setStatus({ state: 'ready', availableVersion: pending.manifest.version, needsAdmin: this.needsAdmin() || undefined });
    const run = () => void this.checkNow();
    this.timer = setTimeout(() => {
      run();
      this.timer = setInterval(run, CHECK_INTERVAL_MS);
      this.timer.unref();
    }, FIRST_CHECK_DELAY_MS);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Looks for a newer version and stages it. Never throws; the outcome is in the returned status. */
  public checkNow(options: { force?: boolean } = {}): Promise<UpdateStatus> {
    if (this.deps.channel !== 'direct' || !this.deps.config) return Promise.resolve(this.getStatus());
    if (!options.force && !this.deps.isEnabled()) return Promise.resolve(this.getStatus());
    if (this.installerLaunched) return Promise.resolve(this.getStatus());
    if (!this.checking) {
      this.checking = this.check(this.deps.config)
        .catch((err) => {
          const error = `Couldn't check for updates: ${describe(err)}`;
          // A failed check doesn't take away an update that is already downloaded.
          const staged = this.loadPending();
          if (staged) {
            this.setStatus({
              state: 'ready',
              availableVersion: staged.manifest.version,
              needsAdmin: this.needsAdmin() || undefined,
              error,
            });
          } else {
            this.setStatus({ state: 'error', error });
          }
        })
        .then(() => {
          this.checking = null;
          return this.getStatus();
        });
    }
    return this.checking;
  }

  private async check(config: UpdateConfig): Promise<void> {
    const staged = this.loadPending();
    if (staged && this.installUnderWay(staged)) {
      // Its record is the only thing that stops a second installer, so nothing may replace or remove it until
      // that installer has finished. Whatever the feed offers now is picked up at the next check.
      this.setStatus({ state: 'ready', availableVersion: staged.manifest.version, needsAdmin: this.needsAdmin() || undefined });
      return;
    }
    this.setStatus({ state: 'checking', availableVersion: staged?.manifest.version });

    const manifestText = await this.fetchManifest(config);
    const manifest = verifySignedManifest(manifestText, config.publicKey);
    this.status.lastCheckedAt = this.now();

    if (!isNewerVersion(manifest.version, this.deps.currentVersion)) {
      // Up to date, or the release that was waiting has been withdrawn.
      this.clearStaged();
      this.setStatus({ state: 'idle' });
      return;
    }
    if (this.recentlyFailed(manifest.version)) {
      this.setStatus({ state: 'error', error: `Version ${manifest.version} could not be installed automatically.` });
      return;
    }
    // The feed decides: whatever it offers now replaces anything else that was waiting, so a release that was
    // withdrawn in favour of a lower (but still newer than this copy) version is not installed.
    if (staged && staged.manifest.version === manifest.version && staged.manifest.sha512 === manifest.sha512) {
      this.setStatus({ state: 'ready', availableVersion: manifest.version, needsAdmin: this.needsAdmin() || undefined });
      return;
    }
    this.setStatus({ state: 'downloading', availableVersion: manifest.version });
    await this.download(config, manifest);
    this.writeJson(PENDING_FILE, { manifest: manifestText, attempts: 0, startupAttempts: 0 } satisfies PendingRecord);
    this.setStatus({ state: 'ready', availableVersion: manifest.version, needsAdmin: this.needsAdmin() || undefined });
  }

  private async fetchManifest(config: UpdateConfig): Promise<string> {
    const res = await this.deps.fetch(new URL(MANIFEST_NAME, config.feedUrl), {
      headers: NO_CACHE,
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`the update server answered ${res.status}`);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of bodyChunks(res)) {
      total += chunk.length;
      if (total > MAX_MANIFEST_BYTES) throw new Error('Update manifest is too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** Streams the installer to a .part file, refusing anything that isn't exactly the signed size and hash. */
  private async download(config: UpdateConfig, manifest: UpdateManifest): Promise<void> {
    fs.mkdirSync(this.deps.dir, { recursive: true });
    const finalPath = this.file(manifest.file);
    const partName = `${manifest.file}.part`;
    const partPath = this.file(partName);
    const res = await this.deps.fetch(new URL(encodeURIComponent(manifest.file), config.feedUrl), {
      headers: NO_CACHE,
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`the update download answered ${res.status}`);

    const hash = crypto.createHash('sha512');
    const fd = fs.openSync(partPath, 'w');
    let total = 0;
    try {
      for await (const chunk of bodyChunks(res)) {
        total += chunk.length;
        if (total > manifest.size) throw new Error('the update download is larger than its signed size');
        hash.update(chunk);
        fs.writeSync(fd, chunk);
      }
    } catch (err) {
      fs.closeSync(fd);
      fs.rmSync(partPath, { force: true });
      throw err;
    }
    fs.closeSync(fd);
    if (total !== manifest.size || hash.digest('base64') !== manifest.sha512) {
      fs.rmSync(partPath, { force: true });
      throw new Error('the update download does not match its signed hash');
    }
    // Only now does the previous staged update (if any) make way, so a failed download costs nothing.
    this.clearStaged(partName);
    fs.renameSync(partPath, finalPath);
  }
}

async function* bodyChunks(res: Response): AsyncGenerator<Buffer> {
  if (!res.body) return;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield Buffer.from(value);
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

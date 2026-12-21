import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import type { NativeArpEntry, NativeNeighborEntry, NativePingResult, NetworkAdapterInfo, PathMtuResult } from '../shared/types';

interface PendingCall {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface TraceStepRaw {
  target: string;
  resolvedIp: string | null;
  reached: boolean;
  timestamp: number;
  hops: Array<{
    hop: number;
    ip: string | null;
    rttMs: number | null;
    status: string;
    responderTtl: number | null;
    reached: boolean;
  }>;
}

const RESPAWN_MIN_INTERVAL_MS = 2000;

/**
 * Names the Windows exit codes that mean the PC ran out of memory under the engine, so the status line says
 * what to look at instead of a ten-digit number.
 */
export function describeExitCode(code: number | null): string {
  // Node reports NTSTATUS exit codes as unsigned 32-bit numbers.
  const status = code === null ? null : code >>> 0;
  // STATUS_STACK_OVERFLOW, and the same thing as .NET reports it: with no runaway recursion in the engine, a
  // thread could not get the next page of its stack.
  if (status === 0xc00000fd || status === 0x800703e9) return `code ${code}, stack overflow: Windows was most likely out of memory`;
  if (status === 0xc0000017) return `code ${code}, out of memory`;
  return `code ${code}`;
}

export interface NativeEngineStatus {
  ok: boolean;
  error?: string;
}

export class NativeBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<string, PendingCall>();
  private seq = 0;
  private exePath: string;
  private exeArgs: string[];
  private shuttingDown = false;
  private lastSpawnAt = 0;
  private stderrTail = '';
  private status: NativeEngineStatus = { ok: false, error: 'Native engine has not started yet' };
  private statusListener: ((status: NativeEngineStatus) => void) | null = null;

  private respawnMinIntervalMs: number;

  constructor(customExePath?: string, args: string[] = [], options: { respawnMinIntervalMs?: number } = {}) {
    this.exePath = customExePath || this.resolveExePath();
    this.exeArgs = args;
    this.respawnMinIntervalMs = options.respawnMinIntervalMs ?? RESPAWN_MIN_INTERVAL_MS;
  }

  private resolveExePath(): string {
    const candidates = [
      // Packaged electron-builder extraResources
      process.resourcesPath ? path.join(process.resourcesPath, 'native', 'OrbEngine.exe') : '',
      // Dev / compiled dist
      path.resolve(__dirname, '../../dist/native/OrbEngine.exe'),
      path.resolve(__dirname, '../native/OrbEngine.exe'),
      path.resolve(process.cwd(), 'dist/native/OrbEngine.exe'),
    ].filter(Boolean);

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[candidates.length - 1];
  }

  /** Called whenever the engine goes from working to failed or back. */
  public onStatusChange(listener: (status: NativeEngineStatus) => void): void {
    this.statusListener = listener;
  }

  public getStatus(): NativeEngineStatus {
    return { ...this.status };
  }

  private setStatus(next: NativeEngineStatus): void {
    if (next.ok === this.status.ok && next.error === this.status.error) return;
    this.status = next;
    try {
      this.statusListener?.({ ...next });
    } catch {
      // a listener failure must never take the bridge down
    }
  }

  private rejectAll(reason: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private teardown(proc: ChildProcessWithoutNullStreams): void {
    if (this.proc !== proc) return;
    this.proc = null;
    this.rl?.close();
    this.rl = null;
  }

  /**
   * Start the engine process. Never throws: if the engine is missing or cannot be spawned,
   * the reason is recorded in getStatus() and every call() rejects with it.
   */
  public start(): boolean {
    if (this.proc && !this.proc.killed) return true;
    this.shuttingDown = false;

    if (!fs.existsSync(this.exePath)) {
      this.setStatus({
        ok: false,
        error: `Native engine not found at ${this.exePath}. Reinstall Orb, or run "pnpm run build:native" in a dev checkout. Antivirus may also have quarantined it.`,
      });
      return false;
    }

    this.lastSpawnAt = Date.now();
    this.stderrTail = '';
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(this.exePath, this.exeArgs, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.setStatus({ ok: false, error: `Native engine could not start: ${err instanceof Error ? err.message : String(err)}` });
      return false;
    }
    this.proc = proc;

    // Spawn failures (ENOENT, EACCES, blocked by policy) arrive as 'error' events. Without a
    // listener Node treats them as uncaught exceptions and the whole app dies.
    proc.on('error', (err) => {
      this.teardown(proc);
      this.rejectAll(`Native engine failed: ${err.message}`);
      this.setStatus({ ok: false, error: `Native engine could not start: ${err.message}` });
    });
    // Writing to a pipe whose reader has died raises EPIPE asynchronously on stdin.
    proc.stdin.on('error', () => {
      // the 'exit' handler reports the failure and rejects pending calls
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2000);
    });

    const rl = readline.createInterface({ input: proc.stdout });
    this.rl = rl;
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as { id: string; ok: boolean; result?: unknown; error?: string };
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        this.setStatus({ ok: true });
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error || 'Native engine error'));
        }
      } catch {
        // Ignore malformed noise
      }
    });

    proc.on('exit', (code, signal) => {
      this.teardown(proc);
      if (this.shuttingDown) return;
      const detail = this.stderrTail.trim().split(/\r?\n/).slice(-1)[0];
      const reason = `Native engine exited unexpectedly (${signal || describeExitCode(code)})${detail ? `: ${detail.slice(0, 200)}` : ''}`;
      this.rejectAll(reason);
      this.setStatus({ ok: false, error: `${reason}. Orb will restart it automatically.` });
    });

    this.setStatus({ ok: true });
    return true;
  }

  public stop(): void {
    this.shuttingDown = true;
    this.rejectAll('Native engine stopped');
    const proc = this.proc;
    if (proc) {
      try {
        proc.stdin.end();
        proc.kill();
      } catch {
        // ignore
      }
      this.teardown(proc);
    }
  }

  public async call<T>(cmd: string, params: Record<string, unknown> = {}, timeoutMs = 25000): Promise<T> {
    if (this.shuttingDown) throw new Error('NativeBridge is shutting down');
    if (!this.proc || this.proc.killed) {
      // Restart after a crash, but never faster than every couple of seconds so a broken
      // engine cannot turn into a respawn loop.
      if (Date.now() - this.lastSpawnAt < this.respawnMinIntervalMs || !this.start()) {
        throw new Error(this.status.error || 'Native engine is not running');
      }
    }
    const proc = this.proc!;

    const id = String(++this.seq);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Native engine call "${cmd}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });

      const payload = JSON.stringify({ id, cmd, params }) + '\n';
      try {
        proc.stdin.write(payload);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public health(): Promise<{
    version: string;
    pid: number;
    hostname: string;
    os: string;
    is64Bit: boolean;
    uptimeMs: number;
    /** Memory the engine has asked Windows to back, thread stacks included. */
    committedBytes: number;
    threads: number;
    /** Windows error-mode flags of the engine process (SEM_*). */
    errorMode: number;
    /** The flags it was started with, inherited from the process that started it. */
    startErrorMode: number;
  }> {
    return this.call('health', {}, 5000);
  }

  public getInterfaces(): Promise<NetworkAdapterInfo[]> {
    return this.call('interfaces', {}, 8000);
  }

  public getArpTable(): Promise<NativeArpEntry[]> {
    return this.call('arpTable', {}, 8000);
  }

  /** Windows neighbour cache (GetIpNetTable2). family 6 by default; 4, or 0 for both. */
  public neighbors(params: { family?: 0 | 4 | 6 } = {}): Promise<NativeNeighborEntry[]> {
    return this.call('neighbors', params, 8000);
  }

  public ping(params: {
    target: string;
    sourceIp?: string;
    timeoutMs?: number;
    payloadSize?: number;
    ttl?: number;
    dontFragment?: boolean;
    tos?: number;
  }): Promise<NativePingResult> {
    return this.call('ping', params, Math.max(5000, (params.timeoutMs || 1000) + 4000));
  }

  public pingBatch(params: {
    targets: Array<
      | string
      | {
          id?: string;
          target: string;
          sourceIp?: string;
          timeoutMs?: number;
          payloadSize?: number;
          ttl?: number;
          dontFragment?: boolean;
        }
    >;
    sourceIp?: string;
    timeoutMs?: number;
    payloadSize?: number;
    ttl?: number;
    dontFragment?: boolean;
    concurrency?: number;
  }): Promise<NativePingResult[]> {
    return this.call('pingBatch', params, 45000);
  }

  public arpSweep(params: { ips: string[]; sourceIp?: string; concurrency?: number }): Promise<NativeArpEntry[]> {
    return this.call('arpSweep', params, 45000);
  }

  public traceStep(params: {
    target: string;
    sourceIp?: string;
    maxHops?: number;
    timeoutMs?: number;
    payloadSize?: number;
  }): Promise<TraceStepRaw> {
    return this.call('traceStep', params, 15000);
  }

  public pathMtu(params: {
    target: string;
    sourceIp?: string;
    maxMtu?: number;
    minMtu?: number;
    timeoutMs?: number;
  }): Promise<PathMtuResult> {
    return this.call('pathMtu', params, 30000);
  }
}

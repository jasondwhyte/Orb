import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import type {
  NativeArpEntry,
  NativePingResult,
  NetworkAdapterInfo,
  PathMtuResult,
} from '../shared/types';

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

export class NativeBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<string, PendingCall>();
  private seq = 0;
  private exePath: string;
  private shuttingDown = false;

  constructor(customExePath?: string) {
    this.exePath = customExePath || this.resolveExePath();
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

  public start(): void {
    if (this.proc && !this.proc.killed) return;
    if (!fs.existsSync(this.exePath)) {
      throw new Error(`Native Win32 engine not found at ${this.exePath}. Run pnpm run build:native.`);
    }

    this.shuttingDown = false;
    const proc = spawn(this.exePath, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    this.rl = readline.createInterface({ input: proc.stdout });
    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as { id: string; ok: boolean; result?: unknown; error?: string };
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error || 'Native engine error'));
        }
      } catch {
        // Ignore malformed noise
      }
    });

    proc.on('exit', () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('Native engine exited unexpectedly'));
      }
      this.pending.clear();
      this.proc = null;
      this.rl?.close();
      this.rl = null;
    });
  }

  public stop(): void {
    this.shuttingDown = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Native engine stopped'));
    }
    this.pending.clear();
    if (this.proc) {
      try {
        this.proc.stdin.end();
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.rl?.close();
    this.rl = null;
  }

  public async call<T>(cmd: string, params: Record<string, unknown> = {}, timeoutMs = 25000): Promise<T> {
    if (this.shuttingDown) throw new Error('NativeBridge is shutting down');
    if (!this.proc || this.proc.killed) {
      this.start();
    }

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
        this.proc!.stdin.write(payload);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public health(): Promise<{ version: string; pid: number; hostname: string; os: string; is64Bit: boolean; uptimeMs: number }> {
    return this.call('health', {}, 5000);
  }

  public getInterfaces(): Promise<NetworkAdapterInfo[]> {
    return this.call('interfaces', {}, 8000);
  }

  public getArpTable(): Promise<NativeArpEntry[]> {
    return this.call('arpTable', {}, 8000);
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

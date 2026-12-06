import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface TailscalePeer {
  id: string;
  hostname: string;
  dnsName: string;
  os: string;
  ipv4: string;
  tailscaleIps: string[];
  online: boolean;
  relay?: string;
  direct: boolean;
  exitNode: boolean;
  isSelf: boolean;
}

export interface TailscaleStatusSnapshot {
  available: boolean;
  running: boolean;
  selfIp?: string;
  tailnetName?: string;
  peers: TailscalePeer[];
  binaryPath?: string;
  error?: string;
}

export interface TailscaleExecDeps {
  exec?: (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  exists?: (filePath: string) => boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  queryServiceBinDir?: () => Promise<string | null>;
}

/** Standard Windows install locations for tailscale.exe when it isn't on PATH. */
export function getWindowsTailscalePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localApp = env.LOCALAPPDATA || '';
  const raw = [
    path.join(pf, 'Tailscale', 'tailscale.exe'),
    path.join(pf, 'Tailscale IPN', 'tailscale.exe'),
    path.join(pf86, 'Tailscale', 'tailscale.exe'),
    path.join(pf86, 'Tailscale IPN', 'tailscale.exe'),
    localApp ? path.join(localApp, 'Tailscale', 'tailscale.exe') : '',
    localApp ? path.join(localApp, 'Programs', 'Tailscale', 'tailscale.exe') : '',
  ];
  return Array.from(new Set(raw.filter(Boolean)));
}

async function queryWindowsTailscaleServiceDir(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tailscale', '/v', 'ImagePath'],
      { timeout: 1500, windowsHide: true },
    );
    const match = stdout.match(/ImagePath\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
    if (!match) return null;
    const rawValue = match[1].trim();
    const quoted = rawValue.match(/^"([^"]+)"/);
    const exePath = quoted ? quoted[1] : rawValue.split(/\s+/)[0];
    if (!exePath) return null;
    return path.dirname(exePath);
  } catch {
    return null;
  }
}

function isNotFoundError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'ENOENT';
}

function formatTailscaleExecError(err: unknown): string {
  const e = err as { message?: string; stderr?: string; killed?: boolean; code?: string | number } | null;
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim() : '';
  const raw = (stderr || e?.message || String(err)).replace(/\s+/g, ' ').trim();

  if (e?.killed || /timed out/i.test(raw)) {
    return 'Tailscale CLI timed out waiting for the local Tailscale daemon.';
  }
  if (/access is denied|unauthorized|401|permission denied|elevat/i.test(raw)) {
    return `Tailscale denied local CLI access (${raw.slice(0, 140)}). Make sure Orb and Tailscale run in the same Windows user/elevation context.`;
  }
  if (/failed to connect|cannot connect|no such file|pipe/i.test(raw)) {
    return `Could not connect to the local Tailscale service (${raw.slice(0, 140)}). Confirm the Tailscale Windows service is running.`;
  }
  return `Tailscale CLI error: ${raw.slice(0, 180)}`;
}

export async function discoverTailscalePeers(deps: TailscaleExecDeps = {}): Promise<TailscaleStatusSnapshot> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? fs.existsSync;
  const runExec =
    deps.exec ??
    ((file: string, args: string[]) =>
      execFileAsync(file, args, {
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      }));
  const queryServiceDir = deps.queryServiceBinDir ?? (platform === 'win32' ? queryWindowsTailscaleServiceDir : async () => null);

  const candidates: string[] = ['tailscale'];
  if (platform === 'win32') {
    for (const p of getWindowsTailscalePaths(env)) {
      if (exists(p)) candidates.push(p);
    }
  }

  let stdout = '';
  let binaryPath: string | undefined;
  let lastError: unknown = null;
  let triedAny = false;

  const tryBinary = async (bin: string): Promise<'ok' | 'enoent' | 'error'> => {
    triedAny = true;
    try {
      const res = await runExec(bin, ['status', '--json']);
      stdout = res.stdout;
      binaryPath = bin;
      return 'ok';
    } catch (err) {
      if (isNotFoundError(err)) return 'enoent';
      lastError = err;
      binaryPath = bin;
      return 'error';
    }
  };

  let status: 'ok' | 'enoent' | 'error' = 'enoent';
  for (const bin of candidates) {
    status = await tryBinary(bin);
    if (status === 'ok' || status === 'error') break;
  }

  if (status === 'enoent' && platform === 'win32') {
    const svcDir = await queryServiceDir();
    if (svcDir) {
      const svcBin = path.join(svcDir, 'tailscale.exe');
      if (exists(svcBin) && !candidates.includes(svcBin)) {
        status = await tryBinary(svcBin);
      }
    }
  }

  if (status !== 'ok') {
    return {
      available: false,
      running: false,
      peers: [],
      binaryPath,
      error:
        status === 'enoent' || !triedAny
          ? 'tailscale.exe was not found on PATH or in standard Program Files folders.'
          : formatTailscaleExecError(lastError),
    };
  }

  try {
    const parsed = JSON.parse(stdout) as {
      BackendState?: string;
      CurrentTailnet?: { Name?: string };
      TailscaleIPs?: string[];
      Self?: {
        ID?: string;
        HostName?: string;
        DNSName?: string;
        OS?: string;
        TailscaleIPs?: string[];
        Online?: boolean;
        ExitNode?: boolean;
      };
      Peer?: Record<
        string,
        {
          ID?: string;
          HostName?: string;
          DNSName?: string;
          OS?: string;
          TailscaleIPs?: string[];
          Online?: boolean;
          Relay?: string;
          CurAddr?: string;
          ExitNode?: boolean;
        }
      >;
    };

    const peers: TailscalePeer[] = [];
    const selfIps = parsed.TailscaleIPs || parsed.Self?.TailscaleIPs || [];
    const selfIp = selfIps.find((ip) => !ip.includes(':'));

    if (parsed.Peer) {
      for (const [key, peer] of Object.entries(parsed.Peer)) {
        const ipv4 = (peer.TailscaleIPs || []).find((ip) => !ip.includes(':'));
        if (!ipv4) continue;
        peers.push({
          id: peer.ID || key,
          hostname: peer.HostName || ipv4,
          dnsName: (peer.DNSName || '').replace(/\.$/, ''),
          os: peer.OS || 'unknown',
          ipv4,
          tailscaleIps: peer.TailscaleIPs || [ipv4],
          online: Boolean(peer.Online),
          relay: peer.Relay || undefined,
          direct: Boolean(peer.CurAddr && peer.CurAddr.length > 0),
          exitNode: Boolean(peer.ExitNode),
          isSelf: false,
        });
      }
    }

    const running = parsed.BackendState === 'Running';
    return {
      available: true,
      running,
      selfIp,
      tailnetName: parsed.CurrentTailnet?.Name,
      peers,
      binaryPath,
      error: running ? undefined : `Tailscale daemon is ${parsed.BackendState || 'not running'}.`,
    };
  } catch (err) {
    return {
      available: false,
      running: false,
      peers: [],
      binaryPath,
      error: `Could not parse Tailscale status JSON (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

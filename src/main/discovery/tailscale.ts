import { execFile } from 'node:child_process';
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
}

export async function discoverTailscalePeers(): Promise<TailscaleStatusSnapshot> {
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
      timeout: 3500,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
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
    const selfIp = (parsed.TailscaleIPs || []).find((ip) => !ip.includes(':'));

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

    return {
      available: true,
      running: parsed.BackendState === 'Running',
      selfIp,
      tailnetName: parsed.CurrentTailnet?.Name,
      peers,
    };
  } catch {
    return {
      available: false,
      running: false,
      peers: [],
    };
  }
}

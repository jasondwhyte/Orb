import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverTailscalePeers, getWindowsTailscalePaths } from '../src/main/discovery/tailscale';

const SAMPLE_STATUS = JSON.stringify({
  BackendState: 'Running',
  CurrentTailnet: { Name: 'example@gmail.com' },
  Self: {
    ID: 'self-1',
    HostName: 'LITSTF06',
    TailscaleIPs: ['100.124.51.109', 'fd7a:115c::1'],
  },
  Peer: {
    'node-a': {
      ID: 'peer-1',
      HostName: 'STFLAP134',
      DNSName: 'stflap134.tailnet.ts.net.',
      OS: 'windows',
      TailscaleIPs: ['100.92.112.61', 'fd7a:115c::2'],
      Online: true,
      CurAddr: '1.2.3.4:41641',
      Relay: 'sfo',
    },
    'node-b': {
      ID: 'peer-2',
      HostName: 'LITSTF02',
      DNSName: 'litstf02.tailnet.ts.net.',
      OS: 'linux',
      TailscaleIPs: ['100.113.7.73'],
      Online: false,
      Relay: 'sfo',
    },
  },
});

function enoent(file: string): Error & { code: string } {
  const err = new Error(`spawn ${file} ENOENT`) as Error & { code: string };
  err.code = 'ENOENT';
  return err;
}

describe('Tailscale peer discovery', () => {
  it('falls back to Program Files tailscale.exe when PATH does not include Tailscale', async () => {
    const pf = 'C:\\Program Files';
    const expectedBin = path.join(pf, 'Tailscale', 'tailscale.exe');
    const tried: string[] = [];

    const snap = await discoverTailscalePeers({
      platform: 'win32',
      env: { ProgramFiles: pf },
      exists: (p) => p === expectedBin,
      queryServiceBinDir: async () => null,
      exec: async (file) => {
        tried.push(file);
        if (file === 'tailscale') throw enoent(file);
        if (file === expectedBin) return { stdout: SAMPLE_STATUS, stderr: '' };
        throw enoent(file);
      },
    });

    expect(tried).toEqual(['tailscale', expectedBin]);
    expect(snap.available).toBe(true);
    expect(snap.running).toBe(true);
    expect(snap.tailnetName).toBe('example@gmail.com');
    expect(snap.selfIp).toBe('100.124.51.109');
    expect(snap.binaryPath).toBe(expectedBin);
    expect(snap.error).toBeUndefined();
    expect(snap.peers).toHaveLength(2);
    expect(snap.peers[0]).toMatchObject({
      hostname: 'STFLAP134',
      dnsName: 'stflap134.tailnet.ts.net',
      ipv4: '100.92.112.61',
      direct: true,
      online: true,
    });
  });

  it('falls back to the Windows Tailscale service directory when installed in a custom path', async () => {
    const customDir = 'D:\\Tools\\Tailscale';
    const customBin = path.join(customDir, 'tailscale.exe');
    const tried: string[] = [];

    const snap = await discoverTailscalePeers({
      platform: 'win32',
      env: {},
      exists: (p) => p === customBin,
      queryServiceBinDir: async () => customDir,
      exec: async (file) => {
        tried.push(file);
        if (file === customBin) return { stdout: SAMPLE_STATUS, stderr: '' };
        throw enoent(file);
      },
    });

    expect(tried).toEqual(['tailscale', customBin]);
    expect(snap.available).toBe(true);
    expect(snap.peers).toHaveLength(2);
  });

  it('reports an actionable error when Tailscale denies CLI access', async () => {
    const snap = await discoverTailscalePeers({
      platform: 'win32',
      env: {},
      exists: () => false,
      queryServiceBinDir: async () => null,
      exec: async () => {
        const err = new Error('Command failed') as Error & { stderr: string };
        err.stderr = 'failed to connect to local tailscaled: Access is denied.';
        throw err;
      },
    });

    expect(snap.available).toBe(false);
    expect(snap.running).toBe(false);
    expect(snap.error).toMatch(/denied local CLI access/i);
    expect(snap.error).toMatch(/same Windows user\/elevation context/i);
  });

  it('reports when tailscale.exe cannot be found anywhere', async () => {
    const snap = await discoverTailscalePeers({
      platform: 'win32',
      env: {},
      exists: () => false,
      queryServiceBinDir: async () => null,
      exec: async (file) => {
        throw enoent(file);
      },
    });

    expect(snap.available).toBe(false);
    expect(snap.error).toMatch(/not found/i);
  });

  it('reports when the Tailscale daemon is stopped', async () => {
    const snap = await discoverTailscalePeers({
      platform: 'win32',
      env: {},
      exists: () => false,
      queryServiceBinDir: async () => null,
      exec: async () => ({ stdout: JSON.stringify({ BackendState: 'Stopped', Peer: {} }), stderr: '' }),
    });

    expect(snap.available).toBe(true);
    expect(snap.running).toBe(false);
    expect(snap.error).toMatch(/Stopped/);
  });

  it('includes both Tailscale and legacy Tailscale IPN directories on Windows', () => {
    const paths = getWindowsTailscalePaths({ ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' });
    expect(paths.some((p) => p.endsWith(path.join('Tailscale', 'tailscale.exe')))).toBe(true);
    expect(paths.some((p) => p.endsWith(path.join('Tailscale IPN', 'tailscale.exe')))).toBe(true);
  });
});

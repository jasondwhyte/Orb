import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NativeBridge } from '../src/main/nativeBridge';
import { probeDnsServer, probeHttpTiming } from '../src/main/monitoring/probes';
import { discoverTailscalePeers } from '../src/main/discovery/tailscale';

const ENGINE_EXE = path.resolve(process.cwd(), 'dist/native/OrbEngine.exe');

// Needs Windows and a compiled engine ("pnpm run build:native"); CI runs it on windows-latest.
describe.skipIf(process.platform !== 'win32' || !fs.existsSync(ENGINE_EXE))('Native Win32 Engine Live Integration', () => {
  const bridge = new NativeBridge(ENGINE_EXE);

  beforeAll(() => {
    bridge.start();
  });

  afterAll(() => {
    bridge.stop();
  });

  it('reports native 64-bit Windows engine health', async () => {
    const h = await bridge.health();
    expect(h.version).toBe('0.1.0');
    expect(h.is64Bit).toBe(true);
    expect(h.pid).toBeGreaterThan(0);
  });

  it('enumerates Windows network adapters with IPv4 metadata', async () => {
    const nics = await bridge.getInterfaces();
    expect(nics.length).toBeGreaterThan(0);
    const active = nics.filter((n) => n.status === 'Up');
    expect(active.length).toBeGreaterThan(0);
  });

  it('reads Windows kernel ARP cache via GetIpNetTable', async () => {
    const arp = await bridge.getArpTable();
    expect(Array.isArray(arp)).toBe(true);
  });

  it('pings loopback and external target with sub-millisecond Stopwatch precision', async () => {
    const lo = await bridge.ping({ target: '127.0.0.1', payloadSize: 32, ttl: 64 });
    expect(lo.alive).toBe(true);
    expect(lo.status).toBe('Success');
    expect(lo.rttMs).not.toBeNull();

    const batch = await bridge.pingBatch({
      targets: ['127.0.0.1', '1.1.1.1'],
      timeoutMs: 1500,
    });
    expect(batch.length).toBe(2);
    expect(batch.find((r) => r.target === '127.0.0.1')?.alive).toBe(true);
  });

  it('runs multi-hop traceroute step and Path MTU binary search', async () => {
    const trace = await bridge.traceStep({ target: '1.1.1.1', maxHops: 16, timeoutMs: 1000 });
    expect(trace.resolvedIp).toBe('1.1.1.1');
    expect(trace.hops.length).toBeGreaterThan(0);

    const mtu = await bridge.pathMtu({ target: '127.0.0.1', maxMtu: 1500 });
    expect(mtu.mtu).toBe(1500);
    expect(mtu.mss).toBe(1460);
  });

  it('executes HTTP(S) timing waterfall and DNS query probes', async () => {
    const dnsRes = await probeDnsServer('1.1.1.1', 'cloudflare.com', 'A', 2500);
    expect(dnsRes.ok).toBe(true);
    expect(dnsRes.answers.length).toBeGreaterThan(0);

    const httpRes = await probeHttpTiming('https://1.1.1.1', 4000);
    expect(httpRes.totalMs).toBeGreaterThan(0);
    expect(httpRes.tlsSubject).toBeTruthy();
  });

  it('handles Tailscale mesh discovery gracefully', async () => {
    const ts = await discoverTailscalePeers();
    expect(typeof ts.available).toBe('boolean');
    expect(Array.isArray(ts.peers)).toBe(true);
  });
});

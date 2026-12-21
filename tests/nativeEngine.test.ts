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

  it('pings and traces IPv6 loopback', async () => {
    const lo6 = await bridge.ping({ target: '::1', payloadSize: 32, ttl: 64 });
    expect(lo6.resolvedIp).toBe('::1');
    expect(lo6.alive).toBe(true);
    expect(lo6.status).toBe('Success');
    expect(lo6.rttMs).not.toBeNull();

    const batch = await bridge.pingBatch({ targets: ['::1', '127.0.0.1'], timeoutMs: 1500 });
    expect(batch.every((r) => r.alive)).toBe(true);

    const trace = await bridge.traceStep({ target: '::1', maxHops: 4, timeoutMs: 800 });
    expect(trace.resolvedIp).toBe('::1');
    expect(trace.reached).toBe(true);
  });

  // Addresses from the documentation ranges, which nothing answers: each ping waits out its whole timeout.
  const silentAddresses = (count: number) =>
    Array.from({ length: count }, (_, i) => (i < 254 ? `192.0.2.${i + 1}` : `198.51.100.${i - 253}`));

  /** Starts a sweep of silent addresses and, 100 ms into it, times a health check and a loopback ping. */
  async function askDuringSweep(count: number, concurrency: number) {
    const silent = silentAddresses(count);
    await bridge.health(); // the engine is up and warm before anything is timed
    const sweepStarted = Date.now();
    let sweepMs = 0;
    const sweep = bridge.pingBatch({ targets: silent, timeoutMs: 1000, concurrency }).then((r) => {
      sweepMs = Date.now() - sweepStarted;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const asked = Date.now();
    const [health, lo] = await Promise.all([bridge.health(), bridge.ping({ target: '127.0.0.1', timeoutMs: 1000 })]);
    const answeredMs = Date.now() - asked;
    const sweepStillRunning = sweepMs === 0;

    const results = await sweep;
    console.log(
      `sweep of ${count}, ${concurrency} at a time, took ${sweepMs} ms; a health check and a ping 100 ms into it took ${answeredMs} ms`,
    );
    expect(health.pid).toBeGreaterThan(0);
    expect(lo.alive).toBe(true);
    // Every address gets exactly one result, in the order asked.
    expect(results.map((r) => r.target)).toEqual(silent);
    // If the runner's network refuses these addresses outright, the sweep is over too soon to show anything.
    if (sweepMs > 800) {
      expect(sweepStillRunning).toBe(true);
      expect(answeredMs).toBeLessThan(500);
    }
  }

  it('answers other requests at once while a large sweep is waiting on silent addresses', async () => {
    // 400 addresses, 32 at a time: several seconds of work. The engine used to park one thread-pool thread per
    // queued address, which left no thread for the next request until the first round of pings had timed out:
    // a monitoring ping sent during a sweep waited up to a whole ping timeout (a second here) per chunk.
    await askDuringSweep(400, 32);
  }, 60_000);

  it('answers other requests at once during a sweep chunk that pings every address at the same time', async () => {
    // Discovery sends 256 addresses a call, and the concurrency setting goes up to 256: nothing waits its turn,
    // but 256 pings at once are still twice the threads the pool keeps ready.
    await askDuringSweep(256, 256);
  }, 60_000);

  it('turns off the Windows error boxes that would hold a dead engine open', async () => {
    // Windows once ended the engine with a "System Error" box: "A new guard page for the stack cannot be
    // created". Until someone clicked OK the process was still there, so Orb did not start a new one.
    const SEM_FAILCRITICALERRORS = 0x1;
    const SEM_NOGPFAULTERRORBOX = 0x2;
    const h = await bridge.health();
    console.log(`engine error mode: started with 0x${h.startErrorMode.toString(16)}, now 0x${h.errorMode.toString(16)}`);
    expect(h.errorMode & SEM_FAILCRITICALERRORS).toBe(SEM_FAILCRITICALERRORS);
    expect(h.errorMode & SEM_NOGPFAULTERRORBOX).toBe(SEM_NOGPFAULTERRORBOX);
  });

  it('keeps its memory small while 256 pings wait at once', async () => {
    // That error means a thread could not get the next page of its stack, which happens when the PC is out of
    // memory. The widest sweep runs 256 pings at once, each on a thread: measured on Windows CI that costs about
    // 15 MB. This keeps it from growing to the hundreds of megabytes it would be if every thread claimed its
    // whole stack up front.
    const before = await bridge.health();
    const sweepStarted = Date.now();
    let sweepMs = 0;
    const sweep = bridge.pingBatch({ targets: silentAddresses(256), timeoutMs: 1500, concurrency: 256 }).then((r) => {
      sweepMs = Date.now() - sweepStarted;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const during = await bridge.health();
    const sweepStillRunning = sweepMs === 0;
    await sweep;

    const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
    console.log(
      `engine before the sweep: ${mb(before.committedBytes)} MB, ${before.threads} threads; ` +
        `400 ms into it: ${mb(during.committedBytes)} MB, ${during.threads} threads`,
    );
    // If the runner's network refuses these addresses outright, the sweep is over too soon to show anything.
    if (sweepStillRunning) {
      expect(during.threads).toBeGreaterThanOrEqual(256);
      expect(mb(during.committedBytes - before.committedBytes)).toBeLessThan(96);
    }
  }, 60_000);

  it('returns every result of a batch larger than its concurrency, each with its own id', async () => {
    const specs = Array.from({ length: 150 }, (_, i) => ({ id: `h${i}`, target: i % 2 === 0 ? '127.0.0.1' : '::1', timeoutMs: 1000 }));
    const results = await bridge.pingBatch({ targets: specs, concurrency: 8 });
    expect(results.map((r) => r.id)).toEqual(specs.map((s) => s.id));
    expect(results.every((r) => r.alive)).toBe(true);
    expect(results.filter((r) => r.resolvedIp === '::1')).toHaveLength(75);
  });

  it('resolves host names in a batch larger than its concurrency', async () => {
    const targets = Array.from({ length: 12 }, () => 'localhost');
    const results = await bridge.pingBatch({ targets, timeoutMs: 1000, concurrency: 4 });
    expect(results).toHaveLength(12);
    expect(results.every((r) => r.alive)).toBe(true);
  });

  it('sweeps more addresses for MACs than its concurrency, finding the gateway once', async () => {
    const nics = (await bridge.getInterfaces()).filter((n) => n.status === 'Up');
    const arp = await bridge.getArpTable();
    const cached = new Set(arp.map((r) => r.ip));
    const gateways = Array.from(new Set(nics.flatMap((n) => n.gateways))).filter((g) => cached.has(g));
    // Entries that are not addresses are skipped, and the documentation range is off-link so it never answers.
    const ips = [...gateways, '', 'not-an-ip', ...Array.from({ length: 10 }, (_, i) => `192.0.2.${i + 1}`)];
    const found = await bridge.arpSweep({ ips, concurrency: 4 });
    const foundIps = found.map((f) => f.ip);
    expect(new Set(foundIps).size).toBe(foundIps.length);
    for (const ip of foundIps) expect(gateways).toContain(ip);
    for (const gw of gateways) expect(foundIps).toContain(gw);
  }, 60_000);

  it('reads the neighbour cache with GetIpNetTable2, matching the IPv4 ARP table', async () => {
    // ARP first: an entry that appears in between only makes the second list longer.
    const arp = await bridge.getArpTable();
    const v4 = await bridge.neighbors({ family: 4 });
    const v6 = await bridge.neighbors({ family: 6 });
    expect(v4.every((n) => n.family === 4 && /^\d+\.\d+\.\d+\.\d+$/.test(n.ip))).toBe(true);
    expect(v6.every((n) => n.family === 6 && n.ip.includes(':') && !n.ip.includes('%'))).toBe(true);
    // Same kernel table through two APIs: if the MIB_IPNET_ROW2 offsets were wrong, IP/MAC pairs would not line up.
    const byIp = new Map(v4.map((n) => [n.ip, n.mac]));
    const shared = arp.filter((a) => byIp.has(a.ip));
    expect(shared.length).toBe(arp.length);
    for (const a of shared) expect(byIp.get(a.ip)).toBe(a.mac);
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

import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import dns from 'node:dns';
import type { DnsBenchmarkEntry, HttpTimingResult } from '../../shared/types';
import { readBodyPrefix, requestDeadline } from '../httpBody';

/** How much of a page the HTTP probe reads: enough for the title. The rest is not downloaded. */
const HTTP_BODY_LIMIT = 16384;

export function probeTcpConnect(
  host: string,
  port: number,
  timeoutMs = 1200,
  localAddress?: string,
): Promise<{ ok: boolean; rttMs: number | null; status: string }> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = new net.Socket();
    let settled = false;

    const done = (ok: boolean, status: string, rttMs: number | null = null) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, rttMs, status });
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      const rttMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 100) / 100;
      done(true, 'Connected', rttMs);
    });
    socket.on('timeout', () => done(false, 'TimedOut', null));
    socket.on('error', (err) => done(false, err.message.slice(0, 40) || 'Refused', null));

    // A source address only works for a target of the same family: binding an IPv4 source to reach an
    // IPv6 target (or the reverse) fails every time. Hostnames resolve in the source's family.
    const sourceFamily = localAddress ? net.isIP(localAddress) : 0;
    const targetFamily = net.isIP(host);
    const bind = sourceFamily !== 0 && (targetFamily === 0 || targetFamily === sourceFamily);
    try {
      socket.connect({
        host,
        port,
        ...(bind ? { localAddress, family: sourceFamily } : {}),
      });
    } catch (err) {
      done(false, err instanceof Error ? err.message : 'ConnectError', null);
    }
  });
}

export async function probeHttpTiming(urlInput: string, timeoutMs = 4000, expectedStatus?: number): Promise<HttpTimingResult> {
  const normalizedUrl = /^https?:\/\//i.test(urlInput) ? urlInput : `https://${urlInput}`;

  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(normalizedUrl);
    } catch {
      resolve({
        url: normalizedUrl,
        ok: false,
        dnsMs: 0,
        tcpMs: 0,
        tlsMs: 0,
        ttfbMs: 0,
        totalMs: 0,
        error: 'Invalid URL',
      });
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const t0 = process.hrtime.bigint();
    let tDns = t0;
    let tConnect = t0;
    let tTls = t0;
    let tFirstByte = t0;
    let tlsSubject: string | undefined;
    let tlsIssuer: string | undefined;
    let tlsValidTo: string | undefined;
    let tlsDaysRemaining: number | undefined;
    let settled = false;
    let replied = false;

    const ms = (a: bigint, b: bigint) => Math.max(0, Math.round((Number(b - a) / 1e6) * 100) / 100);

    const finish = (result: HttpTimingResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = mod.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: false,
        headers: {
          'User-Agent': 'Orb-Network-Observatory/1.0',
          Accept: '*/*',
          Connection: 'close',
        },
      },
      (res) => {
        tFirstByte = process.hrtime.bigint();
        replied = true;
        // The reply has started, so the limit on getting one no longer applies. A page that goes quiet is still
        // a timeout (the socket's own). One that keeps arriving, like a video stream, is cut off at the size
        // limit or a little after the timeout, and reported by its status.
        cancelDeadline();
        const bodyDeadline = setTimeout(() => res.destroy(), timeoutMs + 250);
        void readBodyPrefix(res, HTTP_BODY_LIMIT).then((body) => {
          clearTimeout(bodyDeadline);
          const tEnd = process.hrtime.bigint();
          req.destroy();
          const titleMatch = body.match(/<title[^>]*>([^<]{1,100})<\/title>/i);
          const statusCode = res.statusCode || 0;
          const ok = expectedStatus ? statusCode === expectedStatus : statusCode >= 200 && statusCode < 400;
          finish({
            url: normalizedUrl,
            ok,
            statusCode,
            statusMessage: res.statusMessage,
            dnsMs: ms(t0, tDns),
            tcpMs: ms(tDns, tConnect),
            tlsMs: isHttps ? ms(tConnect, tTls) : 0,
            ttfbMs: ms(isHttps ? tTls : tConnect, tFirstByte),
            totalMs: ms(t0, tEnd),
            server: typeof res.headers.server === 'string' ? res.headers.server : undefined,
            title: titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : undefined,
            tlsSubject,
            tlsIssuer,
            tlsValidTo,
            tlsDaysRemaining,
          });
        });
      },
    );
    // Connecting, the handshake and waiting for the reply each reset the socket's idle timeout, so together
    // they get a limit of their own.
    const cancelDeadline = requestDeadline(req, timeoutMs * 2);

    req.on('socket', (socket) => {
      socket.on('lookup', () => {
        tDns = process.hrtime.bigint();
      });
      socket.on('connect', () => {
        if (tDns === t0) tDns = process.hrtime.bigint();
        tConnect = process.hrtime.bigint();
      });
      socket.on('secureConnect', () => {
        tTls = process.hrtime.bigint();
        try {
          const tlsSock = socket as tls.TLSSocket;
          const cert = tlsSock.getPeerCertificate();
          if (cert && Object.keys(cert).length > 0) {
            tlsSubject = typeof cert.subject?.CN === 'string' ? cert.subject.CN : undefined;
            tlsIssuer =
              typeof cert.issuer?.O === 'string' ? cert.issuer.O : typeof cert.issuer?.CN === 'string' ? cert.issuer.CN : undefined;
            if (cert.valid_to) {
              tlsValidTo = cert.valid_to;
              const exp = Date.parse(cert.valid_to);
              if (!Number.isNaN(exp)) tlsDaysRemaining = Math.floor((exp - Date.now()) / 86400000);
            }
          }
        } catch {
          // ignore
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      finish({
        url: normalizedUrl,
        ok: false,
        dnsMs: ms(t0, tDns),
        tcpMs: ms(tDns, tConnect),
        tlsMs: 0,
        ttfbMs: 0,
        totalMs: ms(t0, process.hrtime.bigint()),
        error: 'TimedOut',
      });
    });

    // A request can end with no reply, no error and no timeout: Node drops the connection without a word when a
    // device answers a plain GET with "101 Switching Protocols". Once a reply has started, reading it settles.
    req.on('close', () => {
      if (replied) return;
      cancelDeadline();
      finish({
        url: normalizedUrl,
        ok: false,
        dnsMs: ms(t0, tDns),
        tcpMs: ms(tDns, tConnect),
        tlsMs: 0,
        ttfbMs: 0,
        totalMs: ms(t0, process.hrtime.bigint()),
        error: 'No HTTP reply',
      });
    });

    req.on('error', (err) => {
      cancelDeadline();
      finish({
        url: normalizedUrl,
        ok: false,
        dnsMs: ms(t0, tDns),
        tcpMs: ms(tDns, tConnect),
        tlsMs: 0,
        ttfbMs: 0,
        totalMs: ms(t0, process.hrtime.bigint()),
        error: err.message,
      });
    });

    req.end();
  });
}

export async function probeDnsServer(
  serverIp: string,
  domain = 'cloudflare.com',
  recordType: 'A' | 'AAAA' | 'TXT' | 'MX' = 'A',
  timeoutMs = 2000,
): Promise<{ ok: boolean; rttMs: number | null; answers: string[]; error?: string }> {
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
  try {
    resolver.setServers([serverIp]);
  } catch (err) {
    return { ok: false, rttMs: null, answers: [], error: err instanceof Error ? err.message : 'Invalid DNS IP' };
  }

  const t0 = process.hrtime.bigint();
  try {
    let answers: string[] = [];
    if (recordType === 'A') {
      answers = await resolver.resolve4(domain);
    } else if (recordType === 'AAAA') {
      answers = await resolver.resolve6(domain);
    } else if (recordType === 'TXT') {
      const txt = await resolver.resolveTxt(domain);
      answers = txt.map((parts) => parts.join(''));
    } else if (recordType === 'MX') {
      const mx = await resolver.resolveMx(domain);
      answers = mx.map((m) => `${m.priority} ${m.exchange}`);
    }
    const rttMs = Math.round((Number(process.hrtime.bigint() - t0) / 1e6) * 100) / 100;
    return { ok: true, rttMs, answers: answers.slice(0, 6) };
  } catch (err) {
    return {
      ok: false,
      rttMs: null,
      answers: [],
      error: err instanceof Error ? err.message : 'DNS Error',
    };
  }
}

export async function runDnsBenchmark(
  domain = 'cloudflare.com',
  recordType: 'A' | 'AAAA' | 'TXT' | 'MX' = 'A',
  localDnsServers: string[] = [],
): Promise<DnsBenchmarkEntry[]> {
  const targets: Array<{ name: string; ip: string }> = [];
  const seen = new Set<string>();

  for (const ip of localDnsServers) {
    if (ip && !seen.has(ip)) {
      seen.add(ip);
      targets.push({ name: 'Local / Adapter DNS', ip });
    }
  }

  const publicDns = [
    { name: 'Cloudflare', ip: '1.1.1.1' },
    { name: 'Cloudflare Secondary', ip: '1.0.0.1' },
    { name: 'Google Public DNS', ip: '8.8.8.8' },
    { name: 'Quad9 Security', ip: '9.9.9.9' },
    { name: 'OpenDNS', ip: '208.67.222.222' },
    { name: 'AdGuard DNS', ip: '94.140.14.14' },
  ];

  for (const p of publicDns) {
    if (!seen.has(p.ip)) {
      seen.add(p.ip);
      targets.push(p);
    }
  }

  const results = await Promise.all(
    targets.map(async (t) => {
      const res = await probeDnsServer(t.ip, domain, recordType, 2200);
      return {
        serverName: t.name,
        serverIp: t.ip,
        domain,
        recordType,
        ok: res.ok,
        rttMs: res.rttMs,
        answers: res.answers,
        error: res.error,
      };
    }),
  );

  return results.sort((a, b) => {
    if (a.ok && !b.ok) return -1;
    if (!a.ok && b.ok) return 1;
    return (a.rttMs ?? 99999) - (b.rttMs ?? 99999);
  });
}

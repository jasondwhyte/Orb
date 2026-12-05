import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import type { PortServiceInfo } from '../../shared/types';

export const PORT_SERVICE_NAMES: Record<number, string> = {
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  25: 'SMTP',
  53: 'DNS',
  80: 'HTTP',
  110: 'POP3',
  123: 'NTP',
  135: 'MSRPC',
  139: 'NetBIOS',
  143: 'IMAP',
  161: 'SNMP',
  389: 'LDAP',
  443: 'HTTPS',
  445: 'SMB',
  548: 'AFP',
  554: 'RTSP',
  631: 'IPP',
  636: 'LDAPS',
  853: 'DoT',
  1433: 'MSSQL',
  1883: 'MQTT',
  2375: 'Docker',
  3000: 'HTTP-Dev',
  3306: 'MySQL',
  3389: 'RDP',
  5000: 'UPnP/DSM',
  5001: 'Synology-TLS',
  5357: 'WSDAPI',
  5432: 'PostgreSQL',
  5900: 'VNC',
  5985: 'WinRM',
  5986: 'WinRM-TLS',
  6379: 'Redis',
  6443: 'Kubernetes',
  7000: 'AirPlay',
  8006: 'Proxmox',
  8008: 'GoogleCast',
  8080: 'HTTP-Alt',
  8081: 'HTTP-Alt2',
  8443: 'HTTPS-Alt',
  8883: 'MQTT-TLS',
  9000: 'Sonar/Portainer',
  9090: 'Prometheus',
  9100: 'JetDirect',
  9200: 'Elasticsearch',
  27017: 'MongoDB',
  62078: 'iOS-Lockdown',
};

export const PORT_PRESETS: Record<'top12' | 'infra' | 'web' | 'security', number[]> = {
  top12: [22, 53, 80, 135, 443, 445, 554, 631, 3389, 5000, 8080, 9100],
  infra: [22, 23, 53, 80, 135, 139, 389, 443, 445, 636, 1433, 3306, 3389, 5000, 5001, 5432, 5985, 6379, 6443, 8006, 8080, 8443, 9090, 9100],
  web: [80, 443, 3000, 5000, 5001, 8000, 8006, 8008, 8080, 8081, 8443, 9000, 9090],
  security: [
    21, 22, 23, 25, 53, 80, 135, 139, 389, 443, 445, 554, 1433, 1883, 2375, 3306, 3389, 5432, 5900, 5985, 5986, 6379, 6443, 8080, 8443,
    9200, 27017,
  ],
};

export function probeTcpPort(ip: string, port: number, timeoutMs = 450, grabBanner = true): Promise<PortServiceInfo> {
  const service = PORT_SERVICE_NAMES[port] || `TCP/${port}`;
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = new net.Socket();
    let settled = false;
    let connected = false;
    let banner = '';

    const finish = (open: boolean, rttMs?: number) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({
        port,
        protocol: 'tcp',
        service,
        open,
        rttMs,
        banner: banner.trim() ? banner.trim().slice(0, 140) : undefined,
      });
    };

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      connected = true;
      const rttMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 100) / 100;
      if (!grabBanner || ![21, 22, 23, 25, 110, 143, 554, 5900, 6379].includes(port)) {
        finish(true, rttMs);
        return;
      }

      // Wait briefly for server-initiated banner (SSH, FTP, SMTP, VNC)
      const bannerTimer = setTimeout(() => finish(true, rttMs), 220);
      socket.once('data', (chunk) => {
        clearTimeout(bannerTimer);
        banner = chunk
          .toString('utf8')
          .replace(/[^\x20-\x7e]/g, ' ')
          .trim();
        finish(true, rttMs);
      });
    });

    socket.on('timeout', () => {
      if (connected) {
        const rttMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 100) / 100;
        finish(true, rttMs);
      } else {
        finish(false);
      }
    });

    socket.on('error', () => finish(false));
    socket.connect(port, ip);
  });
}

async function inspectHttpAndTls(ip: string, portInfo: PortServiceInfo): Promise<void> {
  const isTls = [443, 8443, 5001, 8006, 6443, 5986].includes(portInfo.port);
  const isHttp = isTls || [80, 8080, 8081, 8008, 3000, 5000, 9000, 9090].includes(portInfo.port);
  if (!isHttp) return;

  if (isTls) {
    await new Promise<void>((resolve) => {
      const sock = tls.connect(
        {
          host: ip,
          port: portInfo.port,
          rejectUnauthorized: false,
          timeout: 900,
        },
        () => {
          try {
            const cert = sock.getPeerCertificate();
            if (cert && Object.keys(cert).length > 0) {
              const cn = typeof cert.subject?.CN === 'string' ? cert.subject.CN : undefined;
              const issuer =
                typeof cert.issuer?.O === 'string' ? cert.issuer.O : typeof cert.issuer?.CN === 'string' ? cert.issuer.CN : undefined;
              portInfo.tlsSubject = cn;
              portInfo.tlsIssuer = issuer;
              if (cert.valid_to) {
                portInfo.tlsValidTo = cert.valid_to;
                const expMs = Date.parse(cert.valid_to);
                if (!Number.isNaN(expMs)) {
                  portInfo.tlsDaysRemaining = Math.floor((expMs - Date.now()) / 86400000);
                }
              }
            }
          } catch {
            // ignore
          }
          sock.destroy();
          resolve();
        },
      );
      sock.on('timeout', () => {
        sock.destroy();
        resolve();
      });
      sock.on('error', () => resolve());
    });
  }

  await new Promise<void>((resolve) => {
    const mod = isTls ? https : http;
    const req = mod.request(
      {
        host: ip,
        port: portInfo.port,
        path: '/',
        method: 'GET',
        timeout: 950,
        rejectUnauthorized: false,
        headers: { 'User-Agent': 'Orb-Network-Observatory/1.0', Connection: 'close' },
      },
      (res) => {
        portInfo.httpStatus = res.statusCode;
        const srv = res.headers.server;
        if (typeof srv === 'string') portInfo.httpServer = srv.slice(0, 80);

        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 8192) body += chunk;
        });
        res.on('end', () => {
          const m = body.match(/<title[^>]*>([^<]{1,100})<\/title>/i);
          if (m) portInfo.httpTitle = m[1].replace(/\s+/g, ' ').trim();
          resolve();
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
    req.on('error', () => resolve());
    req.end();
  });
}

export async function scanHostPorts(
  ip: string,
  ports: number[],
  options?: { timeoutMs?: number; inspectHttp?: boolean; concurrency?: number },
): Promise<PortServiceInfo[]> {
  const timeoutMs = options?.timeoutMs ?? 420;
  const inspectHttp = options?.inspectHttp ?? true;
  const concurrency = Math.max(4, Math.min(32, options?.concurrency ?? 16));

  const openPorts: PortServiceInfo[] = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, ports.length) }, async () => {
    while (cursor < ports.length) {
      const idx = cursor++;
      const port = ports[idx];
      const res = await probeTcpPort(ip, port, timeoutMs, true);
      if (res.open) {
        if (inspectHttp) {
          await inspectHttpAndTls(ip, res);
        }
        openPorts.push(res);
      }
    }
  });

  await Promise.all(workers);
  return openPorts.sort((a, b) => a.port - b.port);
}

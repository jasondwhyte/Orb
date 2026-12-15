import dgram from 'node:dgram';
import http from 'node:http';
import { isPrivateIpv4 } from '../../shared/cidr';
import { readBodyPrefix } from '../httpBody';

export interface SsdpDiscoveryHit {
  ip: string;
  server?: string;
  st?: string;
  location?: string;
  friendlyName?: string;
  manufacturer?: string;
  modelName?: string;
}

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

const M_SEARCH = [
  'M-SEARCH * HTTP/1.1',
  `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
  'MAN: "ssdp:discover"',
  'MX: 1',
  'ST: ssdp:all',
  'USER-AGENT: Orb/1.0 Windows/11 UPnP/1.1',
  '',
  '',
].join('\r\n');

function extractXmlTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*>([^<]{1,120})</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : undefined;
}

/**
 * Reads a UPnP device description. The address comes from a packet any device on the network can send, so it is
 * only fetched from the device that sent it: otherwise one device could point Orb at any other address this PC
 * can reach (the router's admin page, a service on this PC, a host across a VPN) and have it send a request there.
 */
export function fetchXmlMetadata(
  locationUrl: string,
  responderIp: string,
): Promise<{ friendlyName?: string; manufacturer?: string; modelName?: string }> {
  return new Promise((done) => {
    let cancelDeadline = () => {};
    let replied = false;
    const resolve = (value: { friendlyName?: string; manufacturer?: string; modelName?: string }) => {
      cancelDeadline();
      done(value);
    };
    try {
      const parsed = new URL(locationUrl);
      if (parsed.protocol !== 'http:' || !isPrivateIpv4(parsed.hostname) || parsed.hostname !== responderIp) {
        resolve({});
        return;
      }

      const req = http.get(
        {
          hostname: parsed.hostname,
          port: parsed.port || 80,
          path: parsed.pathname + parsed.search,
          timeout: 1200,
        },
        (res) => {
          replied = true;
          void readBodyPrefix(res, 32768).then((data) => {
            req.destroy();
            resolve({
              friendlyName: extractXmlTag(data, 'friendlyName'),
              manufacturer: extractXmlTag(data, 'manufacturer'),
              modelName: extractXmlTag(data, 'modelName'),
            });
          });
        },
      );
      // However the device stalls, the description gets this long in total.
      const deadline = setTimeout(() => req.destroy(), 3000);
      cancelDeadline = () => clearTimeout(deadline);
      req.on('timeout', () => {
        req.destroy();
        resolve({});
      });
      req.on('error', () => resolve({}));
      // Node ends a request without a reply, an error or a timeout when a device answers "101 Switching Protocols".
      req.on('close', () => {
        if (!replied) resolve({});
      });
    } catch {
      resolve({});
    }
  });
}

export async function discoverSsdp(durationMs = 1500, bindIp?: string): Promise<Map<string, SsdpDiscoveryHit>> {
  const hits = new Map<string, SsdpDiscoveryHit>();

  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let closed = false;

    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve();
    };

    const timer = setTimeout(finish, durationMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      const headers: Record<string, string> = {};
      for (const line of text.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
        }
      }

      const existing = hits.get(rinfo.address) || { ip: rinfo.address };
      if (!existing.server && headers.server) existing.server = headers.server;
      if (!existing.st && headers.st) existing.st = headers.st;
      if (!existing.location && headers.location) existing.location = headers.location;
      hits.set(rinfo.address, existing);
    });

    socket.bind(0, bindIp || '0.0.0.0', () => {
      try {
        if (bindIp) socket.setMulticastInterface(bindIp);
      } catch {
        // ignore
      }
      const payload = Buffer.from(M_SEARCH, 'utf8');
      socket.send(payload, 0, payload.length, SSDP_PORT, SSDP_ADDR, () => {});
      setTimeout(() => {
        if (!closed) {
          try {
            socket.send(payload, 0, payload.length, SSDP_PORT, SSDP_ADDR, () => {});
          } catch {
            // ignore
          }
        }
      }, 300);
    });
  });

  // Enrich discovered SSDP devices with XML friendly names (bounded concurrency)
  const entries = Array.from(hits.values()).filter((h) => h.location);
  await Promise.all(
    entries.slice(0, 24).map(async (hit) => {
      if (!hit.location) return;
      const meta = await fetchXmlMetadata(hit.location, hit.ip);
      if (meta.friendlyName) hit.friendlyName = meta.friendlyName;
      if (meta.manufacturer) hit.manufacturer = meta.manufacturer;
      if (meta.modelName) hit.modelName = meta.modelName;
    }),
  );

  return hits;
}

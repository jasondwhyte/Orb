import dgram from 'node:dgram';

export interface MdnsDiscoveryHit {
  ip: string;
  hostname?: string;
  services: string[];
}

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;

const SERVICE_QUERIES = [
  '_services._dns-sd._udp.local',
  '_http._tcp.local',
  '_ssh._tcp.local',
  '_smb._tcp.local',
  '_googlecast._tcp.local',
  '_airplay._tcp.local',
  '_printer._tcp.local',
  '_ipp._tcp.local',
  '_workstation._tcp.local',
  '_hap._tcp.local',
  '_sonos._tcp.local',
];

function encodeDnsName(name: string): Buffer {
  const labels = name.split('.').filter(Boolean);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const b = Buffer.from(label, 'utf8');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function buildMdnsPtrQuery(names: string[]): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // ID
  header.writeUInt16BE(0, 2); // Standard query
  header.writeUInt16BE(names.length, 4); // QDCOUNT
  const questions = names.map((n) => {
    const qname = encodeDnsName(n);
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(12, 0); // QTYPE = PTR
    tail.writeUInt16BE(1, 2); // QCLASS = IN
    return Buffer.concat([qname, tail]);
  });
  return Buffer.concat([header, ...questions]);
}

function readDnsName(buf: Buffer, offset: number, depth = 0): { name: string; nextOffset: number } {
  if (depth > 10 || offset >= buf.length) return { name: '', nextOffset: buf.length };
  const labels: string[] = [];
  let pos = offset;
  let jumped = false;
  let endPos = offset;

  while (pos < buf.length) {
    const len = buf[pos];
    if (len === 0) {
      if (!jumped) endPos = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) break;
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) endPos = pos + 2;
      const sub = readDnsName(buf, ptr, depth + 1);
      if (sub.name) labels.push(sub.name);
      jumped = true;
      break;
    }
    pos += 1;
    if (pos + len > buf.length) break;
    labels.push(buf.subarray(pos, pos + len).toString('utf8'));
    pos += len;
  }

  return { name: labels.join('.'), nextOffset: jumped ? endPos : pos + 1 };
}

export function parseMdnsPacket(buf: Buffer): { hostnames: Map<string, string>; services: string[] } {
  const hostnames = new Map<string, string>();
  const services: string[] = [];
  if (buf.length < 12) return { hostnames, services };

  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);
  let offset = 12;

  for (let i = 0; i < qdCount && offset < buf.length; i++) {
    const res = readDnsName(buf, offset);
    offset = res.nextOffset + 4;
  }

  const totalRecords = anCount + nsCount + arCount;
  for (let i = 0; i < totalRecords && offset + 10 <= buf.length; i++) {
    const nameRes = readDnsName(buf, offset);
    offset = nameRes.nextOffset;
    if (offset + 10 > buf.length) break;

    const rtype = buf.readUInt16BE(offset);
    const rdlength = buf.readUInt16BE(offset + 8);
    const rdataStart = offset + 10;
    offset = rdataStart + rdlength;
    if (offset > buf.length) break;

    if (rtype === 1 && rdlength === 4) {
      // A record
      const ip = `${buf[rdataStart]}.${buf[rdataStart + 1]}.${buf[rdataStart + 2]}.${buf[rdataStart + 3]}`;
      const cleanName = nameRes.name.replace(/\.local$/i, '');
      if (cleanName) hostnames.set(ip, cleanName);
    } else if (rtype === 12) {
      // PTR record
      const target = readDnsName(buf, rdataStart).name;
      if (target) services.push(target.replace(/\.local$/i, ''));
    } else if (rtype === 33 && rdlength > 6) {
      // SRV record
      const target = readDnsName(buf, rdataStart + 6).name;
      if (nameRes.name) services.push(nameRes.name.replace(/\.local$/i, ''));
      if (target && !services.includes(target)) {
        // associate target hostname if helpful
      }
    }
  }

  return { hostnames, services };
}

export async function discoverMdns(durationMs = 1600, bindIp?: string): Promise<Map<string, MdnsDiscoveryHit>> {
  const results = new Map<string, MdnsDiscoveryHit>();

  return new Promise((resolve) => {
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
      resolve(results);
    };

    const timer = setTimeout(finish, durationMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      let parsed: ReturnType<typeof parseMdnsPacket>;
      try {
        parsed = parseMdnsPacket(msg);
      } catch {
        // Any device on the network can send anything here; a packet that can't be read is skipped.
        return;
      }
      const srcIp = rinfo.address;
      const existing = results.get(srcIp) || { ip: srcIp, services: [] };

      for (const [ip, host] of parsed.hostnames) {
        const targetRec = results.get(ip) || { ip, services: [] };
        if (!targetRec.hostname) targetRec.hostname = host;
        results.set(ip, targetRec);
      }

      for (const svc of parsed.services) {
        const clean = svc.trim();
        if (clean && !existing.services.includes(clean) && existing.services.length < 12) {
          existing.services.push(clean);
        }
      }
      results.set(srcIp, existing);
    });

    socket.bind(0, bindIp || '0.0.0.0', () => {
      try {
        if (bindIp) {
          socket.setMulticastInterface(bindIp);
        }
        socket.setMulticastTTL(255);
      } catch {
        // ignore multicast iface error on virtual adapters
      }
      const pkt = buildMdnsPtrQuery(SERVICE_QUERIES);
      socket.send(pkt, 0, pkt.length, MDNS_PORT, MDNS_ADDR, () => {});
      // Second burst 350ms later for sleepy Wi-Fi IoT devices
      setTimeout(() => {
        if (!closed) {
          try {
            socket.send(pkt, 0, pkt.length, MDNS_PORT, MDNS_ADDR, () => {});
          } catch {
            // ignore
          }
        }
      }, 350);
    });
  });
}

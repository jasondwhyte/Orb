import dgram from 'node:dgram';
import dns from 'node:dns/promises';

export interface NetbiosResult {
  ip: string;
  name?: string;
  workgroup?: string;
  mac?: string;
}

// RFC 1002 NBSTAT wildcard query packet ("*")
const NBSTAT_PACKET = Buffer.from([
  0xa2,
  0x48, // Transaction ID
  0x00,
  0x00, // Flags
  0x00,
  0x01, // Questions = 1
  0x00,
  0x00, // Answer RRs
  0x00,
  0x00, // Authority RRs
  0x00,
  0x00, // Additional RRs
  0x20, // Length 32
  0x43,
  0x4b,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x41,
  0x00, // Terminator
  0x00,
  0x21, // Type NBSTAT
  0x00,
  0x01, // Class IN
]);

export function probeNetbios(ip: string, timeoutMs = 450): Promise<NetbiosResult | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;

    const done = (res: NetbiosResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(res);
    };

    const timer = setTimeout(() => done(null), timeoutMs);

    socket.on('error', () => done(null));
    socket.on('message', (msg) => {
      try {
        if (msg.length < 57) return done(null);
        const numNames = msg[56];
        let offset = 57;
        let machineName: string | undefined;
        let workgroup: string | undefined;

        for (let i = 0; i < numNames && offset + 18 <= msg.length; i++) {
          const rawName = msg
            .subarray(offset, offset + 15)
            .toString('ascii')
            .replace(/\0/g, '')
            .trim();
          const suffix = msg[offset + 15];
          const flags = msg.readUInt16BE(offset + 16);
          const isGroup = (flags & 0x8000) !== 0;

          if (!isGroup && (suffix === 0x00 || suffix === 0x20) && !machineName && rawName) {
            machineName = rawName;
          } else if (isGroup && suffix === 0x00 && !workgroup && rawName) {
            workgroup = rawName;
          }
          offset += 18;
        }

        let mac: string | undefined;
        if (offset + 6 <= msg.length) {
          const m = Array.from(msg.subarray(offset, offset + 6))
            .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
            .join(':');
          if (m !== '00:00:00:00:00:00') mac = m;
        }

        if (machineName || workgroup || mac) {
          done({ ip, name: machineName, workgroup, mac });
        } else {
          done(null);
        }
      } catch {
        done(null);
      }
    });

    socket.send(NBSTAT_PACKET, 0, NBSTAT_PACKET.length, 137, ip, (err) => {
      if (err) done(null);
    });
  });
}

export async function reverseDnsLookup(ip: string, timeoutMs = 800): Promise<string | undefined> {
  try {
    const result = await Promise.race<string[] | null>([
      dns.reverse(ip).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (result && result.length > 0 && result[0]) {
      return result[0].replace(/\.$/, '');
    }
  } catch {
    // ignore
  }
  return undefined;
}

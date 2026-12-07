/**
 * Pure IPv4 CIDR, range parsing, and subnet math utilities.
 */

/** IPv6 literal, optionally with a zone (fe80::1%12). Accepts an embedded IPv4 tail (::ffff:10.0.0.1). */
export function isValidIpv6(value: string): boolean {
  let v = value.trim();
  const zone = v.indexOf('%');
  if (zone >= 0) {
    if (!/^[A-Za-z0-9_.-]+$/.test(v.slice(zone + 1))) return false;
    v = v.slice(0, zone);
  }
  if (!v.includes(':')) return false;
  const lastColon = v.lastIndexOf(':');
  const tail = v.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!isValidIpv4(tail)) return false;
    v = `${v.slice(0, lastColon + 1)}0:0`;
  }
  const halves = v.split('::');
  if (halves.length > 2) return false;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const all = [...groups(halves[0]), ...(halves.length === 2 ? groups(halves[1]) : [])];
  if (!all.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
  return halves.length === 2 ? all.length <= 7 : all.length === 8;
}

export function isValidIpAddress(value: string): boolean {
  return isValidIpv4(value) || isValidIpv6(value);
}

/** Global unicast first, then unique-local, then link-local; multicast and unspecified are not device addresses. */
export function ipv6Rank(ip: string): number {
  const first = parseInt(ip.split(':')[0] || '0', 16);
  if (ip === '::' || ip === '::1' || (first & 0xff00) === 0xff00) return -1;
  if ((first & 0xe000) === 0x2000) return 0;
  if ((first & 0xfe00) === 0xfc00) return 1;
  if ((first & 0xffc0) === 0xfe80) return 2;
  return 3;
}

export function isValidIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

export function ipv4ToInt(ip: string): number {
  const parts = ip.trim().split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3]) >>> 0;
}

export function intToIpv4(num: number): string {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

export function isPrivateIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const n = ipv4ToInt(ip);
  const a = (n >>> 24) & 255;
  const b = (n >>> 16) & 255;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  // Tailscale / CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isApipaIpv4(ip: string): boolean {
  return ip.startsWith('169.254.');
}

export function isTailscaleIp(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const n = ipv4ToInt(ip);
  const a = (n >>> 24) & 255;
  const b = (n >>> 16) & 255;
  return a === 100 && b >= 64 && b <= 127;
}

export function parseCidr(cidr: string): {
  networkIp: string;
  broadcastIp: string;
  prefix: number;
  startInt: number;
  endInt: number;
  hostCount: number;
} | null {
  const trimmed = cidr.trim();
  const match = trimmed.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
  if (!match) return null;
  const [, ip, prefixStr] = match;
  if (!isValidIpv4(ip)) return null;
  const prefix = Number(prefixStr);
  if (prefix < 0 || prefix > 32) return null;

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const base = (ipv4ToInt(ip) & mask) >>> 0;
  const bcast = (base | (~mask >>> 0)) >>> 0;

  if (prefix === 32) {
    return {
      networkIp: intToIpv4(base),
      broadcastIp: intToIpv4(base),
      prefix,
      startInt: base,
      endInt: base,
      hostCount: 1,
    };
  }
  if (prefix === 31) {
    return {
      networkIp: intToIpv4(base),
      broadcastIp: intToIpv4(bcast),
      prefix,
      startInt: base,
      endInt: bcast,
      hostCount: 2,
    };
  }

  return {
    networkIp: intToIpv4(base),
    broadcastIp: intToIpv4(bcast),
    prefix,
    startInt: (base + 1) >>> 0,
    endInt: (bcast - 1) >>> 0,
    hostCount: Math.max(0, bcast - base - 1),
  };
}

export function ipInCidr(ip: string, cidr: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const parsed = parseCidr(cidr);
  if (!parsed) return false;
  const val = ipv4ToInt(ip);
  const net = ipv4ToInt(parsed.networkIp);
  const bcast = ipv4ToInt(parsed.broadcastIp);
  return val >= net && val <= bcast;
}

/**
 * Expand a CIDR block, IP range (192.168.1.10-192.168.1.50 or 192.168.1.10-50),
 * or comma/newline separated IP list into concrete IPv4 targets.
 * Caps expansion at maxHosts (default 1024) for safety on /16 or /20 virtual nets.
 */
export function expandTargets(input: string, maxHosts = 1024): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  const add = (ip: string) => {
    if (results.length >= maxHosts) return;
    if (!seen.has(ip)) {
      seen.add(ip);
      results.push(ip);
    }
  };

  const tokens = input
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (results.length >= maxHosts) break;

    if (token.includes('/')) {
      const parsed = parseCidr(token);
      if (parsed) {
        const limit = Math.min(parsed.endInt, parsed.startInt + (maxHosts - results.length) - 1);
        for (let cur = parsed.startInt; cur <= limit; cur++) {
          add(intToIpv4(cur >>> 0));
        }
        continue;
      }
    }

    // Range like 192.168.1.10-192.168.1.50 or 192.168.1.10-50
    if (token.includes('-')) {
      const [left, right] = token.split('-').map((s) => s.trim());
      if (isValidIpv4(left)) {
        let endIp = right;
        if (/^\d{1,3}$/.test(right)) {
          const octets = left.split('.');
          octets[3] = right;
          endIp = octets.join('.');
        }
        if (isValidIpv4(endIp)) {
          const s = ipv4ToInt(left);
          const e = ipv4ToInt(endIp);
          if (e >= s) {
            const limit = Math.min(e, s + (maxHosts - results.length) - 1);
            for (let cur = s; cur <= limit; cur++) {
              add(intToIpv4(cur >>> 0));
            }
            continue;
          }
        }
      }
    }

    // Single IP or hostname
    if (isValidIpv4(token) || isValidIpv6(token) || /^[a-zA-Z0-9][a-zA-Z0-9.-]{1,253}$/.test(token)) {
      add(token);
    }
  }

  return results;
}

/**
 * For large subnets like /20 or /16 (e.g. Hyper-V/WSL 172.29.112.0/20),
 * narrow automatic active sweeps around the host's /24 unless user requests wider.
 */
/** Most addresses one sweep will probe. Larger ranges are cut and the user is told. */
export const SCAN_ADDRESS_LIMIT = 4096;

/** Adapter subnets up to this size are swept whole; larger ones are narrowed to the /24 around this PC. */
export const ADAPTER_SWEEP_MIN_PREFIX = 22;

export function smartScanCidr(interfaceIp: string, cidr: string): string {
  const parsed = parseCidr(cidr);
  if (!parsed) return cidr;
  if (parsed.prefix >= ADAPTER_SWEEP_MIN_PREFIX) return cidr; // /22 (1,022 hosts) or smaller is swept directly
  if (isValidIpv4(interfaceIp)) {
    const parts = interfaceIp.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  return `${parsed.networkIp.split('.').slice(0, 3).join('.')}.0/24`;
}

import type { DeviceClass, PortServiceInfo } from './types';

/**
 * Built-in IEEE MAC OUI Vendor Prefix Registry (expanded real-world prefixes)
 * + Multi-signal Device Class Fingerprinter (MAC OUI + Ports + mDNS + SSDP + NetBIOS + TTL).
 */
const OUI_MAP: Record<string, string> = {
  // Apple
  '00:03:93': 'Apple',
  '00:0A:95': 'Apple',
  '00:1B:63': 'Apple',
  '00:1E:C2': 'Apple',
  '00:25:00': 'Apple',
  '00:26:BB': 'Apple',
  '04:0C:CE': 'Apple',
  '10:DD:B1': 'Apple',
  '14:10:9F': 'Apple',
  '18:AF:61': 'Apple',
  '20:C9:D0': 'Apple',
  '28:CF:E9': 'Apple',
  '34:36:3B': 'Apple',
  '3C:15:C2': 'Apple',
  '40:A6:D9': 'Apple',
  '48:A1:95': 'Apple',
  '50:EA:D6': 'Apple',
  '54:26:96': 'Apple',
  '58:55:CA': 'Apple',
  '60:03:08': 'Apple',
  '64:A3:CB': 'Apple',
  '68:5B:35': 'Apple',
  '70:56:81': 'Apple',
  '78:31:C1': 'Apple',
  '7C:D1:C3': 'Apple',
  '80:E6:50': 'Apple',
  '84:38:35': 'Apple',
  '88:66:A5': 'Apple',
  '8C:85:90': 'Apple',
  '90:72:40': 'Apple',
  '98:01:A7': 'Apple',
  '9C:20:7B': 'Apple',
  'A4:5E:60': 'Apple',
  'A4:83:E7': 'Apple',
  'AC:BC:32': 'Apple',
  'B0:34:95': 'Apple',
  'B8:E8:56': 'Apple',
  'BC:52:B7': 'Apple',
  'C0:CE:CD': 'Apple',
  'C8:2A:14': 'Apple',
  'CC:29:F5': 'Apple',
  'D0:23:DB': 'Apple',
  'D4:61:9D': 'Apple',
  'DC:2B:2A': 'Apple',
  'E0:AC:CB': 'Apple',
  'E4:CE:8F': 'Apple',
  'EC:35:86': 'Apple',
  'F0:18:98': 'Apple',
  'F4:5C:89': 'Apple',
  'F8:1E:DF': 'Apple',
  'FC:25:3F': 'Apple',
  'AC:E2:D3': 'Apple / HP',
  // Intel
  '00:02:B3': 'Intel',
  '00:13:02': 'Intel',
  '00:15:17': 'Intel',
  '00:1B:21': 'Intel',
  '00:1E:67': 'Intel',
  '00:21:5C': 'Intel',
  '00:24:D7': 'Intel',
  '00:27:10': 'Intel',
  '18:56:80': 'Intel',
  '2C:33:58': 'Intel',
  '34:02:86': 'Intel',
  '3C:A9:F4': 'Intel',
  '48:51:B7': 'Intel',
  '5C:51:4F': 'Intel',
  '68:05:CA': 'Intel',
  '7C:7A:91': 'Intel',
  '80:86:F2': 'Intel',
  '8C:8D:28': 'Intel',
  '94:65:9C': 'Intel',
  'A0:36:9F': 'Intel',
  'A0:36:BC': 'ASUSTek',
  'A4:C4:94': 'Intel',
  'B4:6B:FC': 'Intel',
  'C8:5B:76': 'Intel',
  'D4:3D:7E': 'Micro-Star',
  'DC:53:60': 'Intel',
  'E4:B3:18': 'Intel',
  'F4:8C:50': 'Intel',
  // ASUS / Routers
  '00:11:2F': 'ASUS',
  '00:1D:60': 'ASUS',
  '04:92:26': 'ASUS',
  '08:60:6E': 'ASUS',
  '10:BF:48': 'ASUS',
  '1C:87:2C': 'ASUS',
  '2C:56:DC': 'ASUS',
  '30:85:A9': 'ASUS',
  '38:D5:47': 'ASUS',
  '40:16:7E': 'ASUS',
  '50:46:5D': 'ASUS',
  '54:04:A6': 'ASUS',
  '60:45:CB': 'ASUS',
  '60:CF:84': 'ASUS',
  '70:8B:CD': 'ASUS',
  '74:D0:2B': 'ASUS',
  '88:D7:F6': 'ASUS',
  'AC:22:0B': 'ASUS',
  'AC:9E:17': 'ASUS',
  'B0:6E:BF': 'ASUS',
  'BC:EE:7B': 'ASUS',
  'C8:60:00': 'ASUS',
  'D8:50:E6': 'ASUS',
  'E0:3F:49': 'ASUS',
  'F0:79:59': 'ASUS',
  'F4:6D:04': 'ASUS',
  'FC:34:97': 'ASUS',
  '58:10:31': 'ASUS / Hon Hai',
  // Ubiquiti / UniFi
  '00:15:6D': 'Ubiquiti',
  '00:27:22': 'Ubiquiti',
  '04:18:D6': 'Ubiquiti',
  '18:E8:29': 'Ubiquiti',
  '24:5A:4C': 'Ubiquiti',
  '24:A4:3C': 'Ubiquiti',
  '44:D9:E7': 'Ubiquiti',
  '68:72:51': 'Ubiquiti',
  '68:D7:9A': 'Ubiquiti',
  '70:A7:41': 'Ubiquiti',
  '74:83:C2': 'Ubiquiti',
  '74:AC:B9': 'Ubiquiti',
  '78:45:58': 'Ubiquiti',
  '78:8A:20': 'Ubiquiti',
  '80:2A:A8': 'Ubiquiti',
  '9C:05:D6': 'Ubiquiti',
  'B4:FB:E4': 'Ubiquiti',
  'D0:21:F9': 'Ubiquiti',
  'DC:9F:DB': 'Ubiquiti',
  'E0:63:DA': 'Ubiquiti',
  'F0:9F:C2': 'Ubiquiti',
  'FC:EC:DA': 'Ubiquiti',
  // Cisco / Meraki / Aruba / MikroTik / Netgear / TP-Link
  '00:0C:29': 'VMware',
  '00:50:56': 'VMware',
  '00:05:69': 'VMware',
  '00:15:5D': 'Microsoft Hyper-V',
  '00:03:FF': 'Microsoft',
  '28:18:78': 'Microsoft',
  '00:1C:42': 'Parallels',
  '08:00:27': 'Oracle VirtualBox',
  '52:54:00': 'QEMU / KVM',
  'BC:24:11': 'Proxmox',
  '00:16:3E': 'Xen Virtual',
  '00:1A:1E': 'Aruba Networks',
  '00:24:6C': 'Aruba Networks',
  '24:DE:C6': 'Aruba Networks',
  '00:18:0A': 'Cisco Meraki',
  '0C:8D:DB': 'Cisco Meraki',
  '88:15:44': 'Cisco Meraki',
  '00:0C:42': 'MikroTik',
  '4C:5E:0C': 'MikroTik',
  '64:D1:54': 'MikroTik',
  '74:4D:28': 'MikroTik',
  'B8:69:F4': 'MikroTik',
  'CC:2D:E0': 'MikroTik',
  'D4:CA:6D': 'MikroTik',
  'E4:8D:8C': 'MikroTik',
  '00:1F:33': 'Netgear',
  '20:4E:7F': 'Netgear',
  '28:C6:8E': 'Netgear',
  '6C:B0:CE': 'Netgear',
  '84:1B:5E': 'Netgear',
  'A0:21:B7': 'Netgear',
  'C0:3F:0E': 'Netgear',
  'E0:46:9A': 'Netgear',
  '14:CC:20': 'TP-Link',
  '1C:3B:F3': 'TP-Link',
  '30:B5:C2': 'TP-Link',
  '50:C7:BF': 'TP-Link',
  '60:32:B1': 'TP-Link',
  '70:4F:57': 'TP-Link',
  '98:DA:C4': 'TP-Link',
  'B0:BE:76': 'TP-Link',
  'C0:25:E9': 'TP-Link',
  'D8:07:B6': 'TP-Link',
  'E8:94:F6': 'TP-Link',
  'F4:F2:6D': 'TP-Link',
  // Dell / HP / Lenovo / Supermicro
  '00:14:22': 'Dell',
  '08:92:04': 'Dell',
  '14:18:77': 'Dell',
  '18:03:73': 'Dell',
  '24:6E:96': 'Dell',
  '34:17:EB': 'Dell',
  '44:A8:42': 'Dell',
  '54:9F:35': 'Dell',
  '74:86:7A': 'Dell',
  '84:7B:EB': 'Dell',
  'B0:83:FE': 'Dell',
  'B8:CA:3A': 'Dell',
  'C8:4B:D6': 'Dell',
  'D4:BE:D9': 'Dell',
  'E4:43:4B': 'Dell',
  'F0:1F:AF': 'Dell',
  '00:1B:78': 'Hewlett Packard',
  '00:25:B3': 'Hewlett Packard',
  '10:60:4B': 'Hewlett Packard',
  '2C:44:FD': 'Hewlett Packard',
  '3C:D9:2B': 'Hewlett Packard',
  '6C:3B:E5': 'Hewlett Packard',
  '9C:8E:99': 'Hewlett Packard',
  'D8:9D:67': 'Hewlett Packard',
  'EC:B1:D7': 'Hewlett Packard',
  '00:21:CC': 'Lenovo',
  '28:D2:44': 'Lenovo',
  '54:EE:75': 'Lenovo',
  '98:FA:9B': 'Lenovo',
  '00:25:90': 'Supermicro',
  '0C:C4:7A': 'Supermicro',
  'AC:1F:6B': 'Supermicro',
  '3C:EC:EF': 'Supermicro',
  // NAS / Raspberry Pi / SBC
  '00:11:32': 'Synology',
  '90:09:D0': 'Synology',
  '00:08:9B': 'QNAP',
  '24:5E:BE': 'QNAP',
  'B8:27:EB': 'Raspberry Pi',
  'DC:A6:32': 'Raspberry Pi',
  'E4:5F:01': 'Raspberry Pi',
  '28:CD:C1': 'Raspberry Pi',
  'D8:3A:DD': 'Raspberry Pi',
  '2C:CF:67': 'Raspberry Pi',
  // Smart Home / Media / IoT / Printers / Cameras
  '00:0E:58': 'Sonos',
  '34:7E:5C': 'Sonos',
  '48:A6:B8': 'Sonos',
  '54:2A:1B': 'Sonos',
  '5C:AA:FD': 'Sonos',
  '78:28:CA': 'Sonos',
  '94:9F:3E': 'Sonos',
  'B8:E9:37': 'Sonos',
  '00:17:88': 'Philips Hue',
  'EC:B5:FA': 'Philips Hue',
  '18:B4:30': 'Google Nest',
  '64:16:66': 'Google Nest',
  'D8:EB:46': 'Google',
  'F4:F5:D8': 'Google',
  '54:60:09': 'Google',
  '30:FD:38': 'Google',
  '48:D6:D5': 'Google',
  'AC:5A:FC': 'Google / Nest',
  '00:FC:8B': 'Amazon',
  '0C:47:C9': 'Amazon',
  '34:D2:70': 'Amazon',
  '40:B4:CD': 'Amazon',
  '44:65:0D': 'Amazon',
  '68:37:E9': 'Amazon',
  '74:C2:46': 'Amazon',
  '84:D6:D0': 'Amazon',
  'A0:02:DC': 'Amazon',
  'FC:65:DE': 'Amazon',
  '20:EF:BD': 'LG Electronics',
  '00:E0:91': 'LG Electronics',
  '64:99:5D': 'LG Electronics',
  '78:5D:C8': 'LG Electronics',
  'A8:23:FE': 'LG Electronics',
  '00:12:FB': 'Samsung',
  '00:26:37': 'Samsung',
  '18:3A:2D': 'Samsung',
  '34:23:BA': 'Samsung',
  '50:01:BB': 'Samsung',
  '78:47:1D': 'Samsung',
  '94:35:0A': 'Samsung',
  'BC:14:85': 'Samsung',
  'CC:07:AB': 'Samsung',
  '00:0D:4B': 'Roku',
  'B0:A7:37': 'Roku',
  'B8:3E:59': 'Roku',
  'CC:6D:A0': 'Roku',
  'D8:31:34': 'Roku',
  '24:0A:C4': 'Espressif (ESP32)',
  '30:AE:A4': 'Espressif (ESP32)',
  '3C:71:BF': 'Espressif (ESP32)',
  '84:CC:A8': 'Espressif (ESP32)',
  'A4:CF:12': 'Espressif (ESP32)',
  'C8:C9:A3': 'Espressif (ESP32)',
  'EC:FA:BC': 'Espressif (ESP32)',
  '00:80:77': 'Brother',
  '30:05:5C': 'Brother',
  '00:1B:A9': 'Brother',
  '00:00:48': 'Epson',
  '00:26:AB': 'Epson',
  '64:EB:8C': 'Epson',
  '00:1E:8F': 'Canon',
  '18:0C:AC': 'Canon',
  '28:57:BE': 'Hikvision',
  '44:19:B6': 'Hikvision',
  'C0:56:E3': 'Hikvision',
  '2C:AA:8E': 'Wyze',
  '7C:78:B2': 'Wyze',
  'D0:3F:27': 'Wyze',
  '64:67:72': 'Apple / Foxconn',
  'E0:08:BF': 'Smart IoT',
  'E0:09:CF': 'Smart IoT',
  '60:74:F4': 'Apple / Realtek',
  '00:E0:4C': 'Realtek',
  '52:54:AB': 'Realtek',
  '00:0F:B5': 'Netgear',
  '00:FF:18': 'Sophos Virtual',
};

export function lookupVendor(mac?: string): string | undefined {
  if (!mac) return undefined;
  const clean = mac.trim().toUpperCase().replace(/-/g, ':');
  const parts = clean.split(':');
  if (parts.length < 3) return undefined;
  const prefix = `${parts[0]}:${parts[1]}:${parts[2]}`;
  if (OUI_MAP[prefix]) return OUI_MAP[prefix];

  // Check IEEE Locally Administered Address bit (bit 1 of first octet) -> Randomized MAC (iOS/Android/Win11 privacy MAC!)
  const firstOctet = parseInt(parts[0], 16);
  if (!Number.isNaN(firstOctet) && (firstOctet & 0x02) !== 0) {
    return 'Randomized / Private MAC';
  }
  return undefined;
}

export function inferDeviceClass(signals: {
  ip: string;
  isGateway?: boolean;
  mac?: string;
  vendor?: string;
  hostname?: string;
  ports?: PortServiceInfo[];
  mdnsServices?: string[];
  ssdpText?: string;
  netbiosName?: string;
  responderTtl?: number | null;
  tailscaleOs?: string;
  isWan?: boolean;
}): { deviceClass: DeviceClass; osGuess?: string } {
  const vendor = (signals.vendor || '').toLowerCase();
  const host = (signals.hostname || '').toLowerCase();
  const ssdp = (signals.ssdpText || '').toLowerCase();
  const mdns = (signals.mdnsServices || []).join(' ').toLowerCase();
  const openPorts = new Set((signals.ports || []).filter((p) => p.open).map((p) => p.port));
  const ttl = signals.responderTtl ?? null;

  let osGuess: string | undefined;
  if (signals.tailscaleOs) {
    osGuess = signals.tailscaleOs;
  } else if (ttl !== null) {
    if (ttl > 100 && ttl <= 128) osGuess = 'Windows (TTL ~128)';
    else if (ttl > 32 && ttl <= 64) osGuess = 'Linux / Unix / macOS (TTL ~64)';
    else if (ttl > 200) osGuess = 'Network OS / Embedded (TTL ~255)';
  }

  if (signals.isGateway) return { deviceClass: 'router', osGuess: osGuess || 'Router / Gateway' };
  if (signals.tailscaleOs) {
    const tsOs = signals.tailscaleOs.toLowerCase();
    if (tsOs.includes('windows')) return { deviceClass: 'windows', osGuess: 'Windows (Tailscale)' };
    if (tsOs.includes('macos') || tsOs.includes('darwin')) return { deviceClass: 'apple', osGuess: 'macOS (Tailscale)' };
    if (tsOs.includes('ios') || tsOs.includes('android')) return { deviceClass: 'mobile', osGuess: `${signals.tailscaleOs} (Tailscale)` };
    if (tsOs.includes('linux')) return { deviceClass: 'linux', osGuess: 'Linux (Tailscale)' };
    return { deviceClass: 'vpn', osGuess: signals.tailscaleOs };
  }
  if (signals.isWan) return { deviceClass: 'cloud', osGuess: osGuess || 'Remote / WAN Endpoint' };

  if (vendor.includes('synology') || vendor.includes('qnap') || openPorts.has(5000) || openPorts.has(5001) || host.includes('nas')) {
    return { deviceClass: 'nas', osGuess: 'NAS Appliance' };
  }
  if (
    vendor.includes('brother') ||
    vendor.includes('epson') ||
    vendor.includes('canon') ||
    openPorts.has(9100) ||
    openPorts.has(631) ||
    mdns.includes('_ipp') ||
    mdns.includes('_printer')
  ) {
    return { deviceClass: 'printer', osGuess: 'Network Printer' };
  }
  if (vendor.includes('hikvision') || vendor.includes('wyze') || openPorts.has(554) || host.includes('cam')) {
    return { deviceClass: 'camera', osGuess: 'IP Camera / NVR' };
  }
  if (
    vendor.includes('ubiquiti') ||
    vendor.includes('mikrotik') ||
    vendor.includes('cisco') ||
    vendor.includes('aruba') ||
    vendor.includes('netgear') ||
    vendor.includes('tp-link') ||
    ssdp.includes('internetgateway') ||
    ssdp.includes('router')
  ) {
    return { deviceClass: host.includes('sw') || host.includes('ap') ? 'switch' : 'router', osGuess: osGuess || 'Network Infrastructure' };
  }
  if (
    vendor.includes('hyper-v') ||
    vendor.includes('vmware') ||
    vendor.includes('virtualbox') ||
    vendor.includes('qemu') ||
    vendor.includes('proxmox') ||
    vendor.includes('xen')
  ) {
    return { deviceClass: 'vm', osGuess: vendor.includes('hyper-v') ? 'Hyper-V / WSL VM' : 'Virtual Machine' };
  }
  if (
    vendor.includes('sonos') ||
    vendor.includes('roku') ||
    vendor.includes('lg ') ||
    mdns.includes('_googlecast') ||
    mdns.includes('_airplay') ||
    mdns.includes('_spotify') ||
    ssdp.includes('mediarenderer') ||
    ssdp.includes('tv')
  ) {
    return { deviceClass: 'media', osGuess: 'Smart TV / Media' };
  }
  if (
    vendor.includes('philips hue') ||
    vendor.includes('espressif') ||
    vendor.includes('nest') ||
    vendor.includes('smart iot') ||
    openPorts.has(1883) ||
    mdns.includes('_hap') ||
    mdns.includes('_homekit')
  ) {
    return { deviceClass: 'iot', osGuess: 'IoT / Embedded' };
  }
  if (
    openPorts.has(3389) ||
    openPorts.has(5985) ||
    openPorts.has(135) ||
    signals.netbiosName ||
    (ttl !== null && ttl > 100 && ttl <= 128)
  ) {
    const isServer = openPorts.has(389) || openPorts.has(53) || openPorts.has(1433) || host.includes('srv') || host.includes('dc');
    return { deviceClass: isServer ? 'server' : 'windows', osGuess: isServer ? 'Windows Server' : 'Windows' };
  }
  if (vendor.includes('apple') || mdns.includes('_companion-link') || mdns.includes('_apple-mobdev')) {
    if (host.includes('iphone') || host.includes('ipad') || openPorts.has(62078)) {
      return { deviceClass: 'mobile', osGuess: 'iOS / iPadOS' };
    }
    return { deviceClass: 'apple', osGuess: 'macOS / Apple' };
  }
  if (vendor.includes('randomized')) {
    return { deviceClass: 'mobile', osGuess: 'Mobile / Privacy-MAC Client' };
  }
  if (vendor.includes('raspberry pi') || openPorts.has(22)) {
    const isSrv = openPorts.has(80) || openPorts.has(443) || openPorts.has(5432) || openPorts.has(6379) || openPorts.has(3306);
    return { deviceClass: isSrv ? 'server' : 'linux', osGuess: vendor.includes('raspberry pi') ? 'Raspberry Pi / Linux' : 'Linux / Unix' };
  }
  if (vendor.includes('supermicro') || host.includes('esxi') || host.includes('pve') || host.includes('srv')) {
    return { deviceClass: 'server', osGuess: osGuess || 'Server' };
  }
  if (vendor.includes('dell') || vendor.includes('hewlett') || vendor.includes('lenovo') || vendor.includes('intel')) {
    return { deviceClass: 'windows', osGuess: osGuess || 'Workstation' };
  }
  if (vendor.includes('google') || vendor.includes('amazon') || vendor.includes('samsung')) {
    return { deviceClass: 'iot', osGuess: vendor };
  }

  return { deviceClass: 'unknown', osGuess };
}

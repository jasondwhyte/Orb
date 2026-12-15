import crypto from 'node:crypto';
import type {
  AppSettings,
  DiscoveryOptions,
  HostRecord,
  HostStats,
  NativeNeighborEntry,
  NetworkAdapterInfo,
  NetworkGroup,
  NetworkKind,
  NetworkSnapshot,
  ProbeConfig,
  SnapshotDiff,
} from '../../shared/types';
import {
  expandTargets,
  ipInCidr,
  ipv6Rank,
  isApipaIpv4,
  isTailscaleIp,
  isValidIpv4,
  parseCidr,
  SCAN_ADDRESS_LIMIT,
  smartScanCidr,
} from '../../shared/cidr';
import { homeRangeFor, isHostAway } from '../../shared/away';
import { inferDeviceClass, lookupVendor } from '../../shared/oui';
import { ValidationError } from '../../shared/validation';
import type { NativeBridge } from '../nativeBridge';
import type { OrbDatabase } from '../storage/database';
import type { AlertEngine } from '../monitoring/alerts';
import { discoverMdns } from './mdns';
import { discoverSsdp } from './ssdp';
import { probeNetbios, reverseDnsLookup } from './netbios';
import { PORT_PRESETS, scanHostPorts } from './ports';
import { discoverTailscalePeers, type TailscaleStatusSnapshot } from './tailscale';

const NETWORK_PALETTE = ['#22d3a7', '#38bdf8', '#a78bfa', '#f59e0b', '#fb7185', '#34d399', '#60a5fa', '#c084fc'];

export { SCAN_ADDRESS_LIMIT };

/** Addresses per engine call. Keeps each call well inside the bridge timeout and lets a sweep be stopped between chunks. */
export const SWEEP_CHUNK_SIZE = 256;

/** IPv6 addresses kept per device. Privacy addresses rotate, so older ones drop off the end. */
export const MAX_IPV6_PER_HOST = 6;

export interface ScanResult {
  foundCount: number;
  newCount: number;
  /** Set when only part of the network's range was swept. */
  limitedNote?: string;
  /** Set when the user stopped the sweep; what was found before that is kept. */
  cancelled?: boolean;
}

/** Drop keys whose value is undefined so a partial update never erases stored data. */
function definedOnly<T extends object>(patch: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

function usableIpv4(nic: NetworkAdapterInfo) {
  return nic.ipv4.find((a) => !isApipaIpv4(a.address) && a.address !== '127.0.0.1');
}

export function createInitialStats(): HostStats {
  return {
    sent: 0,
    received: 0,
    lost: 0,
    lossPct: 0,
    lastRttMs: null,
    minRttMs: null,
    avgRttMs: null,
    maxRttMs: null,
    p95RttMs: null,
    jitterMs: null,
    uptimePct: 100,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    lastSeenAt: null,
    firstSeenAt: Date.now(),
    lastResponderTtl: null,
  };
}

export function createDefaultProbe(settings: AppSettings, sourceIp?: string): ProbeConfig {
  return {
    mode: 'icmp',
    intervalMs: settings.defaultProbeIntervalMs,
    timeoutMs: settings.defaultTimeoutMs,
    payloadSize: settings.defaultPayloadSize,
    ttl: settings.defaultTtl,
    dontFragment: settings.defaultDontFragment,
    sourceIp,
  };
}

/** An adapter signature no real adapter list produces, so the next adapter read syncs the networks again. */
const RETRY_SYNC = '\u0000retry';

export class ObservatoryManager {
  private native: NativeBridge;
  private db: OrbDatabase;
  private alerts: AlertEngine;
  private settings: AppSettings;

  private adapters: NetworkAdapterInfo[] = [];
  private adapterHistory = new Map<string, { tx: number[]; rx: number[] }>();
  private networks = new Map<string, NetworkGroup>();
  private hosts = new Map<string, HostRecord>();
  private snapshots: NetworkSnapshot[] = [];
  private tailscaleAvailable = false;
  private tailscaleError: string | undefined;
  private autoScanTimers = new Map<string, NodeJS.Timeout>();
  private nicPollTimer: NodeJS.Timeout | null = null;
  private arpReconcileTimer: NodeJS.Timeout | null = null;
  private adapterSignature = '';
  /** True once the engine has answered an adapter read; an empty signature alone can't tell "not read yet" from "no usable adapter". */
  private adaptersRead = false;
  private initialized = false;
  /**
   * The first adapter read and network sync of this run, while it is under way. The window is open by then, so
   * a sweep can be asked for before it is done; it waits here, or it would use the addresses saved last time.
   */
  private startupSync: Promise<void> | null = null;
  private syncing = false;
  /** Adapter networks changed in memory whose save has not gone through yet. */
  private unsavedNetworks = new Set<string>();
  /** Devices moved to a new source address in memory whose save has not gone through yet. */
  private unsavedHosts = new Set<string>();
  private limitWarned = new Set<string>();
  private cancelRequested = new Set<string>();
  private deepScans = new Map<string, Promise<HostRecord | null>>();

  private onStateMutated: (reason: string) => void;
  private onScanProgress: (network: NetworkGroup) => void;

  constructor(
    native: NativeBridge,
    db: OrbDatabase,
    alerts: AlertEngine,
    onStateMutated: (reason: string) => void,
    onScanProgress: (network: NetworkGroup) => void,
  ) {
    this.native = native;
    this.db = db;
    this.alerts = alerts;
    this.settings = db.loadSettings();
    this.onStateMutated = onStateMutated;
    this.onScanProgress = onScanProgress;

    for (const net of db.loadNetworks()) {
      this.networks.set(net.id, { ...net, scanStatus: 'idle', scanProgress: 0 });
    }
    for (const h of db.loadHosts()) {
      this.hosts.set(h.id, h);
    }
    this.snapshots = db.loadSnapshots();
  }

  public getSettings(): AppSettings {
    return this.settings;
  }

  public updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...partial,
      discoveryDefaults: {
        ...this.settings.discoveryDefaults,
        ...(partial.discoveryDefaults || {}),
      },
    };
    this.db.saveSettings(this.settings);
    this.onStateMutated('settings');
    return this.settings;
  }

  public getAdapters(): NetworkAdapterInfo[] {
    return this.adapters;
  }

  public getNetworks(): NetworkGroup[] {
    return Array.from(this.networks.values());
  }

  public getHosts(): HostRecord[] {
    return Array.from(this.hosts.values());
  }

  public getHost(id: string): HostRecord | undefined {
    return this.hosts.get(id);
  }

  public getSnapshots(): NetworkSnapshot[] {
    return this.snapshots;
  }

  public isTailscaleAvailable(): boolean {
    return this.tailscaleAvailable;
  }

  public getTailscaleError(): string | undefined {
    return this.tailscaleError;
  }

  public async initialize(): Promise<void> {
    // Tailscale is asked while the engine does its first read, instead of after it: both can be slow at launch.
    const tailscale = discoverTailscalePeers();
    const firstSync = (async () => {
      await this.refreshAdapters(true);
      await this.syncSystemNetworks(tailscale);
    })();
    // Whether or not it worked: a sweep only has to wait until the adapters have been looked at.
    this.startupSync = firstSync.catch(() => undefined);
    await firstSync;
    this.initialized = true;

    // Poll Windows NIC TX/RX counters every 2 seconds
    this.nicPollTimer = setInterval(() => {
      void this.refreshAdapters(false);
    }, 2000);

    // Follow DHCP changes from the Windows ARP cache once a minute. This only reads a table the
    // OS already keeps; it sends no traffic.
    this.arpReconcileTimer = setInterval(() => {
      void this.reconcileFromArpCache();
      void this.attachIpv6Neighbors();
    }, 60_000);

    // Schedule periodic auto-scans for configured networks
    this.rebuildAutoScanTimers();

    // Initial lightweight discovery pass on startup if enabled
    if (this.settings.autoDiscoverOnStartup) {
      setTimeout(() => {
        void this.runStartupDiscovery();
      }, 600);
    }
  }

  public stop(): void {
    if (this.nicPollTimer) {
      clearInterval(this.nicPollTimer);
      this.nicPollTimer = null;
    }
    if (this.arpReconcileTimer) {
      clearInterval(this.arpReconcileTimer);
      this.arpReconcileTimer = null;
    }
    for (const t of this.autoScanTimers.values()) clearInterval(t);
    this.autoScanTimers.clear();
  }

  public async refreshAdapters(silent = false): Promise<NetworkAdapterInfo[]> {
    try {
      const prevStatus = new Map(this.adapters.map((a) => [a.id, a.status]));
      const fresh = await this.native.getInterfaces();

      for (const nic of fresh) {
        const hist = this.adapterHistory.get(nic.id) || { tx: [], rx: [] };
        hist.tx.push(nic.txBps);
        hist.rx.push(nic.rxBps);
        if (hist.tx.length > 36) hist.tx.shift();
        if (hist.rx.length > 36) hist.rx.shift();
        this.adapterHistory.set(nic.id, hist);
        nic.txHistory = [...hist.tx];
        nic.rxHistory = [...hist.rx];

        if (!silent && prevStatus.has(nic.id) && prevStatus.get(nic.id) !== nic.status) {
          this.alerts.emitEvent({
            severity: nic.status === 'Up' ? 'recovery' : 'warning',
            kind: 'nic_changed',
            title: `Adapter "${nic.name}" is now ${nic.status}`,
            detail: `${nic.description} changed state from ${prevStatus.get(nic.id)} to ${nic.status}`,
            notifyWindows: true,
          });
        }
      }

      this.adapters = fresh;

      // Pick up networks that appear while Orb is running (Wi-Fi join, VPN connect, dock).
      const signature = fresh
        .filter((n) => n.status === 'Up' && usableIpv4(n))
        // The PC's own address and gateway count too: a new DHCP lease inside the same subnet changes neither
        // the adapter nor its range, and the network must still learn the address it now probes from.
        .map((n) => `${n.id}=${usableIpv4(n)!.cidr}@${usableIpv4(n)!.address}>${n.gateways[0] ?? ''}`)
        .sort()
        .join('|');
      const firstRead = !this.adaptersRead;
      this.adaptersRead = true;
      if (signature !== this.adapterSignature || firstRead) {
        // A change that lands while a sync is running is left unrecorded, so the next read (two seconds on)
        // sees it again and syncs: recording it here would lose it until the adapters changed once more.
        if (!(this.initialized && this.syncing)) {
          this.adapterSignature = signature;
          // initialize() syncs after its own first read, so only later reads trigger a sync here.
          if (this.initialized) {
            // Nothing awaits this sync, so a failure is caught here; forgetting the signature makes the next
            // read (two seconds on) try again instead of leaving the networks as they were.
            void this.syncSystemNetworks().catch(() => {
              this.adapterSignature = RETRY_SYNC;
            });
          }
        }
      }
      return fresh;
    } catch {
      return this.adapters;
    }
  }

  private async syncSystemNetworks(tailscale?: Promise<TailscaleStatusSnapshot>): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      await this.syncSystemNetworksInner(tailscale);
    } finally {
      this.syncing = false;
    }
  }

  private async syncSystemNetworksInner(tailscale?: Promise<TailscaleStatusSnapshot>): Promise<void> {
    const tsSnap = await (tailscale ?? discoverTailscalePeers());
    this.tailscaleAvailable = tsSnap.available;
    this.tailscaleError = tsSnap.error;

    // 1. Ensure active physical/virtual Windows subnets exist
    let colorIdx = 0;
    for (const nic of this.adapters) {
      if (nic.status !== 'Up') continue;
      const v4 = usableIpv4(nic);
      if (!v4) continue;

      const isTs = nic.name.toLowerCase().includes('tailscale') || isTailscaleIp(v4.address);
      const isVirtual =
        nic.name.toLowerCase().includes('vethernet') ||
        nic.description.toLowerCase().includes('hyper-v') ||
        nic.description.toLowerCase().includes('wsl') ||
        nic.description.toLowerCase().includes('vmware') ||
        nic.description.toLowerCase().includes('virtualbox');

      const kind: NetworkKind = isTs ? 'vpn' : isVirtual ? 'virtual' : 'local';
      const id = isTs ? 'net-tailscale' : `net-nic-${nic.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;

      if (!this.networks.has(id)) {
        const net: NetworkGroup = {
          id,
          name: isTs
            ? tsSnap.tailnetName
              ? `Tailscale (${tsSnap.tailnetName})`
              : 'Tailscale Mesh'
            : nic.name.length > 26
              ? nic.name.replace('vEthernet (WSL (Hyper-V firewall))', 'WSL / Hyper-V')
              : nic.name,
          kind,
          cidr: isTs ? '100.64.0.0/10' : v4.cidr,
          color: isTs ? '#a78bfa' : isVirtual ? '#38bdf8' : NETWORK_PALETTE[colorIdx++ % NETWORK_PALETTE.length],
          interfaceId: nic.id,
          interfaceName: nic.name,
          sourceIp: v4.address,
          gatewayIp: nic.gateways[0],
          broadcastIp: v4.broadcastAddress,
          enabled: true,
          // Active sweeps are opt-in: users enable periodic scans per network in Discovery Lab.
          autoScanMinutes: 0,
          scanStatus: 'idle',
          scanProgress: 0,
          isSystemManaged: true,
        };
        this.networks.set(id, net);
        this.db.saveNetwork(net);
      } else {
        // Keep dynamic interface IP / gateway fresh (and upgrade default Tailscale label once tailnet is known)
        const existing = this.networks.get(id)!;
        let changed = false;
        // Hand-added devices saved before Orb recorded where they were added: judged once, against the range
        // the network had when Orb last ran, before it follows the adapter anywhere else.
        for (const h of this.hosts.values()) {
          if (h.networkId === id && this.noteHomeRange(h, existing)) this.unsavedHosts.add(h.id);
        }
        if (isTs && tsSnap.tailnetName && existing.name === 'Tailscale Mesh') {
          existing.name = `Tailscale (${tsSnap.tailnetName})`;
          changed = true;
        }
        if (existing.sourceIp !== v4.address) {
          // This PC got a new address on the adapter (a new DHCP lease, another Wi-Fi). Devices found on the
          // network probe from the network's address, so they move with it: probing from an address this PC no
          // longer has fails every time, and every device on the network would read as offline.
          const previous = existing.sourceIp;
          existing.sourceIp = v4.address;
          if (previous) {
            for (const h of this.hosts.values()) {
              if (h.networkId === id && h.probe.sourceIp === previous) {
                h.probe = { ...h.probe, sourceIp: v4.address };
                // Probing uses the record in memory, so every device moves to the new address whether or not it
                // can be saved right now. The saves are made, and repeated until they go through, further down.
                this.unsavedHosts.add(h.id);
              }
            }
          }
          changed = true;
        }
        // The adapter's range moves with it too (another Wi-Fi, a Hyper-V switch renumbered at reboot), or sweeps
        // would keep covering the range it left. Tailscale's range is fixed.
        if (!isTs && existing.cidr !== v4.cidr) {
          existing.cidr = v4.cidr;
          this.limitWarned.delete(id);
          changed = true;
        }
        const nextGw = nic.gateways[0] || existing.gatewayIp;
        if (existing.gatewayIp !== nextGw) {
          existing.gatewayIp = nextGw;
          changed = true;
        }
        if (existing.broadcastIp !== v4.broadcastAddress) {
          existing.broadcastIp = v4.broadcastAddress;
          changed = true;
        }
        if (existing.interfaceName !== nic.name) {
          existing.interfaceName = nic.name;
          changed = true;
        }
        // Marked before the saves, so one that fails is repeated by the retry of this sync: by then the record in
        // memory already matches the adapter and would not count as changed.
        if (changed) this.unsavedNetworks.add(id);
        if (this.unsavedNetworks.has(id) || this.unsavedHosts.size > 0) {
          // Devices first, and the network only once all of its devices are saved. The network's saved address is
          // what a later launch compares the adapter with: while it still shows the old one, a launch after a
          // failed save sees the change again and moves the devices that were left behind.
          let devicesSaved = true;
          for (const hostId of Array.from(this.unsavedHosts)) {
            const host = this.hosts.get(hostId);
            if (host && host.networkId !== id) continue;
            try {
              if (host) this.db.saveHost(host);
              this.unsavedHosts.delete(hostId);
            } catch {
              devicesSaved = false;
            }
          }
          if (devicesSaved && this.unsavedNetworks.has(id)) {
            this.db.saveNetwork(existing);
            this.unsavedNetworks.delete(id);
          }
        }
      }
    }

    // 2. Ensure WAN / Internet Uplinks anchor group exists
    if (!this.networks.has('net-wan')) {
      const wan: NetworkGroup = {
        id: 'net-wan',
        name: 'WAN & Uplinks',
        kind: 'wan',
        cidr: 'Internet / Multi-Probe',
        color: '#818cf8',
        enabled: true,
        autoScanMinutes: 0,
        scanStatus: 'idle',
        scanProgress: 0,
        isSystemManaged: true,
      };
      this.networks.set(wan.id, wan);
      this.db.saveNetwork(wan);

      // Seed high-signal multi-protocol WAN monitors
      const wanSeeds: Array<{ ip: string; alias: string; hostname: string; probe: Partial<ProbeConfig>; vendor: string }> = [
        {
          ip: '1.1.1.1',
          alias: 'Cloudflare Edge',
          hostname: 'one.one.one.one',
          probe: { mode: 'icmp', intervalMs: 2000 },
          vendor: 'Cloudflare',
        },
        {
          ip: '8.8.8.8',
          alias: 'Google Public DNS',
          hostname: 'dns.google',
          probe: { mode: 'dns', intervalMs: 4000, dnsQueryDomain: 'google.com', dnsRecordType: 'A' },
          vendor: 'Google',
        },
        { ip: '9.9.9.9', alias: 'Quad9 Security', hostname: 'dns9.quad9.net', probe: { mode: 'icmp', intervalMs: 3000 }, vendor: 'Quad9' },
        {
          ip: 'github.com',
          alias: 'GitHub HTTPS',
          hostname: 'github.com',
          probe: { mode: 'http', intervalMs: 5000, httpUrl: 'https://github.com', httpExpectedStatus: 200 },
          vendor: 'GitHub',
        },
      ];

      for (const seed of wanSeeds) {
        this.upsertHost(wan.id, seed.ip, {
          alias: seed.alias,
          hostname: seed.hostname,
          vendor: seed.vendor,
          deviceClass: 'cloud',
          trusted: true,
          pinned: seed.ip === '1.1.1.1',
          discoveredBy: ['manual'],
          probe: { ...createDefaultProbe(this.settings), ...seed.probe },
        });
      }
    }

    // 3. Seed instant passive Windows ARP table entries & Tailscale peers right away (0ms wait!)
    await this.seedFromArpAndTailscale(tsSnap);
    if (this.initialized) this.rebuildAutoScanTimers();
    this.onStateMutated('networks');

    // A save that failed above must not be left for the device's next probe: a device with monitoring off has
    // none. Forgetting the adapter signature has the next adapter read run this sync again.
    if (this.unsavedHosts.size > 0 || this.unsavedNetworks.size > 0) this.adapterSignature = RETRY_SYNC;
  }

  /** The address and range a network's adapter reports right now, when it is up and has one. */
  private liveAdapterAddress(net: NetworkGroup): { address: string; cidr: string } | undefined {
    if (!net.interfaceId || (net.kind !== 'local' && net.kind !== 'virtual')) return undefined;
    const nic = this.adapters.find((a) => a.id === net.interfaceId);
    return nic && nic.status === 'Up' ? usableIpv4(nic) : undefined;
  }

  /**
   * A device left behind on a range its network's adapter is no longer on (see isHostAway in shared/away).
   * Judged against the range the adapter reports right now: the network record only catches up once a sync
   * has finished, and that can wait several seconds on the Tailscale CLI.
   */
  public isHostAway(host: HostRecord, net: NetworkGroup | undefined): boolean {
    if (!net) return false;
    const live = this.liveAdapterAddress(net);
    return isHostAway(host, live && live.cidr !== net.cidr ? { ...net, cidr: live.cidr } : net);
  }

  /**
   * True from the moment an adapter reports another address or range until the sync has moved its network, and
   * the source address its devices probe from, to match. Probes sent in between leave from an address this PC
   * no longer has and fail, so the scheduler holds the network's devices until the sync is through.
   */
  public isNetworkCatchingUp(net: NetworkGroup): boolean {
    const live = this.liveAdapterAddress(net);
    return Boolean(live && (live.cidr !== net.cidr || live.address !== net.sourceIp));
  }

  /** Records, once, whether a hand-added device was added inside its network's adapter range. True if it did. */
  private noteHomeRange(host: HostRecord, net: NetworkGroup | undefined): boolean {
    if (host.homeRange !== undefined || !host.discoveredBy.includes('manual')) return false;
    host.homeRange = homeRangeFor(host.ip, net);
    return true;
  }

  /**
   * False when the network is tied to a Windows adapter that is currently down or gone, so the
   * scheduler can stop probing (and alerting on) hosts that cannot possibly answer.
   */
  public isNetworkReachable(net: NetworkGroup): boolean {
    if (!net.interfaceId || this.adapters.length === 0) return true;
    const nic = this.adapters.find((a) => a.id === net.interfaceId);
    // Up with no address yet (DHCP still pending on a Wi-Fi just joined, a captive portal) reaches nothing either.
    return Boolean(nic && nic.status === 'Up' && usableIpv4(nic));
  }

  private async seedFromArpAndTailscale(tsSnap?: Awaited<ReturnType<typeof discoverTailscalePeers>>): Promise<void> {
    try {
      const arpRows = await this.native.getArpTable();
      const unique = ObservatoryManager.uniqueMacs(arpRows);
      const conflicting = ObservatoryManager.conflictingIps(arpRows);
      for (const row of arpRows) {
        if (conflicting.has(row.ip)) continue;
        const net = this.findNetworkForIp(row.ip);
        if (!net) continue;
        const isGw = net.gatewayIp === row.ip;
        const vendor = lookupVendor(row.mac);
        const cls = inferDeviceClass({ ip: row.ip, isGateway: isGw, mac: row.mac, vendor });
        this.upsertHost(
          net.id,
          row.ip,
          {
            mac: row.mac,
            vendor,
            deviceClass: cls.deviceClass,
            osGuess: cls.osGuess,
            alias: isGw ? `${net.name} Gateway` : undefined,
            trusted: isGw,
            pinned: isGw,
            discoveredBy: ['arp'],
          },
          { matchByMac: unique.has(row.mac.toUpperCase()) },
        );
      }
    } catch {
      // ignore
    }

    const ts = tsSnap || (await discoverTailscalePeers());
    if (ts.available && ts.peers.length > 0 && this.networks.has('net-tailscale')) {
      for (const peer of ts.peers) {
        const cls = inferDeviceClass({ ip: peer.ipv4, tailscaleOs: peer.os, hostname: peer.hostname });
        this.upsertHost('net-tailscale', peer.ipv4, {
          hostname: peer.dnsName || peer.hostname,
          alias: peer.hostname,
          vendor: 'Tailscale Mesh',
          deviceClass: cls.deviceClass,
          osGuess: cls.osGuess,
          trusted: true,
          discoveredBy: ['tailscale'],
          tailscaleInfo: {
            dnsName: peer.dnsName,
            os: peer.os,
            online: peer.online,
            relay: peer.relay,
            direct: peer.direct,
            exitNode: peer.exitNode,
            tailscaleIps: peer.tailscaleIps,
          },
        });
      }
    }
  }

  private async runStartupDiscovery(): Promise<void> {
    const localNets = Array.from(this.networks.values()).filter((n) => n.enabled && n.kind === 'local');
    for (const net of localNets.slice(0, 2)) {
      await this.scanNetwork(net.id, {
        ...this.settings.discoveryDefaults,
        profile: 'standard',
      });
    }
  }

  /** Move known devices whose IP changed, using only the OS's ARP cache. Never creates hosts. */
  public async reconcileFromArpCache(): Promise<number> {
    let rows: Awaited<ReturnType<NativeBridge['getArpTable']>>;
    try {
      rows = await this.native.getArpTable();
    } catch {
      return 0;
    }
    const unique = ObservatoryManager.uniqueMacs(rows);
    const conflicting = ObservatoryManager.conflictingIps(rows);
    let moved = 0;
    for (const row of rows) {
      const mac = row.mac.toUpperCase();
      if (!unique.has(mac) || conflicting.has(row.ip)) continue;
      const net = this.findNetworkForIp(row.ip);
      if (!net) continue;
      const known = this.findHost(net.id, row.ip, mac, true);
      if (!known || known.mac?.toUpperCase() !== mac) continue;
      // Already right, unless the record was parked and its device is back at its own address.
      if (known.ip === row.ip && !known.stale) continue;
      this.upsertHost(net.id, row.ip, { mac }, { matchByMac: true });
      moved++;
    }
    if (moved > 0) this.onStateMutated('hosts');
    return moved;
  }

  /**
   * Record each device's IPv6 addresses from the Windows neighbour cache, matched by MAC. Passive: sends nothing.
   * A MAC shared by several records (Wi-Fi extender, proxy ARP) can't say whose address it is, so it is skipped.
   */
  public async attachIpv6Neighbors(): Promise<number> {
    let rows: NativeNeighborEntry[];
    try {
      rows = await this.native.neighbors({ family: 6 });
    } catch {
      return 0; // older engine without the command, or engine offline
    }

    const seenByMac = new Map<string, Set<string>>();
    for (const r of rows) {
      if (r.family !== 6 || !r.mac || r.state === 'unreachable' || r.state === 'incomplete') continue;
      const mac = r.mac.toUpperCase();
      if (mac.startsWith('33:33:')) continue; // IPv6 multicast MAC
      const ip = r.ip.toLowerCase();
      if (ipv6Rank(ip) < 0) continue;
      if (!seenByMac.has(mac)) seenByMac.set(mac, new Set());
      seenByMac.get(mac)!.add(ip);
    }
    if (seenByMac.size === 0) return 0;

    const hostsByMac = new Map<string, HostRecord[]>();
    for (const h of this.hosts.values()) {
      if (!h.mac || h.stale) continue;
      const kind = this.networks.get(h.networkId)?.kind;
      if (kind !== 'local' && kind !== 'virtual') continue;
      const mac = h.mac.toUpperCase();
      if (!hostsByMac.has(mac)) hostsByMac.set(mac, []);
      hostsByMac.get(mac)!.push(h);
    }

    let updated = 0;
    for (const [mac, current] of seenByMac) {
      const owners = hostsByMac.get(mac);
      if (!owners || owners.length !== 1) continue;
      const host = owners[0];
      const byRank = (a: string, b: string) => ipv6Rank(a) - ipv6Rank(b) || a.localeCompare(b);
      const fresh = Array.from(current).sort(byRank);
      const older = (host.ipv6Addresses ?? []).filter((ip) => !current.has(ip));
      const next = [...fresh, ...older].slice(0, MAX_IPV6_PER_HOST);
      const prev = host.ipv6Addresses ?? [];
      if (next.length === prev.length && next.every((ip, i) => ip === prev[i])) continue;
      host.ipv6Addresses = next;
      this.db.saveHost(host);
      updated++;
    }
    if (updated > 0) this.onStateMutated('hosts');
    return updated;
  }

  public findNetworkForIp(ip: string): NetworkGroup | undefined {
    for (const net of this.networks.values()) {
      if (net.kind === 'wan') continue;
      if (net.cidr.includes('/') && ipInCidr(ip, net.cidr)) return net;
    }
    return undefined;
  }

  public addNetwork(input: {
    name: string;
    kind: NetworkKind;
    cidr: string;
    color?: string;
    sourceIp?: string;
    autoScanMinutes?: number;
    customTargets?: string[];
  }): NetworkGroup {
    const id = `net-${crypto.randomUUID().slice(0, 8)}`;
    const color = input.color || NETWORK_PALETTE[this.networks.size % NETWORK_PALETTE.length];
    const net: NetworkGroup = {
      id,
      name: input.name.trim(),
      kind: input.kind,
      cidr: input.cidr.trim(),
      color,
      sourceIp: input.sourceIp || undefined,
      enabled: true,
      autoScanMinutes: input.autoScanMinutes ?? 0,
      scanStatus: 'idle',
      scanProgress: 0,
      customTargets: input.customTargets,
      isSystemManaged: false,
    };

    this.networks.set(id, net);
    this.db.saveNetwork(net);

    // If custom targets were supplied directly (e.g. a watchlist), seed them immediately
    if (input.customTargets && input.customTargets.length > 0) {
      for (const t of input.customTargets) {
        this.upsertHost(id, t, { discoveredBy: ['manual'] });
      }
    }

    this.rebuildAutoScanTimers();
    this.onStateMutated('networks');
    return net;
  }

  public updateNetwork(id: string, patch: Partial<NetworkGroup>): NetworkGroup | null {
    const current = this.networks.get(id);
    if (!current) return null;
    // A sweep in progress holds this same record and saves it when it finishes, so the edit is applied
    // to it in place (below) rather than to a copy the sweep would never see.
    const existing: NetworkGroup = { ...current };

    // System-managed networks (Windows NICs, Tailscale, WAN) only allow label/color/schedule/active edits.
    const effectivePatch: Partial<NetworkGroup> = existing.isSystemManaged
      ? {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.color !== undefined ? { color: patch.color } : {}),
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.autoScanMinutes !== undefined ? { autoScanMinutes: patch.autoScanMinutes } : {}),
        }
      : patch;

    const updated: NetworkGroup = {
      ...existing,
      ...effectivePatch,
      id,
      scanStatus: current.scanStatus,
      scanProgress: current.scanProgress,
      scanStage: current.scanStage,
    };

    if (!existing.isSystemManaged) {
      const hasTargets = Boolean(updated.customTargets && updated.customTargets.length > 0);
      if (!hasTargets && !parseCidr(updated.cidr)) {
        throw new ValidationError('Address range must be a CIDR block such as 192.168.1.0/24');
      }
      if (hasTargets) {
        updated.cidr = `${updated.customTargets!.length} targets`;
      }
    }

    const rangeChanged =
      updated.cidr !== existing.cidr || JSON.stringify(updated.customTargets || []) !== JSON.stringify(existing.customTargets || []);
    if (rangeChanged) {
      this.limitWarned.delete(id);
    }

    Object.assign(current, updated);
    this.db.saveNetwork(current);

    if (!existing.isSystemManaged) {
      // Propagate source NIC changes to hosts that inherited the network's previous source IP.
      if ('sourceIp' in effectivePatch && updated.sourceIp !== existing.sourceIp) {
        for (const h of this.hosts.values()) {
          if (h.networkId === id && h.probe.sourceIp === existing.sourceIp) {
            h.probe = { ...h.probe, sourceIp: updated.sourceIp };
            this.db.saveHost(h);
          }
        }
      }

      // Keep explicit watchlist hosts in sync when customTargets change.
      if ('customTargets' in effectivePatch) {
        const prevTargets = new Set(existing.customTargets || []);
        const nextTargets = new Set(updated.customTargets || []);

        for (const oldTarget of prevTargets) {
          if (nextTargets.has(oldTarget)) continue;
          // If switching from watchlist to CIDR, keep hosts that fall inside the new CIDR.
          if (nextTargets.size === 0 && ipInCidr(oldTarget, updated.cidr)) continue;
          // Look the record up by address rather than rebuilding its id: ids can carry a #n suffix.
          const old = this.findHost(id, oldTarget);
          if (old) {
            this.hosts.delete(old.id);
            this.alerts.forgetHost(old.id);
            this.db.deleteHost(old.id);
          }
        }

        for (const t of nextTargets) {
          if (!this.findHost(id, t)) {
            this.upsertHost(id, t, { discoveredBy: ['manual'] });
          }
        }
      }
    }

    this.rebuildAutoScanTimers();
    this.onStateMutated('networks');
    return current;
  }

  public deleteNetwork(id: string): boolean {
    const existing = this.networks.get(id);
    if (!existing) return false;
    if (existing.scanStatus === 'scanning') this.cancelRequested.add(id);
    this.networks.delete(id);
    for (const [hid, h] of this.hosts) {
      if (h.networkId === id) {
        this.hosts.delete(hid);
        this.alerts.forgetHost(hid);
      }
    }
    this.db.deleteNetwork(id);
    this.rebuildAutoScanTimers();
    this.onStateMutated('networks');
    return true;
  }

  /**
   * Find the record for a device on a network.
   *
   * With matchByMac, a discovered device is identified by its MAC address, so a DHCP lease change
   * moves the existing record to the new IP instead of creating a "new device". Hosts the user added
   * by hand and the network's gateway keep IP identity: a different MAC there is a MAC change (the
   * ARP-spoofing guard), not a different device.
   */
  public findHost(networkId: string, ip: string, mac?: string, matchByMac = false): HostRecord | undefined {
    const cleanIp = ip.trim();
    const net = this.networks.get(networkId);
    const upperMac = mac?.toUpperCase();
    const inNet = Array.from(this.hosts.values()).filter((h) => h.networkId === networkId);
    const atIp = inNet.filter((h) => h.ip === cleanIp && !h.stale);
    // An address with IP identity keeps its record whatever MAC answers there: a different MAC is a
    // MAC change to report, never another known device moving in over it.
    const ipIdentity = atIp.find((h) => this.hasIpIdentity(h, net));

    if (matchByMac && upperMac && !ipIdentity) {
      const byMac = inNet.filter((h) => h.mac?.toUpperCase() === upperMac && !this.hasIpIdentity(h, net));
      // Only a MAC that belongs to exactly one record identifies a device. Several records with one MAC
      // (devices behind a Wi-Fi extender doing MAC NAT) are told apart by IP instead.
      if (byMac.length === 1) return byMac[0];
    }

    if (atIp.length === 0) return undefined;
    const exact = atIp.find((h) => !upperMac || !h.mac || h.mac.toUpperCase() === upperMac);
    if (exact) return exact;
    // Only a different MAC is at this IP. For IP-identity hosts that is a MAC change on the same
    // record; for discovered hosts (with MAC matching on) it is a different device.
    if (ipIdentity) return ipIdentity;
    return matchByMac ? undefined : atIp[0];
  }

  private hasIpIdentity(host: HostRecord, net: NetworkGroup | undefined): boolean {
    return host.discoveredBy.includes('manual') || net?.gatewayIp === host.ip || net?.kind === 'wan' || net?.kind === 'vpn';
  }

  private newHostId(networkId: string, ip: string): string {
    const base = `${networkId}::${ip}`;
    if (!this.hosts.has(base)) return base;
    let n = 2;
    while (this.hosts.has(`${base}#${n}`)) n++;
    return `${base}#${n}`;
  }

  public upsertHost(
    networkId: string,
    ip: string,
    rawPatch: Partial<HostRecord> = {},
    opts: { matchByMac?: boolean } = {},
  ): {
    host: HostRecord;
    isNew: boolean;
    macChanged?: { oldMac: string; newMac: string };
    ipChanged?: { oldIp: string; newIp: string };
  } {
    const patch = definedOnly(rawPatch);
    if (patch.mac) patch.mac = patch.mac.toUpperCase();
    const cleanIp = ip.trim();
    const net = this.networks.get(networkId);
    const existing = this.findHost(networkId, cleanIp, patch.mac, Boolean(opts.matchByMac));

    if (!existing) {
      // A new device took over an address an old record still points at: that record is stale
      // until its MAC shows up again somewhere else.
      if (patch.mac) this.markStaleAt(networkId, cleanIp, undefined);
      const id = this.newHostId(networkId, cleanIp);
      const host: HostRecord = {
        id,
        networkId,
        ip: cleanIp,
        mac: patch.mac,
        previousMacs: [],
        vendor: patch.vendor || lookupVendor(patch.mac),
        hostname: patch.hostname,
        alias: patch.alias,
        notes: patch.notes,
        tags: patch.tags || [],
        deviceClass: patch.deviceClass || (net?.kind === 'wan' ? 'cloud' : 'unknown'),
        osGuess: patch.osGuess,
        status: patch.status || 'unknown',
        trusted: patch.trusted ?? false,
        pinned: patch.pinned ?? false,
        muted: patch.muted ?? false,
        monitoringEnabled: patch.monitoringEnabled ?? true,
        discoveredBy: patch.discoveredBy || ['manual'],
        mdnsServices: patch.mdnsServices,
        ssdpInfo: patch.ssdpInfo,
        netbiosInfo: patch.netbiosInfo,
        tailscaleInfo: patch.tailscaleInfo,
        ipv6Addresses: patch.ipv6Addresses,
        ports: patch.ports || [],
        probe: patch.probe || createDefaultProbe(this.settings, net?.sourceIp),
        stats: patch.stats || createInitialStats(),
        recentSamples: patch.recentSamples || [],
      };
      this.noteHomeRange(host, net);
      this.hosts.set(id, host);
      this.db.saveHost(host);
      return { host, isNew: true };
    }

    // This device is confirmed at this address, so any other record still claiming it is stale. That
    // includes a device returning to its old address after someone else held it for a while.
    if (patch.mac || existing.ip !== cleanIp) this.markStaleAt(networkId, cleanIp, existing.id);

    let ipChanged: { oldIp: string; newIp: string } | undefined;
    if (existing.ip !== cleanIp) {
      ipChanged = { oldIp: existing.ip, newIp: cleanIp };
      existing.previousIps = Array.from(new Set([...(existing.previousIps || []), existing.ip])).slice(-10);
      // Failures counted against the old address say nothing about the device.
      existing.stats.consecutiveFailures = 0;
    }

    let macChanged: { oldMac: string; newMac: string } | undefined;
    if (patch.mac && existing.mac && patch.mac !== existing.mac.toUpperCase()) {
      macChanged = { oldMac: existing.mac, newMac: patch.mac };
      const prevs = new Set(existing.previousMacs || []);
      prevs.add(existing.mac);
      existing.previousMacs = Array.from(prevs);
    }

    const mergedDiscovered = new Set([...existing.discoveredBy, ...(patch.discoveredBy || [])]);
    const merged: HostRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      networkId,
      ip: cleanIp,
      stale: false,
      mac: patch.mac || existing.mac,
      vendor: patch.vendor || existing.vendor || lookupVendor(patch.mac || existing.mac),
      hostname: patch.hostname || existing.hostname,
      alias: patch.alias !== undefined ? patch.alias : existing.alias,
      discoveredBy: Array.from(mergedDiscovered),
      ports: patch.ports && patch.ports.length > 0 ? patch.ports : existing.ports,
      probe: patch.probe ? { ...existing.probe, ...patch.probe } : existing.probe,
      stats: patch.stats ? { ...existing.stats, ...patch.stats } : existing.stats,
      recentSamples: patch.recentSamples || existing.recentSamples,
    };

    // Don't let a scan that learned nothing downgrade a known type to "unknown".
    if (patch.deviceClass === 'unknown' && existing.deviceClass !== 'unknown') {
      merged.deviceClass = existing.deviceClass;
    }
    // A device type the user picked by hand always wins over discovery.
    if (existing.deviceClassLocked) {
      merged.deviceClass = existing.deviceClass;
      merged.deviceClassLocked = true;
    }

    // Re-evaluate device class if we got better info and user didn't lock a custom class
    if (
      !merged.deviceClassLocked &&
      (merged.deviceClass === 'unknown' || patch.ports || patch.mdnsServices || patch.ssdpInfo || patch.netbiosInfo)
    ) {
      const cls = inferDeviceClass({
        ip: merged.ip,
        isGateway: net?.gatewayIp === merged.ip,
        mac: merged.mac,
        vendor: merged.vendor,
        hostname: merged.hostname || merged.alias,
        ports: merged.ports,
        mdnsServices: merged.mdnsServices,
        ssdpText: [merged.ssdpInfo?.friendlyName, merged.ssdpInfo?.modelName, merged.ssdpInfo?.server].filter(Boolean).join(' '),
        netbiosName: merged.netbiosInfo?.name,
        responderTtl: merged.stats.lastResponderTtl,
        tailscaleOs: merged.tailscaleInfo?.os,
        isWan: net?.kind === 'wan',
      });
      if (cls.deviceClass !== 'unknown') merged.deviceClass = cls.deviceClass;
      if (cls.osGuess) merged.osGuess = cls.osGuess;
    }

    // Update in place so anything holding this record (e.g. an in-flight probe) stays current.
    Object.assign(existing, merged);
    this.noteHomeRange(existing, net);
    this.db.saveHost(existing);
    if (ipChanged) {
      this.alerts.emitEvent({
        severity: 'info',
        kind: 'ip_changed',
        networkId,
        hostId: existing.id,
        hostIp: cleanIp,
        title: `${existing.alias || existing.hostname || existing.mac || cleanIp} moved to ${cleanIp}`,
        detail: `Same device (${existing.mac}) now at ${cleanIp}, previously ${ipChanged.oldIp}. Its history and settings came with it.`,
      });
    }
    return { host: existing, isNew: false, macChanged, ipChanged };
  }

  /** Park any other record that still claims this IP; the address now belongs to someone else. */
  private markStaleAt(networkId: string, ip: string, exceptId: string | undefined): void {
    for (const h of this.hosts.values()) {
      if (h.networkId !== networkId || h.ip !== ip || h.id === exceptId || h.stale) continue;
      if (this.hasIpIdentity(h, this.networks.get(networkId))) continue;
      h.stale = true;
      h.status = 'unknown';
      h.stats.consecutiveFailures = 0;
      this.db.saveHost(h);
    }
  }

  /**
   * MACs that answer for more than one IP in a single observation (Wi-Fi extenders doing MAC
   * NAT, routers with several addresses) cannot identify a device, so callers match those by IP.
   */
  /**
   * Addresses listed with more than one MAC. Windows keeps an ARP table per interface, so a laptop on Ethernet and
   * Wi-Fi in the same subnet can list one address twice, one entry out of date; an IP conflict looks the same. Such
   * an address can't say which device holds it, so ARP-only paths leave it alone.
   */
  public static conflictingIps(entries: Array<{ ip: string; mac?: string }>): Set<string> {
    const macsByIp = new Map<string, Set<string>>();
    for (const e of entries) {
      if (!e.mac) continue;
      if (!macsByIp.has(e.ip)) macsByIp.set(e.ip, new Set());
      macsByIp.get(e.ip)!.add(e.mac.toUpperCase());
    }
    return new Set(
      Array.from(macsByIp.entries())
        .filter(([, macs]) => macs.size > 1)
        .map(([ip]) => ip),
    );
  }

  public static uniqueMacs(entries: Array<{ ip: string; mac?: string }>): Set<string> {
    const ipsByMac = new Map<string, Set<string>>();
    for (const e of entries) {
      if (!e.mac) continue;
      const m = e.mac.toUpperCase();
      if (!ipsByMac.has(m)) ipsByMac.set(m, new Set());
      ipsByMac.get(m)!.add(e.ip);
    }
    return new Set(
      Array.from(ipsByMac.entries())
        .filter(([, ips]) => ips.size === 1)
        .map(([m]) => m),
    );
  }

  public updateHost(id: string, patch: Partial<HostRecord>): HostRecord | null {
    const existing = this.hosts.get(id);
    if (!existing) return null;
    const updated: HostRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      networkId: existing.networkId,
      probe: patch.probe ? { ...existing.probe, ...patch.probe } : existing.probe,
    };
    // Choosing a type locks it; choosing "unknown" hands it back to discovery.
    if (patch.deviceClass !== undefined && patch.deviceClass !== existing.deviceClass) {
      updated.deviceClassLocked = patch.deviceClass !== 'unknown';
    }
    Object.assign(existing, updated);
    this.db.saveHost(existing);
    this.onStateMutated('hosts');
    return existing;
  }

  public deleteHost(id: string): boolean {
    if (!this.hosts.has(id)) return false;
    this.hosts.delete(id);
    this.alerts.forgetHost(id);
    this.db.deleteHost(id);
    this.onStateMutated('hosts');
    return true;
  }

  /** Deep-scan one device. A second request while one is running joins it instead of scanning the device again. */
  public deepScanHost(hostId: string, customPorts?: number[]): Promise<HostRecord | null> {
    const running = this.deepScans.get(hostId);
    if (running) return running;
    const run = this.deepScanHostOnce(hostId, customPorts).finally(() => this.deepScans.delete(hostId));
    this.deepScans.set(hostId, run);
    return run;
  }

  private async deepScanHostOnce(hostId: string, customPorts?: number[]): Promise<HostRecord | null> {
    const host = this.hosts.get(hostId);
    if (!host) return null;
    // A stale record's address belongs to another device now: scanning it would probe that device
    // and write its ports onto this record.
    if (host.stale) return host;
    // The same goes for a device left on a range the adapter is no longer on: its address is someone else's here.
    if (this.isHostAway(host, this.networks.get(host.networkId))) return host;
    const portsToScan = customPorts && customPorts.length > 0 ? customPorts : PORT_PRESETS.infra;
    // The record is updated in place (DHCP moves change its ip), so keep the address that was actually scanned.
    const scannedIp = host.ip;

    const [openPorts, rdns, nb] = await Promise.all([
      scanHostPorts(scannedIp, portsToScan, { timeoutMs: 480, inspectHttp: true, concurrency: 16 }),
      reverseDnsLookup(scannedIp, 900),
      probeNetbios(scannedIp, 500),
    ]);

    // While the scan ran, the device may have been deleted (or its network), moved to a new address, or parked
    // because another device took this one. The results describe whatever answers at the old address now.
    const current = this.hosts.get(hostId);
    if (!current || current.stale || current.ip !== scannedIp) return current ?? null;
    if (this.isHostAway(current, this.networks.get(current.networkId))) return current;

    const oldOpen = new Set(host.ports.filter((p) => p.open).map((p) => p.port));
    const newOpen = openPorts.map((p) => p.port);
    const addedPorts = newOpen.filter((p) => !oldOpen.has(p));

    const { host: updated } = this.upsertHost(host.networkId, host.ip, {
      hostname: host.hostname || rdns || nb?.name,
      mac: host.mac || nb?.mac,
      netbiosInfo: nb ? { name: nb.name, workgroup: nb.workgroup } : host.netbiosInfo,
      ports: openPorts,
    });

    // Check TLS expiry rules
    for (const p of openPorts) {
      if (p.tlsDaysRemaining !== undefined && p.tlsDaysRemaining <= 30) {
        this.alerts.evaluateDiscoveryEvent(
          'tls_expiring_days',
          updated,
          `Port ${p.port} (${p.tlsSubject || host.ip}) expires in ${p.tlsDaysRemaining} days (${p.tlsValidTo})`,
          p.tlsDaysRemaining,
        );
      }
    }

    if (oldOpen.size > 0 && addedPorts.length > 0) {
      this.alerts.emitEvent({
        severity: 'warning',
        kind: 'port_changed',
        networkId: host.networkId,
        hostId: host.id,
        hostIp: host.ip,
        title: `New open port(s) on ${updated.alias || updated.hostname || host.ip}`,
        detail: `Newly detected open TCP port(s): ${addedPorts.join(', ')}`,
      });
    }

    this.onStateMutated('hosts');
    return updated;
  }

  /** Ask a running sweep to stop at the next chunk. Returns false when the network is not sweeping. */
  public cancelScan(networkId: string): boolean {
    const net = this.networks.get(networkId);
    if (!net || net.scanStatus !== 'scanning') return false;
    this.cancelRequested.add(networkId);
    net.scanStage = 'Stopping after the current batch...';
    this.onScanProgress({ ...net });
    return true;
  }

  public async scanNetwork(networkId: string, optionsOverride?: Partial<DiscoveryOptions>): Promise<ScanResult> {
    if (this.startupSync) await this.startupSync;
    const net = this.networks.get(networkId);
    if (!net) return { foundCount: 0, newCount: 0 };
    if (net.scanStatus === 'scanning') return { foundCount: 0, newCount: 0 };

    const opts: DiscoveryOptions = {
      ...this.settings.discoveryDefaults,
      ...(optionsOverride || {}),
    };

    this.cancelRequested.delete(net.id);
    const isCancelled = () => this.cancelRequested.has(net.id);
    // Deleting the network mid-sweep stops it; without this check the sweep would save the network
    // back and add its devices to a network that no longer exists.
    const ensureNotDeleted = () => {
      if (this.networks.get(net.id) !== net) throw new Error(`${net.name} was deleted during the sweep`);
    };
    const setProgress = (progress: number, stage: string) => {
      net.scanStatus = progress >= 100 ? 'idle' : 'scanning';
      net.scanProgress = progress;
      net.scanStage = progress >= 100 ? undefined : isCancelled() ? 'Stopping after the current batch...' : stage;
      this.onScanProgress({ ...net });
    };

    setProgress(5, 'Initializing discovery engines...');
    const foundIps = new Map<
      string,
      {
        mac?: string;
        rttMs?: number | null;
        ttl?: number | null;
        sources: Set<string>;
        hostname?: string;
        mdnsServices?: string[];
        ssdp?: HostRecord['ssdpInfo'];
        netbios?: HostRecord['netbiosInfo'];
      }
    >();

    const touch = (ip: string, source: string) => {
      if (!foundIps.has(ip)) foundIps.set(ip, { sources: new Set() });
      const rec = foundIps.get(ip)!;
      rec.sources.add(source);
      return rec;
    };

    try {
      // Special handling: Tailscale Mesh
      if (net.kind === 'vpn' && net.id === 'net-tailscale') {
        setProgress(20, 'Querying Tailscale Mesh daemon...');
        const ts = await discoverTailscalePeers();
        this.tailscaleAvailable = ts.available;
        this.tailscaleError = ts.error;
        ensureNotDeleted();

        if (ts.available && ts.tailnetName && net.name === 'Tailscale Mesh') {
          net.name = `Tailscale (${ts.tailnetName})`;
        }

        if (!ts.available || !ts.running) {
          net.lastScanAt = Date.now();
          this.db.saveNetwork(net);
          setProgress(100, 'Complete');
          this.alerts.emitEvent({
            severity: 'warning',
            kind: 'scan_completed',
            networkId: net.id,
            title: ts.available ? 'Tailscale is not connected' : 'Tailscale peer discovery unavailable',
            detail: ts.error || 'Could not query the local Tailscale daemon for mesh peers.',
          });
          this.onStateMutated('networks');
          return { foundCount: 0, newCount: 0 };
        }

        const peerIps = ts.peers.map((p) => p.ipv4);

        setProgress(50, `Pinging ${peerIps.length} Tailscale peers...`);
        const pings = peerIps.length
          ? await this.native.pingBatch({
              targets: peerIps,
              sourceIp: net.sourceIp,
              timeoutMs: opts.icmpTimeoutMs,
              payloadSize: opts.icmpPayloadSize,
              concurrency: 32,
            })
          : [];
        ensureNotDeleted();
        const pingMap = new Map(pings.map((p) => [p.target, p]));

        let newCount = 0;
        for (const peer of ts.peers) {
          const ping = pingMap.get(peer.ipv4);
          const existingHost = this.findHost(net.id, peer.ipv4);
          const cls = inferDeviceClass({ ip: peer.ipv4, tailscaleOs: peer.os, hostname: peer.hostname });
          const res = this.upsertHost(net.id, peer.ipv4, {
            hostname: peer.dnsName || peer.hostname,
            alias: existingHost?.alias ? undefined : peer.hostname,
            vendor: 'Tailscale Mesh',
            deviceClass: cls.deviceClass,
            osGuess: cls.osGuess,
            status: ping?.alive ? 'online' : peer.online ? 'degraded' : 'offline',
            discoveredBy: ['tailscale', ...(ping?.alive ? ['icmp'] : [])],
            tailscaleInfo: {
              dnsName: peer.dnsName,
              os: peer.os,
              online: peer.online,
              relay: peer.relay,
              direct: peer.direct,
              exitNode: peer.exitNode,
              tailscaleIps: peer.tailscaleIps,
            },
          });
          if (res.isNew) newCount++;
        }
        net.lastScanAt = Date.now();
        this.db.saveNetwork(net);
        setProgress(100, 'Complete');
        const answeringCount = pings.filter((p) => p.alive).length;
        this.alerts.emitEvent({
          severity: 'info',
          kind: 'scan_completed',
          networkId: net.id,
          title: `Tailscale sweep finished: ${ts.peers.length} peers (${answeringCount} answering)`,
          detail: newCount > 0 ? `Added ${newCount} newly discovered Tailscale peer(s).` : 'All Tailscale peers were already tracked.',
        });
        this.onStateMutated('hosts');
        return { foundCount: ts.peers.length, newCount };
      }

      // Special handling: WAN / Custom watchlist with existing hosts
      if (net.kind === 'wan') {
        const wanHosts = Array.from(this.hosts.values()).filter((h) => h.networkId === net.id);
        setProgress(35, `Probing ${wanHosts.length} WAN anchors...`);
        const icmpTargets = wanHosts.map((h) => h.ip);
        if (icmpTargets.length > 0) {
          const pings = await this.native.pingBatch({ targets: icmpTargets, timeoutMs: 1200, concurrency: 16 });
          ensureNotDeleted();
          for (const p of pings) {
            if (p.alive) {
              const rec = touch(p.target, 'icmp');
              rec.rttMs = p.rttMs;
              rec.ttl = p.responderTtl;
            }
          }
        }
        net.lastScanAt = Date.now();
        this.db.saveNetwork(net);
        setProgress(100, 'Complete');
        this.onStateMutated('hosts');
        return { foundCount: wanHosts.length, newCount: 0 };
      }

      // Local / Virtual / Custom CIDR sweep!
      const isWatchlist = Boolean(net.customTargets && net.customTargets.length > 0);
      // The scope this sweep covers, as it was when it started: a watchlist's own targets, else the network's range.
      const sweptScope = `${net.cidr}|${JSON.stringify(net.customTargets ?? [])}`;
      const sweptTargets = isWatchlist ? new Set(net.customTargets) : null;
      const sweptCidr = net.cidr;
      const inSweptScope = (ip: string) => (sweptTargets ? sweptTargets.has(ip) : !sweptCidr.includes('/') || ipInCidr(ip, sweptCidr));
      const isBaselineScan = !net.lastScanAt;
      // Adapter networks can be huge (corporate /16, Hyper-V /20); networks the user typed in are swept as given.
      const scanCidr =
        !isWatchlist && net.isSystemManaged && net.sourceIp && net.cidr.includes('/') ? smartScanCidr(net.sourceIp, net.cidr) : net.cidr;
      const targetIps = isWatchlist ? net.customTargets! : expandTargets(scanCidr, SCAN_ADDRESS_LIMIT);

      // Say so whenever the sweep covers less than the network's full range.
      const limitNotes: string[] = [];
      if (!isWatchlist) {
        const full = parseCidr(net.cidr);
        const scoped = parseCidr(scanCidr);
        if (full && scoped && scanCidr !== net.cidr) {
          limitNotes.push(
            `Swept only ${scanCidr} around this PC's address; the full ${net.cidr} has ${full.hostCount.toLocaleString('en-US')} addresses.`,
          );
        }
        if (scoped && scoped.hostCount > targetIps.length) {
          limitNotes.push(
            `Swept the first ${targetIps.length.toLocaleString('en-US')} of ${scoped.hostCount.toLocaleString('en-US')} addresses in ${scanCidr}. Split it into /20 or smaller networks to cover the rest.`,
          );
        }
      }
      const limitedNote = limitNotes.length > 0 ? limitNotes.join(' ') : undefined;
      const sourceIp = opts.sourceIp || net.sourceIp;
      const isStealth = opts.profile === 'stealth';

      // Stage 1: Passive Windows ARP table + Multicast mDNS/SSDP in parallel
      setProgress(15, isStealth ? 'Listening passively (ARP / mDNS / SSDP)...' : 'Harvesting ARP cache, mDNS & SSDP...');
      const [arpCache, mdnsHits, ssdpHits] = await Promise.all([
        this.native.getArpTable().catch(() => []),
        opts.useMdns && net.kind === 'local' ? discoverMdns(1500, sourceIp) : Promise.resolve(new Map()),
        opts.useSsdp && net.kind === 'local' ? discoverSsdp(1400, sourceIp) : Promise.resolve(new Map()),
      ]);

      // Passive sources list every device the PC has heard of; keep the ones in scope (for a watchlist, its targets).
      for (const a of arpCache) {
        if (inSweptScope(a.ip)) {
          const rec = touch(a.ip, 'arp');
          rec.mac = a.mac;
        }
      }
      for (const [ip, hit] of mdnsHits) {
        if (inSweptScope(ip)) {
          const rec = touch(ip, 'mdns');
          if (hit.hostname) rec.hostname = hit.hostname;
          if (hit.services.length) rec.mdnsServices = hit.services;
        }
      }
      for (const [ip, hit] of ssdpHits) {
        if (inSweptScope(ip)) {
          const rec = touch(ip, 'ssdp');
          rec.ssdp = {
            friendlyName: hit.friendlyName,
            manufacturer: hit.manufacturer,
            modelName: hit.modelName,
            server: hit.server,
            location: hit.location,
          };
          if (!rec.hostname && hit.friendlyName) rec.hostname = hit.friendlyName;
        }
      }

      // Stages 2+3: active ARP (Win32 SendARP) and ICMP sweeps, in chunks so progress is live and the sweep can be stopped.
      const doArp = !isStealth && opts.useArp && (net.kind === 'local' || net.kind === 'virtual') && targetIps.length > 0;
      const doIcmp = !isStealth && opts.useIcmp && targetIps.length > 0;
      let sweptCount = 0;
      if (doArp || doIcmp) {
        for (let start = 0; start < targetIps.length; start += SWEEP_CHUNK_SIZE) {
          if (isCancelled()) break;
          const chunk = targetIps.slice(start, start + SWEEP_CHUNK_SIZE);
          const pct = 20 + Math.round((start / targetIps.length) * 55);
          setProgress(
            pct,
            `Sweeping ${(start + 1).toLocaleString('en-US')}-${(start + chunk.length).toLocaleString('en-US')} of ${targetIps.length.toLocaleString('en-US')} addresses · ${foundIps.size} found`,
          );

          if (doArp) {
            const arpResults = await this.native.arpSweep({
              ips: chunk.filter(isValidIpv4),
              sourceIp,
              concurrency: Math.min(64, opts.concurrency),
            });
            for (const a of arpResults) {
              const rec = touch(a.ip, 'arp');
              rec.mac = a.mac;
              if (rec.rttMs === undefined && a.rttMs !== undefined) rec.rttMs = a.rttMs;
            }
          }

          if (doIcmp) {
            const icmpResults = await this.native.pingBatch({
              targets: chunk,
              sourceIp,
              timeoutMs: opts.icmpTimeoutMs,
              payloadSize: opts.icmpPayloadSize,
              ttl: opts.icmpTtl,
              dontFragment: opts.icmpDontFragment,
              concurrency: opts.concurrency,
            });
            for (const p of icmpResults) {
              if (p.alive) {
                const rec = touch(p.target, 'icmp');
                rec.rttMs = p.rttMs;
                rec.ttl = p.responderTtl;
              }
            }
          }
          sweptCount = start + chunk.length;
        }
      }
      const cancelled = isCancelled();

      // Stage 4: NetBIOS + Reverse DNS + MAC refresh on discovered hosts
      const discoveredIpList = Array.from(foundIps.keys());
      if (!cancelled && discoveredIpList.length > 0 && (opts.useReverseDns || opts.useNetbios)) {
        setProgress(76, `Resolving hostnames & NetBIOS for ${discoveredIpList.length} hosts...`);
        const freshArp = await this.native.getArpTable().catch(() => []);
        const freshArpMap = new Map(freshArp.map((a) => [a.ip, a.mac]));

        await Promise.all(
          discoveredIpList.map(async (ip) => {
            const rec = foundIps.get(ip)!;
            if (!rec.mac && freshArpMap.has(ip)) rec.mac = freshArpMap.get(ip);

            const [rdns, nb] = await Promise.all([
              opts.useReverseDns ? reverseDnsLookup(ip, 650) : Promise.resolve(undefined),
              opts.useNetbios && net.kind !== 'wan' ? probeNetbios(ip, 400) : Promise.resolve(null),
            ]);

            if (rdns && !rec.hostname) rec.hostname = rdns;
            if (nb) {
              rec.sources.add('netbios');
              rec.netbios = { name: nb.name, workgroup: nb.workgroup };
              if (nb.name && !rec.hostname) rec.hostname = nb.name;
              if (nb.mac && !rec.mac) rec.mac = nb.mac;
            }
          }),
        );
      }

      // Stage 5: Optional TCP Port & Banner/TLS Inspection
      const portMap = new Map<string, HostRecord['ports']>();
      if (!cancelled && !isStealth && opts.usePortScan && discoveredIpList.length > 0) {
        const ports =
          opts.portPreset === 'custom'
            ? opts.customPorts.length > 0
              ? opts.customPorts
              : PORT_PRESETS.top12
            : PORT_PRESETS[opts.portPreset];

        setProgress(88, `Inspecting ${ports.length} TCP services & TLS certs across ${discoveredIpList.length} hosts...`);
        const batchSize = 8;
        for (let i = 0; i < discoveredIpList.length; i += batchSize) {
          if (isCancelled()) break;
          const slice = discoveredIpList.slice(i, i + batchSize);
          await Promise.all(
            slice.map(async (ip) => {
              const open = await scanHostPorts(ip, ports, {
                timeoutMs: 360,
                inspectHttp: opts.profile === 'deep' || ports.length <= 15,
                concurrency: 12,
              });
              portMap.set(ip, open);
            }),
          );
        }
      }

      // Merge all discovered hosts into inventory & fire discovery alerts
      ensureNotDeleted();
      // If the network's targets or range changed while the sweep ran (the user edited them, or the adapter moved
      // to another subnet), keep only results still in its scope, or a target just removed would come straight back.
      if (`${net.cidr}|${JSON.stringify(net.customTargets ?? [])}` !== sweptScope) {
        const targetsNow = net.customTargets && net.customTargets.length > 0 ? new Set(net.customTargets) : null;
        const inScopeNow = (ip: string) => (targetsNow ? targetsNow.has(ip) : !net.cidr.includes('/') || ipInCidr(ip, net.cidr));
        for (const ip of Array.from(foundIps.keys())) {
          if (!inScopeNow(ip)) foundIps.delete(ip);
        }
      }
      let newCount = 0;
      const identifiable =
        net.kind === 'local' || net.kind === 'virtual' || net.kind === 'custom'
          ? ObservatoryManager.uniqueMacs(Array.from(foundIps.entries()).map(([ip, r]) => ({ ip, mac: r.mac })))
          : new Set<string>();
      for (const [ip, rec] of foundIps) {
        const openPorts = portMap.get(ip);
        const vendor = lookupVendor(rec.mac);
        const isGw = net.gatewayIp === ip;
        const cls = inferDeviceClass({
          ip,
          isGateway: isGw,
          mac: rec.mac,
          vendor,
          hostname: rec.hostname,
          ports: openPorts,
          mdnsServices: rec.mdnsServices,
          ssdpText: [rec.ssdp?.friendlyName, rec.ssdp?.modelName, rec.ssdp?.server].filter(Boolean).join(' '),
          netbiosName: rec.netbios?.name,
          responderTtl: rec.ttl,
        });

        const matchByMac = Boolean(rec.mac && identifiable.has(rec.mac.toUpperCase()));
        const existedBefore = Boolean(this.findHost(net.id, ip, rec.mac, matchByMac));
        const { host, isNew, macChanged } = this.upsertHost(
          net.id,
          ip,
          {
            mac: rec.mac,
            vendor,
            hostname: rec.hostname,
            alias: isGw && !existedBefore ? `${net.name} Gateway` : undefined,
            deviceClass: cls.deviceClass,
            osGuess: cls.osGuess,
            status: rec.rttMs !== undefined && rec.rttMs !== null ? 'online' : existedBefore ? undefined : 'online',
            discoveredBy: Array.from(rec.sources),
            mdnsServices: rec.mdnsServices,
            ssdpInfo: rec.ssdp,
            netbiosInfo: rec.netbios,
            ports: openPorts,
          },
          { matchByMac },
        );

        if (rec.rttMs !== undefined && rec.rttMs !== null && host.stats.lastRttMs === null) {
          host.stats.lastRttMs = rec.rttMs;
          host.stats.avgRttMs = rec.rttMs;
          host.stats.minRttMs = rec.rttMs;
          host.stats.maxRttMs = rec.rttMs;
          host.stats.lastSeenAt = Date.now();
          if (rec.ttl !== undefined && rec.ttl !== null) host.stats.lastResponderTtl = rec.ttl;
          this.db.saveHost(host);
        }

        if (isNew) {
          newCount++;
          // The first sweep of a network is the baseline: everything is "new", so stay quiet.
          if (!host.trusted && !isBaselineScan) {
            this.alerts.evaluateDiscoveryEvent(
              'new_unknown_device',
              host,
              `Discovered ${ip}${rec.mac ? ` (${rec.mac}` : ''}${vendor ? ` • ${vendor}` : ''}${rec.mac ? ')' : ''} on ${net.name} via ${Array.from(rec.sources).join(', ')}`,
            );
          }
        }
        if (macChanged) {
          this.alerts.evaluateDiscoveryEvent(
            'mac_changed',
            host,
            `IP ${ip} changed MAC from ${macChanged.oldMac} to ${macChanged.newMac} on ${net.name}`,
          );
        }
      }

      // The sweep just refreshed the neighbour cache, so pick up IPv6 addresses for what it found.
      if (net.kind === 'local' || net.kind === 'virtual') await this.attachIpv6Neighbors();
      ensureNotDeleted();

      // A stopped baseline stays a baseline: the next full sweep is still silent about "new" devices.
      if (!(cancelled && isBaselineScan)) net.lastScanAt = Date.now();
      this.db.saveNetwork(net);
      setProgress(100, 'Complete');

      if (cancelled) {
        this.alerts.emitEvent({
          severity: 'info',
          kind: 'scan_completed',
          networkId: net.id,
          title: `Discovery stopped on ${net.name}`,
          detail: `Stopped after ${sweptCount.toLocaleString('en-US')} of ${targetIps.length.toLocaleString('en-US')} addresses. Kept ${foundIps.size} device(s) found so far (${newCount} new).`,
        });
        this.onStateMutated('hosts');
        return { foundCount: foundIps.size, newCount, limitedNote, cancelled: true };
      }

      // Stop pressed after every address was swept, during name lookups or port checks. The sweep itself
      // is complete (and counts as the baseline), but the run didn't finish, so say it stopped.
      const stoppedLate = isCancelled();
      this.alerts.emitEvent({
        severity: 'info',
        kind: 'scan_completed',
        networkId: net.id,
        title: stoppedLate
          ? `Discovery stopped on ${net.name}`
          : isBaselineScan
            ? `Baseline discovery complete on ${net.name}`
            : `Discovery complete on ${net.name}`,
        detail: stoppedLate
          ? `${
              (doArp || doIcmp) && sweptCount === targetIps.length
                ? `Swept all ${targetIps.length.toLocaleString('en-US')} addresses and kept`
                : 'Kept'
            } ${foundIps.size} device(s) (${newCount} new), but stopped before the last steps finished.`
          : `Found ${foundIps.size} active device(s) (${newCount} new) across ${isWatchlist ? `${targetIps.length} targets` : scanCidr}${
              isBaselineScan && newCount > 0 ? '. New-device alerts start from the next sweep.' : ''
            }`,
      });

      if (limitedNote && !this.limitWarned.has(net.id)) {
        this.limitWarned.add(net.id);
        this.alerts.emitEvent({
          severity: 'warning',
          kind: 'scan_limited',
          networkId: net.id,
          title: `Only part of ${net.name} was swept`,
          detail: limitedNote,
        });
      }

      this.onStateMutated('hosts');
      return { foundCount: foundIps.size, newCount, limitedNote, ...(stoppedLate ? { cancelled: true } : {}) };
    } catch (err) {
      net.scanStatus = 'idle';
      net.scanProgress = 0;
      net.scanStage = undefined;
      this.onScanProgress({ ...net });
      if (isCancelled()) {
        // The engine call that was in flight failed after the user pressed stop; nothing to report.
        this.cancelRequested.delete(net.id);
        return { foundCount: 0, newCount: 0, cancelled: true };
      }
      this.alerts.emitEvent({
        severity: 'warning',
        kind: 'scan_completed',
        networkId: net.id,
        title: `Discovery failed on ${net.name}`,
        detail: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      this.cancelRequested.delete(net.id);
    }
  }

  public async scanAllNetworks(optionsOverride?: Partial<DiscoveryOptions>): Promise<void> {
    if (this.startupSync) await this.startupSync;
    // "Tailscale Mesh API" switched off (in the request, else in the saved defaults) leaves the tailnet out of a
    // sweep of everything. Sweeping the Tailscale network by itself still works: that is asking for it by name.
    const useTailscale = optionsOverride?.useTailscale ?? this.settings.discoveryDefaults.useTailscale;
    const enabledNets = Array.from(this.networks.values()).filter((n) => n.enabled && (useTailscale || n.id !== 'net-tailscale'));
    await Promise.all(enabledNets.map((n) => this.scanNetwork(n.id, optionsOverride).catch(() => {})));
  }

  public createSnapshot(name: string, networkId?: string): NetworkSnapshot {
    const targetHosts = Array.from(this.hosts.values()).filter((h) => !networkId || h.networkId === networkId);
    const snap: NetworkSnapshot = {
      id: crypto.randomUUID(),
      name: name.trim() || `Baseline ${new Date().toLocaleTimeString()}`,
      createdAt: Date.now(),
      networkId,
      hostCount: targetHosts.length,
      onlineCount: targetHosts.filter((h) => h.status === 'online' || h.status === 'degraded').length,
      hosts: targetHosts.map((h) => ({
        ip: h.ip,
        mac: h.mac,
        hostname: h.hostname,
        alias: h.alias,
        vendor: h.vendor,
        status: h.status,
        avgRttMs: h.stats.avgRttMs,
        openPorts: h.ports.filter((p) => p.open).map((p) => p.port),
      })),
    };
    this.snapshots.unshift(snap);
    this.db.saveSnapshot(snap);
    this.alerts.emitEvent({
      severity: 'info',
      kind: 'snapshot_created',
      networkId,
      title: `Baseline snapshot "${snap.name}" saved`,
      detail: `Captured ${snap.hostCount} hosts (${snap.onlineCount} online)`,
    });
    this.onStateMutated('snapshots');
    return snap;
  }

  public deleteSnapshot(id: string): void {
    this.snapshots = this.snapshots.filter((s) => s.id !== id);
    this.db.deleteSnapshot(id);
    this.onStateMutated('snapshots');
  }

  public diffSnapshot(snapshotId: string): SnapshotDiff | null {
    const snap = this.snapshots.find((s) => s.id === snapshotId);
    if (!snap) return null;

    const currentHosts = Array.from(this.hosts.values()).filter((h) => !snap.networkId || h.networkId === snap.networkId);
    const currentByIp = new Map(currentHosts.map((h) => [h.ip, h]));
    const baseByIp = new Map(snap.hosts.map((h) => [h.ip, h]));

    const added: SnapshotDiff['added'] = [];
    const missing: SnapshotDiff['missing'] = [];
    const macChanged: SnapshotDiff['macChanged'] = [];
    const portChanged: SnapshotDiff['portChanged'] = [];
    const latencyShifts: SnapshotDiff['latencyShifts'] = [];

    for (const [ip, cur] of currentByIp) {
      const base = baseByIp.get(ip);
      if (!base) {
        added.push({ ip, hostname: cur.alias || cur.hostname, mac: cur.mac, vendor: cur.vendor });
        continue;
      }
      if (base.mac && cur.mac && base.mac.toUpperCase() !== cur.mac.toUpperCase()) {
        macChanged.push({ ip, oldMac: base.mac, newMac: cur.mac });
      }
      const curPorts = cur.ports.filter((p) => p.open).map((p) => p.port);
      const baseSet = new Set(base.openPorts);
      const curSet = new Set(curPorts);
      const addedPorts = curPorts.filter((p) => !baseSet.has(p));
      const removedPorts = base.openPorts.filter((p) => !curSet.has(p));
      if (addedPorts.length || removedPorts.length) {
        portChanged.push({ ip, addedPorts, removedPorts });
      }
      if (base.avgRttMs !== null && cur.stats.avgRttMs !== null) {
        const delta = Math.round((cur.stats.avgRttMs - base.avgRttMs) * 100) / 100;
        if (Math.abs(delta) >= 5) {
          latencyShifts.push({
            ip,
            hostname: cur.alias || cur.hostname,
            baselineRttMs: base.avgRttMs,
            currentRttMs: cur.stats.avgRttMs,
            deltaMs: delta,
          });
        }
      }
    }

    for (const [ip, base] of baseByIp) {
      if (!currentByIp.has(ip) || (base.status === 'online' && currentByIp.get(ip)?.status === 'offline')) {
        missing.push({ ip, hostname: base.alias || base.hostname, mac: base.mac, vendor: base.vendor });
      }
    }

    return {
      snapshotId: snap.id,
      snapshotName: snap.name,
      comparedAt: Date.now(),
      added,
      missing,
      macChanged,
      portChanged,
      latencyShifts: latencyShifts.sort((a, b) => Math.abs(b.deltaMs) - Math.abs(a.deltaMs)),
    };
  }

  private rebuildAutoScanTimers(): void {
    for (const t of this.autoScanTimers.values()) clearInterval(t);
    this.autoScanTimers.clear();
    for (const net of this.networks.values()) {
      if (net.enabled && net.autoScanMinutes > 0) {
        const ms = Math.max(1, net.autoScanMinutes) * 60 * 1000;
        const timer = setInterval(() => {
          void this.scanNetwork(net.id).catch(() => {});
        }, ms);
        this.autoScanTimers.set(net.id, timer);
      }
    }
  }
}

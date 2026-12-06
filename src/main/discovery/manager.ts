import crypto from 'node:crypto';
import type {
  AppSettings,
  DiscoveryOptions,
  HostRecord,
  HostStats,
  NetworkAdapterInfo,
  NetworkGroup,
  NetworkKind,
  NetworkSnapshot,
  ProbeConfig,
  SnapshotDiff,
} from '../../shared/types';
import { expandTargets, ipInCidr, isApipaIpv4, isTailscaleIp, isValidIpv4, parseCidr, smartScanCidr } from '../../shared/cidr';
import { inferDeviceClass, lookupVendor } from '../../shared/oui';
import { ValidationError } from '../../shared/validation';
import type { NativeBridge } from '../nativeBridge';
import type { OrbDatabase } from '../storage/database';
import type { AlertEngine } from '../monitoring/alerts';
import { discoverMdns } from './mdns';
import { discoverSsdp } from './ssdp';
import { probeNetbios, reverseDnsLookup } from './netbios';
import { PORT_PRESETS, scanHostPorts } from './ports';
import { discoverTailscalePeers } from './tailscale';

const NETWORK_PALETTE = ['#22d3a7', '#38bdf8', '#a78bfa', '#f59e0b', '#fb7185', '#34d399', '#60a5fa', '#c084fc'];

/** Most addresses one sweep will probe. Larger ranges are cut and the user is told. */
export const SCAN_ADDRESS_LIMIT = 512;

export interface ScanResult {
  foundCount: number;
  newCount: number;
  /** Set when only part of the network's range was swept. */
  limitedNote?: string;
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
  private adapterSignature = '';
  private initialized = false;
  private syncing = false;
  private limitWarned = new Set<string>();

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
    await this.refreshAdapters(true);
    await this.syncSystemNetworks();
    this.initialized = true;

    // Poll Windows NIC TX/RX counters every 2 seconds
    this.nicPollTimer = setInterval(() => {
      void this.refreshAdapters(false);
    }, 2000);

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
        .map((n) => `${n.id}=${usableIpv4(n)!.cidr}`)
        .sort()
        .join('|');
      if (signature !== this.adapterSignature) {
        const firstRead = this.adapterSignature === '';
        this.adapterSignature = signature;
        if (this.initialized && !firstRead && !this.syncing) {
          void this.syncSystemNetworks();
        }
      }
      return fresh;
    } catch {
      return this.adapters;
    }
  }

  private async syncSystemNetworks(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      await this.syncSystemNetworksInner();
    } finally {
      this.syncing = false;
    }
  }

  private async syncSystemNetworksInner(): Promise<void> {
    const tsSnap = await discoverTailscalePeers();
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
        if (isTs && tsSnap.tailnetName && existing.name === 'Tailscale Mesh') {
          existing.name = `Tailscale (${tsSnap.tailnetName})`;
          changed = true;
        }
        if (existing.sourceIp !== v4.address) {
          existing.sourceIp = v4.address;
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
        if (changed) this.db.saveNetwork(existing);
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
        { ip: '1.1.1.1', alias: 'Cloudflare Edge', hostname: 'one.one.one.one', probe: { mode: 'icmp', intervalMs: 2000 }, vendor: 'Cloudflare' },
        { ip: '8.8.8.8', alias: 'Google Public DNS', hostname: 'dns.google', probe: { mode: 'dns', intervalMs: 4000, dnsQueryDomain: 'google.com', dnsRecordType: 'A' }, vendor: 'Google' },
        { ip: '9.9.9.9', alias: 'Quad9 Security', hostname: 'dns9.quad9.net', probe: { mode: 'icmp', intervalMs: 3000 }, vendor: 'Quad9' },
        { ip: 'github.com', alias: 'GitHub HTTPS', hostname: 'github.com', probe: { mode: 'http', intervalMs: 5000, httpUrl: 'https://github.com', httpExpectedStatus: 200 }, vendor: 'GitHub' },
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
  }

  /**
   * False when the network is tied to a Windows adapter that is currently down or gone, so the
   * scheduler can stop probing (and alerting on) hosts that cannot possibly answer.
   */
  public isNetworkReachable(net: NetworkGroup): boolean {
    if (!net.interfaceId || this.adapters.length === 0) return true;
    const nic = this.adapters.find((a) => a.id === net.interfaceId);
    return Boolean(nic && nic.status === 'Up');
  }

  private async seedFromArpAndTailscale(tsSnap?: Awaited<ReturnType<typeof discoverTailscalePeers>>): Promise<void> {
    try {
      const arpRows = await this.native.getArpTable();
      for (const row of arpRows) {
        const net = this.findNetworkForIp(row.ip);
        if (!net) continue;
        const isGw = net.gatewayIp === row.ip;
        const vendor = lookupVendor(row.mac);
        const cls = inferDeviceClass({ ip: row.ip, isGateway: isGw, mac: row.mac, vendor });
        this.upsertHost(net.id, row.ip, {
          mac: row.mac,
          vendor,
          deviceClass: cls.deviceClass,
          osGuess: cls.osGuess,
          alias: isGw ? `${net.name} Gateway` : undefined,
          trusted: isGw,
          pinned: isGw,
          discoveredBy: ['arp'],
        });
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
    const existing = this.networks.get(id);
    if (!existing) return null;

    // System-managed networks (Windows NICs, Tailscale, WAN) only allow label/color/schedule/active edits.
    const effectivePatch: Partial<NetworkGroup> = existing.isSystemManaged
      ? {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.color !== undefined ? { color: patch.color } : {}),
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.autoScanMinutes !== undefined ? { autoScanMinutes: patch.autoScanMinutes } : {}),
        }
      : patch;

    const updated: NetworkGroup = { ...existing, ...effectivePatch, id };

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
      updated.cidr !== existing.cidr ||
      JSON.stringify(updated.customTargets || []) !== JSON.stringify(existing.customTargets || []);
    if (rangeChanged) {
      this.limitWarned.delete(id);
    }

    this.networks.set(id, updated);
    this.db.saveNetwork(updated);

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
          const hid = `${id}::${oldTarget}`;
          if (this.hosts.has(hid)) {
            this.hosts.delete(hid);
            this.alerts.forgetHost(hid);
            this.db.deleteHost(hid);
          }
        }

        for (const t of nextTargets) {
          if (!this.hosts.has(`${id}::${t}`)) {
            this.upsertHost(id, t, { discoveredBy: ['manual'] });
          }
        }
      }
    }

    this.rebuildAutoScanTimers();
    this.onStateMutated('networks');
    return updated;
  }

  public deleteNetwork(id: string): boolean {
    const existing = this.networks.get(id);
    if (!existing) return false;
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

  public upsertHost(networkId: string, ip: string, rawPatch: Partial<HostRecord> = {}): { host: HostRecord; isNew: boolean; macChanged?: { oldMac: string; newMac: string } } {
    const patch = definedOnly(rawPatch);
    const cleanIp = ip.trim();
    const id = `${networkId}::${cleanIp}`;
    const existing = this.hosts.get(id);
    const net = this.networks.get(networkId);

    if (!existing) {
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
        ports: patch.ports || [],
        probe: patch.probe || createDefaultProbe(this.settings, net?.sourceIp),
        stats: patch.stats || createInitialStats(),
        recentSamples: patch.recentSamples || [],
      };
      this.hosts.set(id, host);
      this.db.saveHost(host);
      return { host, isNew: true };
    }

    let macChanged: { oldMac: string; newMac: string } | undefined;
    if (patch.mac && existing.mac && patch.mac.toUpperCase() !== existing.mac.toUpperCase()) {
      macChanged = { oldMac: existing.mac, newMac: patch.mac.toUpperCase() };
      const prevs = new Set(existing.previousMacs || []);
      prevs.add(existing.mac);
      existing.previousMacs = Array.from(prevs);
    }

    const mergedDiscovered = new Set([...existing.discoveredBy, ...(patch.discoveredBy || [])]);
    const merged: HostRecord = {
      ...existing,
      ...patch,
      id,
      networkId,
      ip: cleanIp,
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
    if (!merged.deviceClassLocked && (merged.deviceClass === 'unknown' || patch.ports || patch.mdnsServices || patch.ssdpInfo || patch.netbiosInfo)) {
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

    this.hosts.set(id, merged);
    this.db.saveHost(merged);
    return { host: merged, isNew: false, macChanged };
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
    this.hosts.set(id, updated);
    this.db.saveHost(updated);
    this.onStateMutated('hosts');
    return updated;
  }

  public deleteHost(id: string): boolean {
    if (!this.hosts.has(id)) return false;
    this.hosts.delete(id);
    this.alerts.forgetHost(id);
    this.db.deleteHost(id);
    this.onStateMutated('hosts');
    return true;
  }

  public async deepScanHost(hostId: string, customPorts?: number[]): Promise<HostRecord | null> {
    const host = this.hosts.get(hostId);
    if (!host) return null;
    const portsToScan = customPorts && customPorts.length > 0 ? customPorts : PORT_PRESETS.infra;

    const [openPorts, rdns, nb] = await Promise.all([
      scanHostPorts(host.ip, portsToScan, { timeoutMs: 480, inspectHttp: true, concurrency: 16 }),
      reverseDnsLookup(host.ip, 900),
      probeNetbios(host.ip, 500),
    ]);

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

  public async scanNetwork(networkId: string, optionsOverride?: Partial<DiscoveryOptions>): Promise<ScanResult> {
    const net = this.networks.get(networkId);
    if (!net) return { foundCount: 0, newCount: 0 };
    if (net.scanStatus === 'scanning') return { foundCount: 0, newCount: 0 };

    const opts: DiscoveryOptions = {
      ...this.settings.discoveryDefaults,
      ...(optionsOverride || {}),
    };

    const setProgress = (progress: number, stage: string) => {
      net.scanStatus = progress >= 100 ? 'idle' : 'scanning';
      net.scanProgress = progress;
      net.scanStage = progress >= 100 ? undefined : stage;
      this.onScanProgress({ ...net });
    };

    setProgress(5, 'Initializing discovery engines...');
    const foundIps = new Map<string, { mac?: string; rttMs?: number | null; ttl?: number | null; sources: Set<string>; hostname?: string; mdnsServices?: string[]; ssdp?: HostRecord['ssdpInfo']; netbios?: HostRecord['netbiosInfo'] }>();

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
        const pingMap = new Map(pings.map((p) => [p.target, p]));

        let newCount = 0;
        for (const peer of ts.peers) {
          const ping = pingMap.get(peer.ipv4);
          const existingHost = this.hosts.get(`${net.id}::${peer.ipv4}`);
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
      const isBaselineScan = !net.lastScanAt;
      const scanCidr = !isWatchlist && net.sourceIp && net.cidr.includes('/') ? smartScanCidr(net.sourceIp, net.cidr) : net.cidr;
      const targetIps = isWatchlist ? net.customTargets! : expandTargets(scanCidr, SCAN_ADDRESS_LIMIT);

      // Say so whenever the sweep covers less than the network's full range.
      const limitNotes: string[] = [];
      if (!isWatchlist) {
        const full = parseCidr(net.cidr);
        const scoped = parseCidr(scanCidr);
        if (full && scoped && scanCidr !== net.cidr) {
          limitNotes.push(`Swept only ${scanCidr} around this PC's address; the full ${net.cidr} has ${full.hostCount.toLocaleString('en-US')} addresses.`);
        }
        if (scoped && scoped.hostCount > targetIps.length) {
          limitNotes.push(
            `Swept the first ${targetIps.length} of ${scoped.hostCount.toLocaleString('en-US')} addresses in ${scanCidr}. Split it into /23 or smaller networks to cover the rest.`,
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

      for (const a of arpCache) {
        if (!net.cidr.includes('/') || ipInCidr(a.ip, net.cidr)) {
          const rec = touch(a.ip, 'arp');
          rec.mac = a.mac;
        }
      }
      for (const [ip, hit] of mdnsHits) {
        if (!net.cidr.includes('/') || ipInCidr(ip, net.cidr)) {
          const rec = touch(ip, 'mdns');
          if (hit.hostname) rec.hostname = hit.hostname;
          if (hit.services.length) rec.mdnsServices = hit.services;
        }
      }
      for (const [ip, hit] of ssdpHits) {
        if (!net.cidr.includes('/') || ipInCidr(ip, net.cidr)) {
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

      // Stage 2: Active L2 ARP Sweep (Win32 SendARP)
      if (!isStealth && opts.useArp && (net.kind === 'local' || net.kind === 'virtual') && targetIps.length > 0) {
        setProgress(35, `Running Win32 L2 ARP sweep across ${targetIps.length} addresses...`);
        const arpResults = await this.native.arpSweep({
          ips: targetIps.filter(isValidIpv4),
          sourceIp,
          concurrency: Math.min(64, opts.concurrency),
        });
        for (const a of arpResults) {
          const rec = touch(a.ip, 'arp');
          rec.mac = a.mac;
          if (rec.rttMs === undefined && a.rttMs !== undefined) rec.rttMs = a.rttMs;
        }
      }

      // Stage 3: Active Win32 ICMP Echo Sweep
      if (!isStealth && opts.useIcmp && targetIps.length > 0) {
        setProgress(58, `Running Win32 ICMP Echo sweep (${targetIps.length} targets)...`);
        const icmpResults = await this.native.pingBatch({
          targets: targetIps,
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

      // Stage 4: NetBIOS + Reverse DNS + MAC refresh on discovered hosts
      const discoveredIpList = Array.from(foundIps.keys());
      if (discoveredIpList.length > 0 && (opts.useReverseDns || opts.useNetbios)) {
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
      if (!isStealth && opts.usePortScan && discoveredIpList.length > 0) {
        const ports =
          opts.portPreset === 'custom'
            ? opts.customPorts.length > 0
              ? opts.customPorts
              : PORT_PRESETS.top12
            : PORT_PRESETS[opts.portPreset];

        setProgress(88, `Inspecting ${ports.length} TCP services & TLS certs across ${discoveredIpList.length} hosts...`);
        const batchSize = 8;
        for (let i = 0; i < discoveredIpList.length; i += batchSize) {
          const slice = discoveredIpList.slice(i, i + batchSize);
          await Promise.all(
            slice.map(async (ip) => {
              const open = await scanHostPorts(ip, ports, { timeoutMs: 360, inspectHttp: opts.profile === 'deep' || ports.length <= 15, concurrency: 12 });
              portMap.set(ip, open);
            }),
          );
        }
      }

      // Merge all discovered hosts into inventory & fire discovery alerts
      let newCount = 0;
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

        const existedBefore = this.hosts.has(`${net.id}::${ip}`);
        const { host, isNew, macChanged } = this.upsertHost(net.id, ip, {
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
        });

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

      net.lastScanAt = Date.now();
      this.db.saveNetwork(net);
      setProgress(100, 'Complete');

      this.alerts.emitEvent({
        severity: 'info',
        kind: 'scan_completed',
        networkId: net.id,
        title: isBaselineScan ? `Baseline discovery complete on ${net.name}` : `Discovery complete on ${net.name}`,
        detail: `Found ${foundIps.size} active device(s) (${newCount} new) across ${isWatchlist ? `${targetIps.length} targets` : scanCidr}${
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
      return { foundCount: foundIps.size, newCount, limitedNote };
    } catch (err) {
      net.scanStatus = 'idle';
      net.scanProgress = 0;
      net.scanStage = undefined;
      this.onScanProgress({ ...net });
      this.alerts.emitEvent({
        severity: 'warning',
        kind: 'scan_completed',
        networkId: net.id,
        title: `Discovery failed on ${net.name}`,
        detail: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  public async scanAllNetworks(optionsOverride?: Partial<DiscoveryOptions>): Promise<void> {
    const enabledNets = Array.from(this.networks.values()).filter((n) => n.enabled);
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

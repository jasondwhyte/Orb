/**
 * Test harness: real database, alert engine, observatory and scheduler, wired to a fake
 * native engine so discovery and monitoring logic can run on any OS.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrbDatabase } from '../../src/main/storage/database';
import { AlertEngine } from '../../src/main/monitoring/alerts';
import { ObservatoryManager } from '../../src/main/discovery/manager';
import { MonitorScheduler } from '../../src/main/monitoring/scheduler';
import type { NativeBridge } from '../../src/main/nativeBridge';
import type {
  DiscoveryOptions,
  NativeArpEntry,
  NativeNeighborEntry,
  NativePingResult,
  NetworkAdapterInfo,
  OrbEvent,
} from '../../src/shared/types';

type PingSpec = string | { id?: string; target: string };

export class FakeNative {
  /** Targets that answer pings; everything else times out. */
  alive = new Set<string>();
  rttMs = new Map<string, number>();
  arpTable: NativeArpEntry[] = [];
  arpSweepHits: NativeArpEntry[] = [];
  /** IPv6 neighbour cache; null makes the call fail like an older engine without the command. */
  neighborTable: NativeNeighborEntry[] | null = [];
  interfaces: NetworkAdapterInfo[] = [];
  failWith: string | null = null;
  pingedTargets: string[] = [];
  /** Size of each pingBatch / arpSweep call, in order. */
  pingBatchSizes: number[] = [];
  arpSweepSizes: number[] = [];
  /** Runs after each pingBatch call (e.g. to press "stop" mid-sweep). */
  afterPingBatch: (() => void) | null = null;

  async getInterfaces(): Promise<NetworkAdapterInfo[]> {
    this.maybeFail();
    return structuredClone(this.interfaces);
  }

  async getArpTable(): Promise<NativeArpEntry[]> {
    this.maybeFail();
    return structuredClone(this.arpTable);
  }

  async neighbors(params: { family?: 0 | 4 | 6 } = {}): Promise<NativeNeighborEntry[]> {
    this.maybeFail();
    if (this.neighborTable === null) throw new Error('Unknown command: neighbors');
    const fam = params.family ?? 6;
    return structuredClone(this.neighborTable.filter((n) => fam === 0 || n.family === fam));
  }

  async arpSweep(params: { ips: string[] }): Promise<NativeArpEntry[]> {
    this.maybeFail();
    this.arpSweepSizes.push(params.ips.length);
    const wanted = new Set(params.ips);
    return this.arpSweepHits.filter((a) => wanted.has(a.ip));
  }

  async pingBatch(params: { targets: PingSpec[] }): Promise<NativePingResult[]> {
    this.maybeFail();
    this.pingBatchSizes.push(params.targets.length);
    const results = params.targets.map((spec): NativePingResult => {
      const target = typeof spec === 'string' ? spec : spec.target;
      const id = typeof spec === 'string' ? undefined : spec.id;
      this.pingedTargets.push(target);
      const ok = this.alive.has(target);
      return {
        id,
        target,
        resolvedIp: target,
        alive: ok,
        status: ok ? 'Success' : 'TimedOut',
        statusCode: ok ? 0 : 11010,
        rttMs: ok ? (this.rttMs.get(target) ?? 2) : null,
        kernelRttMs: null,
        responderIp: ok ? target : null,
        responderTtl: ok ? 64 : null,
        bytes: ok ? 32 : 0,
        timestamp: Date.now(),
      };
    });
    this.afterPingBatch?.();
    return results;
  }

  getStatus() {
    return { ok: this.failWith === null, error: this.failWith ?? undefined };
  }

  private maybeFail(): void {
    if (this.failWith) throw new Error(this.failWith);
  }
}

/** Discovery options that stay inside the fake engine (no multicast, DNS, NetBIOS or TCP). */
export const OFFLINE_DISCOVERY: Partial<DiscoveryOptions> = {
  useMdns: false,
  useSsdp: false,
  useNetbios: false,
  useReverseDns: false,
  usePortScan: false,
  useTailscale: false,
};

export function makeAdapter(overrides: Partial<NetworkAdapterInfo> & { address: string; cidr: string }): NetworkAdapterInfo {
  const { address, cidr, ...rest } = overrides;
  const [networkAddress, prefix] = cidr.split('/');
  return {
    id: '{ADAPTER-1}',
    index: 1,
    name: 'Wi-Fi',
    description: 'Intel Wi-Fi 6E AX211',
    type: 'Wireless80211',
    status: 'Up',
    mac: '00:11:22:33:44:55',
    speedBps: 1_000_000_000,
    mtu: 1500,
    ipv4: [
      {
        address,
        mask: '255.255.255.0',
        prefixLength: Number(prefix),
        cidr,
        networkAddress,
        broadcastAddress: '0.0.0.0',
      },
    ],
    ipv6: [],
    gateways: [],
    dnsServers: [],
    bytesSent: 0,
    bytesReceived: 0,
    txBps: 0,
    rxBps: 0,
    packetsSent: 0,
    packetsReceived: 0,
    errorsIn: 0,
    errorsOut: 0,
    ...rest,
  } as NetworkAdapterInfo;
}

export interface Harness {
  dir: string;
  native: FakeNative;
  db: OrbDatabase;
  alerts: AlertEngine;
  observatory: ObservatoryManager;
  scheduler: MonitorScheduler;
  /** Every event the alert engine emitted, with whether it asked for a Windows toast. */
  fired: Array<{ event: OrbEvent; toast: boolean; sound: boolean }>;
  eventsOfKind: (kind: OrbEvent['kind']) => OrbEvent[];
  close: () => void;
}

export function createHarness(): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-test-'));
  const native = new FakeNative();
  const db = new OrbDatabase(dir);
  const fired: Harness['fired'] = [];
  // eslint-disable-next-line prefer-const
  let observatory: ObservatoryManager;
  const alerts = new AlertEngine(
    db,
    () => observatory.getSettings(),
    (event, toast, sound) => fired.push({ event, toast, sound }),
  );
  const bridge = native as unknown as NativeBridge;
  observatory = new ObservatoryManager(
    bridge,
    db,
    alerts,
    () => {},
    () => {},
  );
  observatory.updateSettings({ discoveryDefaults: { ...observatory.getSettings().discoveryDefaults, ...OFFLINE_DISCOVERY } });
  const scheduler = new MonitorScheduler(bridge, db, alerts, observatory, () => {});

  return {
    dir,
    native,
    db,
    alerts,
    observatory,
    scheduler,
    fired,
    eventsOfKind: (kind) => fired.filter((f) => f.event.kind === kind).map((f) => f.event),
    close: () => {
      scheduler.stop();
      observatory.stop();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

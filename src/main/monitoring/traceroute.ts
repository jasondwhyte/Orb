import crypto from 'node:crypto';
import type { PathMtuResult, TraceHopStats, TraceSessionState } from '../../shared/types';
import { isPrivateIpv4 } from '../../shared/cidr';
import { reverseDnsLookup } from '../discovery/netbios';
import type { NativeBridge } from '../nativeBridge';

export class TraceManager {
  private native: NativeBridge;
  private sessions = new Map<string, TraceSessionState>();
  private timers = new Map<string, NodeJS.Timeout>();
  private inFlight = new Set<string>();
  private rdnsCache = new Map<string, string | null>();
  private onUpdate: (state: TraceSessionState) => void;

  constructor(native: NativeBridge, onUpdate: (state: TraceSessionState) => void) {
    this.native = native;
    this.onUpdate = onUpdate;
  }

  public startSession(params: {
    target: string;
    sourceIp?: string;
    maxHops?: number;
    intervalMs?: number;
    payloadSize?: number;
  }): TraceSessionState {
    // Stop any existing running sessions to prevent ICMP congestion
    for (const [id, sess] of this.sessions) {
      if (sess.running) this.stopSession(id);
    }

    const sessionId = crypto.randomUUID();
    const state: TraceSessionState = {
      sessionId,
      target: params.target.trim(),
      resolvedIp: null,
      sourceIp: params.sourceIp || undefined,
      running: true,
      cycles: 0,
      reached: false,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      hops: [],
    };
    this.sessions.set(sessionId, state);

    const intervalMs = Math.max(1200, params.intervalMs ?? 1800);
    const runCycle = async () => {
      const current = this.sessions.get(sessionId);
      if (!current || !current.running || this.inFlight.has(sessionId)) return;
      this.inFlight.add(sessionId);
      try {
        const raw = await this.native.traceStep({
          target: current.target,
          sourceIp: current.sourceIp,
          maxHops: params.maxHops ?? 24,
          timeoutMs: 1100,
          payloadSize: params.payloadSize ?? 32,
        });

        current.resolvedIp = raw.resolvedIp;
        current.reached = raw.reached;
        current.cycles += 1;
        current.updatedAt = Date.now();

        const hopMap = new Map<number, TraceHopStats>(current.hops.map((h) => [h.hop, h]));

        for (const h of raw.hops) {
          let existing = hopMap.get(h.hop);
          if (!existing) {
            existing = {
              hop: h.hop,
              ip: h.ip,
              isPrivate: h.ip ? isPrivateIpv4(h.ip) : undefined,
              sent: 0,
              received: 0,
              lossPct: 0,
              lastRttMs: null,
              bestRttMs: null,
              avgRttMs: null,
              worstRttMs: null,
              jitterMs: null,
              responderTtl: h.responderTtl,
              status: h.status,
              reached: h.reached,
              recentRtts: [],
            };
            hopMap.set(h.hop, existing);
          }

          existing.sent += 1;
          existing.status = h.status;
          existing.reached = h.reached;

          if (h.ip) {
            existing.ip = h.ip;
            existing.isPrivate = isPrivateIpv4(h.ip);
            existing.responderTtl = h.responderTtl;
            this.enrichHostname(h.ip, existing);
          }

          if (h.rttMs !== null) {
            const prevRtt = existing.lastRttMs;
            existing.received += 1;
            existing.lastRttMs = h.rttMs;
            existing.bestRttMs = existing.bestRttMs === null ? h.rttMs : Math.min(existing.bestRttMs, h.rttMs);
            existing.worstRttMs = existing.worstRttMs === null ? h.rttMs : Math.max(existing.worstRttMs, h.rttMs);

            if (prevRtt !== null) {
              const diff = Math.abs(h.rttMs - prevRtt);
              existing.jitterMs =
                existing.jitterMs === null
                  ? Math.round(diff * 100) / 100
                  : Math.round((existing.jitterMs + (diff - existing.jitterMs) / 8) * 100) / 100;
            }

            existing.recentRtts.push(h.rttMs);
          } else {
            existing.recentRtts.push(null);
          }

          if (existing.recentRtts.length > 40) existing.recentRtts.shift();
          const valid = existing.recentRtts.filter((v): v is number => v !== null);
          existing.avgRttMs = valid.length ? Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 100) / 100 : null;
          existing.lossPct = Math.round(((existing.sent - existing.received) / existing.sent) * 1000) / 10;
        }

        // Trim hops past reached destination
        let maxHopToShow = raw.hops.length;
        const reachedHop = Array.from(hopMap.values()).find((h) => h.reached);
        if (reachedHop) maxHopToShow = reachedHop.hop;

        current.hops = Array.from(hopMap.values())
          .filter((h) => h.hop <= maxHopToShow)
          .sort((a, b) => a.hop - b.hop);

        this.onUpdate({ ...current, hops: current.hops.map((h) => ({ ...h, recentRtts: [...h.recentRtts] })) });
      } catch {
        // ignore transient error
      } finally {
        this.inFlight.delete(sessionId);
      }
    };

    void runCycle();
    const timer = setInterval(() => void runCycle(), intervalMs);
    this.timers.set(sessionId, timer);

    return state;
  }

  private enrichHostname(ip: string, hop: TraceHopStats): void {
    if (this.rdnsCache.has(ip)) {
      const cached = this.rdnsCache.get(ip);
      if (cached) hop.hostname = cached;
      return;
    }
    this.rdnsCache.set(ip, null);
    void reverseDnsLookup(ip, 1000).then((name) => {
      this.rdnsCache.set(ip, name || null);
      if (name) hop.hostname = name;
    });
  }

  public stopSession(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(sessionId);
    }
    const sess = this.sessions.get(sessionId);
    if (sess) {
      sess.running = false;
      this.onUpdate({ ...sess });
    }
  }

  public stopAll(): void {
    for (const id of Array.from(this.timers.keys())) {
      this.stopSession(id);
    }
  }

  public async runPathMtu(params: { target: string; sourceIp?: string; maxMtu?: number }): Promise<PathMtuResult> {
    return this.native.pathMtu({
      target: params.target.trim(),
      sourceIp: params.sourceIp || undefined,
      maxMtu: params.maxMtu ?? 1500,
      minMtu: 576,
      timeoutMs: 1200,
    });
  }
}

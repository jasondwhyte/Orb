import crypto from 'node:crypto';
import type { AlertRule, AppSettings, EventKind, EventSeverity, HostRecord, OrbEvent } from '../../shared/types';
import { isHostSilenced, isQuietTime } from '../../shared/alerting';
import type { OrbDatabase } from '../storage/database';

export class AlertEngine {
  private db: OrbDatabase;
  private rules: AlertRule[] = [];
  private events: OrbEvent[] = [];
  private cooldowns = new Map<string, number>();
  private activeAlerts = new Set<string>();
  private getSettings: () => AppSettings;
  private onEvent: (ev: OrbEvent, notifyWindows: boolean, notifySound: boolean) => void;

  constructor(
    db: OrbDatabase,
    getSettings: () => AppSettings,
    onEvent: (ev: OrbEvent, notifyWindows: boolean, notifySound: boolean) => void,
  ) {
    this.db = db;
    this.getSettings = getSettings;
    this.onEvent = onEvent;
    this.rules = db.loadAlertRules();
    this.events = db.loadEvents(300);
  }

  public getRules(): AlertRule[] {
    return this.rules;
  }

  public getEvents(): OrbEvent[] {
    return this.events;
  }

  public upsertRule(rule: AlertRule): AlertRule[] {
    const idx = this.rules.findIndex((r) => r.id === rule.id);
    if (idx >= 0) this.rules[idx] = rule;
    else this.rules.push(rule);
    this.db.saveAlertRule(rule);
    return this.rules;
  }

  public deleteRule(id: string): AlertRule[] {
    this.rules = this.rules.filter((r) => r.id !== id);
    this.db.deleteAlertRule(id);
    return this.rules;
  }

  public acknowledgeAll(): OrbEvent[] {
    for (const ev of this.events) {
      if (!ev.acknowledged) {
        ev.acknowledged = true;
        this.db.saveEvent(ev);
      }
    }
    return this.events;
  }

  public clearEvents(): void {
    this.events = [];
    this.db.clearEvents();
  }

  public emitEvent(params: {
    severity: EventSeverity;
    kind: EventKind;
    title: string;
    detail: string;
    networkId?: string;
    hostId?: string;
    hostIp?: string;
    notifyWindows?: boolean;
    notifySound?: boolean;
    notifyWebhook?: boolean;
  }): OrbEvent {
    const ev: OrbEvent = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      severity: params.severity,
      kind: params.kind,
      networkId: params.networkId,
      hostId: params.hostId,
      hostIp: params.hostIp,
      title: params.title,
      detail: params.detail,
      acknowledged: false,
    };

    this.events.unshift(ev);
    if (this.events.length > 400) this.events.length = 400;
    this.db.saveEvent(ev);

    const settings = this.getSettings();
    // Quiet hours hold back desktop toasts and sounds; the event is still logged and webhooks still go out.
    const quiet = isQuietTime(settings.quietHours) && !(settings.quietHours.allowCritical && params.severity === 'critical');
    const shouldWinNotify = Boolean(params.notifyWindows && settings.windowsNotifications && !quiet);
    const shouldSound = Boolean(params.notifySound && settings.soundEnabled && !quiet);
    this.onEvent(ev, shouldWinNotify, shouldSound);

    if (params.notifyWebhook && settings.webhookUrl) {
      void this.sendWebhook(settings.webhookUrl, settings.webhookFormat, ev);
    }

    return ev;
  }

  /**
   * Telemetry alerts are edge-triggered: a rule fires once when a host enters the alerting
   * condition and re-arms only after the host leaves it. The per-rule cooldown remains as an
   * extra guard against flapping hosts.
   */
  public evaluateHostTelemetry(host: HostRecord, _previousStatus: HostRecord['status']): void {
    // A muted or snoozed host raises nothing, but recoveries still clear its alert state silently, so an
    // incident that ended during the snooze doesn't produce a late "recovered" event.
    const silenced = isHostSilenced(host);
    const displayName = host.alias || host.hostname || host.ip;

    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (rule.networkId && rule.networkId !== host.networkId) continue;
      const key = `${rule.id}:${host.id}`;

      if (rule.condition === 'host_offline') {
        // Only hosts that have answered at least once (or that the user pinned) can "go down";
        // a discovered address that never replied is not an outage.
        const met = host.stats.consecutiveFailures >= Math.max(1, rule.threshold) && (host.stats.received > 0 || host.pinned);
        if (!met) {
          if (host.stats.consecutiveFailures === 0 && this.activeAlerts.delete(key) && !silenced) {
            this.emitEvent({
              severity: 'recovery',
              kind: 'host_recovered',
              networkId: host.networkId,
              hostId: host.id,
              hostIp: host.ip,
              title: `${displayName} recovered`,
              detail: `${host.ip} is reachable again (${host.stats.lastRttMs ?? '—'} ms)`,
              notifyWindows: rule.notifyWindows,
              notifySound: false,
              notifyWebhook: rule.notifyWebhook,
            });
          }
          continue;
        }
        if (silenced || !this.arm(key, rule)) continue;
        this.emitEvent({
          severity: rule.severity,
          kind: 'host_down',
          networkId: host.networkId,
          hostId: host.id,
          hostIp: host.ip,
          title: `${displayName} is unreachable`,
          detail: `${host.ip} missed ${host.stats.consecutiveFailures} consecutive ${host.probe.mode.toUpperCase()} probes`,
          notifyWindows: rule.notifyWindows,
          notifySound: rule.notifySound,
          notifyWebhook: rule.notifyWebhook,
        });
      } else if (rule.condition === 'latency_above') {
        if (host.probe.mode === 'http') continue;
        const threshold = host.latencyThresholdMs ?? rule.threshold;
        const count = Math.max(1, rule.consecutiveCount);
        const recent = host.recentSamples.slice(-count);
        const full = recent.length >= count;
        const allHigh = full && recent.every((s) => s.ok && (s.rttMs ?? 0) >= threshold);
        const allLow = full && recent.every((s) => s.ok && s.rttMs !== null && s.rttMs < threshold);
        if (allLow) this.activeAlerts.delete(key);
        if (!allHigh || silenced || !this.arm(key, rule)) continue;
        this.emitEvent({
          severity: rule.severity,
          kind: 'latency_spike',
          networkId: host.networkId,
          hostId: host.id,
          hostIp: host.ip,
          title: `High latency on ${displayName}`,
          detail: `${host.ip} measured ${host.stats.lastRttMs} ms (threshold ${threshold} ms${host.latencyThresholdMs !== undefined ? ', set on this host' : ''})`,
          notifyWindows: rule.notifyWindows,
          notifySound: rule.notifySound,
          notifyWebhook: rule.notifyWebhook,
        });
      } else if (rule.condition === 'loss_above') {
        // Loss means "answering, but dropping packets": judge it on a successful probe so the
        // start of an outage (covered by the offline rule) does not also raise a loss alert.
        const answering = host.stats.consecutiveFailures === 0;
        const met = answering && host.stats.sent >= 6 && host.stats.received > 0 && host.stats.lossPct >= rule.threshold;
        if (!met) {
          if (answering && host.stats.lossPct < rule.threshold) this.activeAlerts.delete(key);
          continue;
        }
        if (silenced || !this.arm(key, rule)) continue;
        this.emitEvent({
          severity: rule.severity,
          kind: 'packet_loss',
          networkId: host.networkId,
          hostId: host.id,
          hostIp: host.ip,
          title: `Packet loss on ${displayName}`,
          detail: `${host.ip} experiencing ${host.stats.lossPct}% packet loss`,
          notifyWindows: rule.notifyWindows,
          notifySound: rule.notifySound,
          notifyWebhook: rule.notifyWebhook,
        });
      }
    }
  }

  /** Returns true (and records the alert as active) when the rule may fire for this key now. */
  private arm(key: string, rule: AlertRule): boolean {
    if (this.activeAlerts.has(key)) return false;
    const lastFired = this.cooldowns.get(key) || 0;
    if (Date.now() - lastFired < rule.cooldownSec * 1000) return false;
    this.activeAlerts.add(key);
    this.cooldowns.set(key, Date.now());
    return true;
  }

  /** Forget alert state for a host that was deleted. */
  public forgetHost(hostId: string): void {
    for (const key of Array.from(this.activeAlerts)) {
      if (key.endsWith(`:${hostId}`)) this.activeAlerts.delete(key);
    }
    for (const key of Array.from(this.cooldowns.keys())) {
      if (key.endsWith(`:${hostId}`)) this.cooldowns.delete(key);
    }
  }

  public evaluateDiscoveryEvent(
    type: 'new_unknown_device' | 'mac_changed' | 'tls_expiring_days',
    host: HostRecord,
    detail: string,
    tlsDays?: number,
  ): void {
    if (isHostSilenced(host)) return;
    const displayName = host.alias || host.hostname || host.ip;
    const matchingRules = this.rules.filter(
      (r) => r.enabled && r.condition === type && (!r.networkId || r.networkId === host.networkId),
    );

    if (matchingRules.length === 0) return;

    for (const rule of matchingRules) {
      if (type === 'tls_expiring_days' && (tlsDays === undefined || tlsDays > rule.threshold)) continue;
      const key = `${rule.id}:${host.id}`;
      const lastFired = this.cooldowns.get(key) || 0;
      if (Date.now() - lastFired < rule.cooldownSec * 1000) continue;
      this.cooldowns.set(key, Date.now());

      const kindMap: Record<typeof type, EventKind> = {
        new_unknown_device: 'host_discovered',
        mac_changed: 'mac_changed',
        tls_expiring_days: 'tls_expiring',
      };
      const titleMap: Record<typeof type, string> = {
        new_unknown_device: `New device detected: ${displayName}`,
        mac_changed: `MAC address changed on ${displayName}`,
        tls_expiring_days: `TLS cert expiring soon on ${displayName}`,
      };

      this.emitEvent({
        severity: rule.severity,
        kind: kindMap[type],
        networkId: host.networkId,
        hostId: host.id,
        hostIp: host.ip,
        title: titleMap[type],
        detail,
        notifyWindows: rule.notifyWindows,
        notifySound: rule.notifySound,
        notifyWebhook: rule.notifyWebhook,
      });
    }
  }

  public async sendWebhook(
    url: string,
    format: AppSettings['webhookFormat'],
    ev: OrbEvent,
  ): Promise<{ ok: boolean; status?: number; error?: string }> {
    try {
      const colorMap: Record<EventSeverity, number> = {
        critical: 0xf43f5e,
        warning: 0xf59e0b,
        recovery: 0x22d3a7,
        info: 0x38bdf8,
      };
      let body: unknown;
      if (format === 'discord') {
        body = {
          embeds: [
            {
              title: `[Orb] ${ev.title}`,
              description: ev.detail,
              color: colorMap[ev.severity],
              timestamp: new Date(ev.timestamp).toISOString(),
              footer: { text: `Orb Network Observatory • ${ev.severity.toUpperCase()}` },
            },
          ],
        };
      } else if (format === 'slack') {
        body = {
          text: `*[Orb • ${ev.severity.toUpperCase()}]* ${ev.title}\n${ev.detail}`,
        };
      } else if (format === 'teams') {
        body = {
          '@type': 'MessageCard',
          themeColor: colorMap[ev.severity].toString(16).padStart(6, '0'),
          summary: ev.title,
          title: `Orb: ${ev.title}`,
          text: ev.detail,
        };
      } else {
        body = { source: 'orb', event: ev };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

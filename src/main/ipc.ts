import { dialog, ipcMain, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { BootstrapState, ExportRequest, UpdateStatus } from '../shared/types';
import { isValidIpv4, isValidIpv6 } from '../shared/cidr';
import {
  validateAlertRule,
  validateDiscoveryOptions,
  validateHostInput,
  validateDnsBenchmark,
  validateHostPatch,
  validateNumber,
  validateNetworkInput,
  validateNetworkPatch,
  validatePathMtuParams,
  validatePingParams,
  validatePortList,
  validateProbeUrl,
  validateSettingsPatch,
  validateTraceParams,
  validateWakeOnLan,
} from '../shared/validation';
import type { NativeBridge } from './nativeBridge';
import type { OrbDatabase } from './storage/database';
import type { AlertEngine } from './monitoring/alerts';
import type { ObservatoryManager } from './discovery/manager';
import type { MonitorScheduler } from './monitoring/scheduler';
import type { TraceManager } from './monitoring/traceroute';
import { probeHttpTiming, runDnsBenchmark } from './monitoring/probes';
import { sendWakeOnLan } from './discovery/wol';
import { generateExportContent } from './storage/exporter';
import { createDefaultProbe } from './discovery/manager';

/**
 * Starts a Windows tool and lets it go. A tool that can't be started (missing, or blocked by policy) reports
 * that as an 'error' event, which would take the whole app down if nothing listened for it.
 */
function launchDetachedTool(file: string, args: string[], onError: (err: Error) => void = () => {}): void {
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.on('error', onError);
  child.unref();
}

const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/;

function isSafeHostTarget(target: string): boolean {
  const t = target.trim();
  return isValidIpv4(t) || SAFE_HOST_RE.test(t);
}

// never[] lets handlers declare their own argument types; each one validates what it receives.
type IpcListener = (event: IpcMainInvokeEvent, ...args: never[]) => unknown;

export interface IpcDependencies {
  /** Only calls from Orb's own top-level renderer frame are answered. */
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  native: NativeBridge;
  db: OrbDatabase;
  alerts: AlertEngine;
  observatory: ObservatoryManager;
  scheduler: MonitorScheduler;
  tracer: TraceManager;
  getBootstrap: () => BootstrapState;
  broadcastState: (reason: string) => void;
  updater: {
    /** Looks for a new version now, even when automatic updates are off. */
    check: () => Promise<UpdateStatus>;
    /** Closes the app to install a downloaded update and reopen. False when nothing is waiting. */
    installNow: () => boolean;
  };
  windowControls: {
    minimize: () => void;
    toggleMaximize: () => boolean;
    close: () => void;
    toggleHud: () => boolean;
    focusMain: (hostId?: string) => void;
  };
}

export function registerIpcHandlers(deps: IpcDependencies): void {
  const { native, db, alerts, observatory, scheduler, tracer, getBootstrap, broadcastState, windowControls, isTrustedSender } = deps;

  const handle = (channel: string, listener: IpcListener) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) {
        throw new Error(`Blocked ${channel} from an untrusted frame`);
      }
      return listener(event, ...(args as never[]));
    });
  };

  handle('orb:bootstrap', () => getBootstrap());
  handle('orb:adapters:refresh', () => observatory.refreshAdapters(false));
  handle('orb:monitor:setPaused', (_ev, paused: boolean) => scheduler.setPaused(Boolean(paused)));

  handle('orb:network:add', (_ev, input: unknown) => observatory.addNetwork(validateNetworkInput(input)));
  handle('orb:network:update', (_ev, id: string, patch: unknown) => observatory.updateNetwork(id, validateNetworkPatch(patch)));
  handle('orb:network:delete', (_ev, id: string) => observatory.deleteNetwork(id));
  handle('orb:network:scan', (_ev, networkId: string, options?: unknown) =>
    observatory.scanNetwork(networkId, validateDiscoveryOptions(options)),
  );
  handle('orb:network:scanAll', (_ev, options?: unknown) => observatory.scanAllNetworks(validateDiscoveryOptions(options)));
  handle('orb:network:cancelScan', (_ev, networkId: unknown) => typeof networkId === 'string' && observatory.cancelScan(networkId));

  handle('orb:host:add', (_ev, raw: unknown) => {
    const input = validateHostInput(raw);
    const net = observatory.getNetworks().find((n) => n.id === input.networkId);
    if (!net) throw new Error('That network no longer exists');
    const probe = { ...createDefaultProbe(observatory.getSettings(), net.sourceIp), ...input.probe };
    const { host } = observatory.upsertHost(input.networkId, input.ip, {
      alias: input.alias,
      hostname: input.hostname,
      tags: input.tags,
      pinned: input.pinned ?? false,
      trusted: input.trusted ?? true,
      probe,
      discoveredBy: ['manual'],
    });
    scheduler.triggerHostNow(host.id);
    broadcastState('hosts');
    return host;
  });
  handle('orb:host:update', (_ev, id: string, patch: unknown) => observatory.updateHost(id, validateHostPatch(patch)));
  handle('orb:host:delete', (_ev, id: string) => observatory.deleteHost(id));
  handle('orb:host:deepScan', (_ev, hostId: string, customPorts?: unknown) =>
    observatory.deepScanHost(hostId, validatePortList(customPorts)),
  );
  handle('orb:host:pingNow', (_ev, hostId: string) => {
    scheduler.triggerHostNow(hostId);
  });
  handle('orb:host:history', (_ev, hostId: string, hours: unknown = 1) => {
    const since = Date.now() - validateNumber(hours, 'History window (hours)', 0.05, 24 * 400) * 3600 * 1000;
    const fromDb = db.getHostHistory(hostId, since, 500);
    if (fromDb.length > 0) return fromDb;
    const h = observatory.getHost(hostId);
    return h ? h.recentSamples.filter((s) => s.t >= since) : [];
  });
  handle('orb:host:rollups', (_ev, hostId: unknown, days: unknown = 7) => {
    if (typeof hostId !== 'string') return [];
    return db.getHostRollups(hostId, Date.now() - validateNumber(days, 'History window (days)', 1, 730) * 24 * 3600 * 1000);
  });
  handle('orb:host:wol', (_ev, rawMac: unknown, rawBroadcast?: unknown) => {
    let target: { mac: string; broadcastAddress?: string };
    try {
      target = validateWakeOnLan(rawMac, rawBroadcast);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    return sendWakeOnLan(target.mac, target.broadcastAddress);
  });

  handle('orb:diag:ping', async (_ev, raw: unknown) => {
    const params = validatePingParams(raw);
    const count = Math.max(1, Math.min(20, params.count ?? 4));
    const results = [];
    for (let i = 0; i < count; i++) {
      const r = await native.ping({
        target: params.target,
        sourceIp: params.sourceIp,
        timeoutMs: params.timeoutMs ?? 1200,
        payloadSize: params.payloadSize ?? 32,
        ttl: params.ttl ?? 128,
        dontFragment: Boolean(params.dontFragment),
      });
      results.push(r);
      if (i + 1 < count) {
        await new Promise((res) => setTimeout(res, 180));
      }
    }
    return results;
  });

  handle('orb:diag:traceStart', (_ev, raw: unknown) => tracer.startSession(validateTraceParams(raw)));
  handle('orb:diag:traceStop', (_ev, sessionId: string) => tracer.stopSession(sessionId));
  handle('orb:diag:pathMtu', (_ev, raw: unknown) => tracer.runPathMtu(validatePathMtuParams(raw)));
  handle('orb:diag:http', (_ev, url: unknown, timeoutMs?: unknown) =>
    probeHttpTiming(validateProbeUrl(url), timeoutMs === undefined ? 4500 : validateNumber(timeoutMs, 'Timeout (ms)', 500, 30_000)),
  );
  handle('orb:diag:dnsBenchmark', (_ev, rawDomain: unknown, rawType?: unknown) => {
    const { domain, recordType } = validateDnsBenchmark(rawDomain, rawType);
    const localDns = observatory
      .getAdapters()
      .filter((a) => a.status === 'Up')
      .flatMap((a) => a.dnsServers);
    return runDnsBenchmark(domain || 'cloudflare.com', recordType || 'A', localDns);
  });

  handle('orb:alerts:upsertRule', (_ev, rule: unknown) => {
    const rules = alerts.upsertRule(validateAlertRule(rule));
    broadcastState('alerts');
    return rules;
  });
  handle('orb:alerts:deleteRule', (_ev, id: string) => {
    const rules = alerts.deleteRule(id);
    broadcastState('alerts');
    return rules;
  });
  handle('orb:events:ackAll', () => {
    const evs = alerts.acknowledgeAll();
    broadcastState('events');
    return evs;
  });
  handle('orb:events:clear', () => {
    alerts.clearEvents();
    broadcastState('events');
  });
  handle('orb:alerts:testWebhook', async () => {
    const settings = observatory.getSettings();
    if (!settings.webhookUrl) return { ok: false, error: 'No webhook URL configured' };
    return alerts.sendWebhook(settings.webhookUrl, settings.webhookFormat, {
      id: 'test-webhook',
      timestamp: Date.now(),
      severity: 'info',
      kind: 'scan_completed',
      title: 'Orb Webhook Test Successful',
      detail: `Test telemetry alert dispatched from ${os.hostname()} (${os.release()})`,
      acknowledged: true,
    });
  });

  handle('orb:snapshot:create', (_ev, name: string, networkId?: string) => observatory.createSnapshot(name, networkId));
  handle('orb:snapshot:delete', (_ev, id: string) => observatory.deleteSnapshot(id));
  handle('orb:snapshot:diff', (_ev, snapshotId: string) => observatory.diffSnapshot(snapshotId));

  handle('orb:settings:update', (_ev, patch: unknown) => {
    const clean = validateSettingsPatch(patch);
    const turnedOnUpdates = clean.autoUpdate === true && !observatory.getSettings().autoUpdate;
    const settings = observatory.updateSettings(clean);
    if (turnedOnUpdates) void deps.updater.check();
    return settings;
  });
  handle('orb:update:check', () => deps.updater.check());
  handle('orb:update:install', () => deps.updater.installNow());
  handle('orb:storage:stats', () => db.getStorageStats());
  handle('orb:storage:prune', (_ev, hours: unknown) =>
    db.pruneHistory(validateNumber(hours, 'Retention (hours)', 1, 24 * 365), observatory.getSettings().rollupRetentionDays),
  );

  handle('orb:export', async (_ev, req: ExportRequest) => {
    const { content, extension } = generateExportContent(req, observatory.getNetworks(), observatory.getHosts(), alerts.getEvents());
    const dateStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export Orb Telemetry Report',
      defaultPath: `orb-report-${dateStamp}.${extension}`,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, content, 'utf8');
    return { saved: true, filePath };
  });

  handle('orb:win:launchTool', async (_ev, params: { tool: 'rdp' | 'ssh' | 'smb' | 'http' | 'https'; target: string; port?: number }) => {
    const target = typeof params?.target === 'string' ? params.target.trim() : '';
    // IPv6 literals only for tools that take one as-is; Explorer and mstsc don't. No zone ids: they'd need escaping.
    const v6 = isValidIpv6(target) && !target.includes('%');
    if (v6 && !['http', 'https', 'ssh'].includes(params.tool)) {
      return { ok: false, error: `${params.tool.toUpperCase()} doesn't take IPv6 addresses here; use the IPv4 address or name` };
    }
    if (!v6 && !isSafeHostTarget(target)) {
      return { ok: false, error: 'Invalid host target' };
    }
    if (params.port !== undefined && !(Number.isInteger(params.port) && params.port >= 1 && params.port <= 65535)) {
      return { ok: false, error: 'Invalid port' };
    }

    try {
      if (params.tool === 'http' || params.tool === 'https') {
        const portSuffix = params.port && params.port !== 80 && params.port !== 443 ? `:${params.port}` : '';
        await shell.openExternal(`${params.tool}://${v6 ? `[${target}]` : target}${portSuffix}`);
        return { ok: true };
      }
      if (params.tool === 'rdp') {
        const vArg = params.port && params.port !== 3389 ? `${target}:${params.port}` : target;
        launchDetachedTool('mstsc.exe', [`/v:${vArg}`]);
        return { ok: true };
      }
      if (params.tool === 'smb') {
        launchDetachedTool('explorer.exe', [`\\\\${target}`]);
        return { ok: true };
      }
      if (params.tool === 'ssh') {
        const sshArgs = params.port && params.port !== 22 ? ['-p', String(params.port), target] : [target];
        // Windows Terminal when it is installed, otherwise a PowerShell window.
        launchDetachedTool('wt.exe', ['ssh', ...sshArgs], () => {
          launchDetachedTool('powershell.exe', ['-NoExit', '-Command', `ssh ${sshArgs.join(' ')}`]);
        });
        return { ok: true };
      }
      return { ok: false, error: 'Unsupported tool' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handle('orb:win:minimize', () => windowControls.minimize());
  handle('orb:win:toggleMaximize', () => windowControls.toggleMaximize());
  handle('orb:win:close', () => windowControls.close());
  handle('orb:win:toggleHud', () => windowControls.toggleHud());
  handle('orb:win:focusMain', (_ev, hostId?: string) => windowControls.focusMain(hostId));
}

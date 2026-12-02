import { dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type {
  AlertRule,
  AppSettings,
  BootstrapState,
  DiscoveryOptions,
  ExportRequest,
  HostRecord,
  NetworkGroup,
  NetworkKind,
  ProbeConfig,
} from '../shared/types';
import { isValidIpv4 } from '../shared/cidr';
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

const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/;

function isSafeHostTarget(target: string): boolean {
  const t = target.trim();
  return isValidIpv4(t) || SAFE_HOST_RE.test(t);
}

export interface IpcDependencies {
  native: NativeBridge;
  db: OrbDatabase;
  alerts: AlertEngine;
  observatory: ObservatoryManager;
  scheduler: MonitorScheduler;
  tracer: TraceManager;
  getBootstrap: () => BootstrapState;
  broadcastState: (reason: string) => void;
  windowControls: {
    minimize: () => void;
    toggleMaximize: () => boolean;
    close: () => void;
    toggleHud: () => boolean;
    focusMain: (hostId?: string) => void;
  };
}

export function registerIpcHandlers(deps: IpcDependencies): void {
  const { native, db, alerts, observatory, scheduler, tracer, getBootstrap, broadcastState, windowControls } = deps;

  ipcMain.handle('orb:bootstrap', () => getBootstrap());
  ipcMain.handle('orb:adapters:refresh', () => observatory.refreshAdapters(false));
  ipcMain.handle('orb:monitor:setPaused', (_ev, paused: boolean) => scheduler.setPaused(Boolean(paused)));

  ipcMain.handle(
    'orb:network:add',
    (
      _ev,
      input: {
        name: string;
        kind: NetworkKind;
        cidr: string;
        color?: string;
        sourceIp?: string;
        autoScanMinutes?: number;
        customTargets?: string[];
      },
    ) => observatory.addNetwork(input),
  );
  ipcMain.handle('orb:network:update', (_ev, id: string, patch: Partial<NetworkGroup>) => observatory.updateNetwork(id, patch));
  ipcMain.handle('orb:network:delete', (_ev, id: string) => observatory.deleteNetwork(id));
  ipcMain.handle('orb:network:scan', (_ev, networkId: string, options?: Partial<DiscoveryOptions>) =>
    observatory.scanNetwork(networkId, options),
  );
  ipcMain.handle('orb:network:scanAll', (_ev, options?: Partial<DiscoveryOptions>) => observatory.scanAllNetworks(options));

  ipcMain.handle(
    'orb:host:add',
    (
      _ev,
      input: {
        networkId: string;
        ip: string;
        alias?: string;
        hostname?: string;
        tags?: string[];
        probe?: Partial<ProbeConfig>;
        pinned?: boolean;
        trusted?: boolean;
      },
    ) => {
      const net = observatory.getNetworks().find((n) => n.id === input.networkId);
      const probe = { ...createDefaultProbe(observatory.getSettings(), net?.sourceIp), ...(input.probe || {}) };
      const { host } = observatory.upsertHost(input.networkId, input.ip, {
        alias: input.alias,
        hostname: input.hostname,
        tags: input.tags || [],
        pinned: input.pinned ?? false,
        trusted: input.trusted ?? true,
        probe,
        discoveredBy: ['manual'],
      });
      scheduler.triggerHostNow(host.id);
      broadcastState('hosts');
      return host;
    },
  );
  ipcMain.handle('orb:host:update', (_ev, id: string, patch: Partial<HostRecord>) => observatory.updateHost(id, patch));
  ipcMain.handle('orb:host:delete', (_ev, id: string) => observatory.deleteHost(id));
  ipcMain.handle('orb:host:deepScan', (_ev, hostId: string, customPorts?: number[]) => observatory.deepScanHost(hostId, customPorts));
  ipcMain.handle('orb:host:pingNow', (_ev, hostId: string) => {
    scheduler.triggerHostNow(hostId);
  });
  ipcMain.handle('orb:host:history', (_ev, hostId: string, hours = 1) => {
    const since = Date.now() - Math.max(0.05, hours) * 3600 * 1000;
    const fromDb = db.getHostHistory(hostId, since, 500);
    if (fromDb.length > 0) return fromDb;
    const h = observatory.getHost(hostId);
    return h ? h.recentSamples.filter((s) => s.t >= since) : [];
  });
  ipcMain.handle('orb:host:wol', (_ev, mac: string, broadcastAddress?: string) => sendWakeOnLan(mac, broadcastAddress));

  ipcMain.handle(
    'orb:diag:ping',
    async (
      _ev,
      params: {
        target: string;
        sourceIp?: string;
        timeoutMs?: number;
        payloadSize?: number;
        ttl?: number;
        dontFragment?: boolean;
        count?: number;
      },
    ) => {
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
    },
  );

  ipcMain.handle(
    'orb:diag:traceStart',
    (_ev, params: { target: string; sourceIp?: string; maxHops?: number; intervalMs?: number; payloadSize?: number }) =>
      tracer.startSession(params),
  );
  ipcMain.handle('orb:diag:traceStop', (_ev, sessionId: string) => tracer.stopSession(sessionId));
  ipcMain.handle('orb:diag:pathMtu', (_ev, params: { target: string; sourceIp?: string; maxMtu?: number }) =>
    tracer.runPathMtu(params),
  );
  ipcMain.handle('orb:diag:http', (_ev, url: string, timeoutMs?: number) => probeHttpTiming(url, timeoutMs ?? 4500));
  ipcMain.handle('orb:diag:dnsBenchmark', (_ev, domain: string, recordType?: 'A' | 'AAAA' | 'TXT' | 'MX') => {
    const localDns = observatory
      .getAdapters()
      .filter((a) => a.status === 'Up')
      .flatMap((a) => a.dnsServers);
    return runDnsBenchmark(domain || 'cloudflare.com', recordType || 'A', localDns);
  });

  ipcMain.handle('orb:alerts:upsertRule', (_ev, rule: AlertRule) => {
    const rules = alerts.upsertRule(rule);
    broadcastState('alerts');
    return rules;
  });
  ipcMain.handle('orb:alerts:deleteRule', (_ev, id: string) => {
    const rules = alerts.deleteRule(id);
    broadcastState('alerts');
    return rules;
  });
  ipcMain.handle('orb:events:ackAll', () => {
    const evs = alerts.acknowledgeAll();
    broadcastState('events');
    return evs;
  });
  ipcMain.handle('orb:events:clear', () => {
    alerts.clearEvents();
    broadcastState('events');
  });
  ipcMain.handle('orb:alerts:testWebhook', async () => {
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

  ipcMain.handle('orb:snapshot:create', (_ev, name: string, networkId?: string) => observatory.createSnapshot(name, networkId));
  ipcMain.handle('orb:snapshot:delete', (_ev, id: string) => observatory.deleteSnapshot(id));
  ipcMain.handle('orb:snapshot:diff', (_ev, snapshotId: string) => observatory.diffSnapshot(snapshotId));

  ipcMain.handle('orb:settings:update', (_ev, patch: Partial<AppSettings>) => observatory.updateSettings(patch));
  ipcMain.handle('orb:storage:stats', () => db.getStorageStats());
  ipcMain.handle('orb:storage:prune', (_ev, hours: number) => db.pruneHistory(hours));

  ipcMain.handle('orb:export', async (_ev, req: ExportRequest) => {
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

  ipcMain.handle('orb:win:launchTool', async (_ev, params: { tool: 'rdp' | 'ssh' | 'smb' | 'http' | 'https'; target: string; port?: number }) => {
    const target = params.target.trim();
    if (!isSafeHostTarget(target)) {
      return { ok: false, error: 'Invalid host target' };
    }

    try {
      if (params.tool === 'http' || params.tool === 'https') {
        const portSuffix = params.port && params.port !== 80 && params.port !== 443 ? `:${params.port}` : '';
        await shell.openExternal(`${params.tool}://${target}${portSuffix}`);
        return { ok: true };
      }
      if (params.tool === 'rdp') {
        const vArg = params.port && params.port !== 3389 ? `${target}:${params.port}` : target;
        spawn('mstsc.exe', [`/v:${vArg}`], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true };
      }
      if (params.tool === 'smb') {
        spawn('explorer.exe', [`\\\\${target}`], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true };
      }
      if (params.tool === 'ssh') {
        const sshArgs = params.port && params.port !== 22 ? ['-p', String(params.port), target] : [target];
        const wt = spawn('wt.exe', ['ssh', ...sshArgs], { detached: true, stdio: 'ignore' });
        wt.on('error', () => {
          spawn('powershell.exe', ['-NoExit', '-Command', `ssh ${sshArgs.join(' ')}`], { detached: true, stdio: 'ignore' }).unref();
        });
        wt.unref();
        return { ok: true };
      }
      return { ok: false, error: 'Unsupported tool' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('orb:win:minimize', () => windowControls.minimize());
  ipcMain.handle('orb:win:toggleMaximize', () => windowControls.toggleMaximize());
  ipcMain.handle('orb:win:close', () => windowControls.close());
  ipcMain.handle('orb:win:toggleHud', () => windowControls.toggleHud());
  ipcMain.handle('orb:win:focusMain', (_ev, hostId?: string) => windowControls.focusMain(hostId));
}

import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, net, screen, session, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import type { BootstrapState, GlobalSummary } from '../shared/types';
import { NativeBridge } from './nativeBridge';
import { OrbDatabase } from './storage/database';
import { AlertEngine } from './monitoring/alerts';
import { ObservatoryManager } from './discovery/manager';
import { MonitorScheduler } from './monitoring/scheduler';
import { TraceManager } from './monitoring/traceroute';
import { registerIpcHandlers } from './ipc';
import { launchDetached } from './updater/launch';
import { isPerUserInstall, isProcessRunning } from './updater/windows';
import { Updater, parseUpdateConfig, resolveUpdateChannel } from './updater/updater';
import { StartupTimer, runStartup } from './startup';
import { createRendererUrlCheck, hardenSession, installAppHardening, isTrustedIpcSender } from './security';

// Single instance lock on Windows
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// A Microsoft Store (MSIX) install already has an app ID from its package; overriding it there
// detaches the process from that identity, which can break toasts and taskbar grouping.
if (!process.windowsStore) app.setAppUserModelId('com.analogproblems.orb');

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let lastTrayState: 'ok' | 'warn' | 'crit' = 'ok';

let native: NativeBridge;
let db: OrbDatabase;
let alerts: AlertEngine;
let observatory: ObservatoryManager;
let scheduler: MonitorScheduler;
let tracer: TraceManager;
let updater: Updater;

// When each launch step happened, counted from the creation of the process (so it includes loading Electron).
const startupTimer = new StartupTimer(app.getVersion(), process.getCreationTime() ?? Date.now());

/** How long after launch the main thread is watched for stalls and the timing file is kept up to date. */
const STARTUP_WATCH_MS = 45_000;
const STARTUP_BEAT_MS = 50;

/** Leaves the last launch's timings beside the app's data, once the window is up and discovery is done. */
function saveStartupTiming(): void {
  if (!startupTimer.has('windowShown', 'discoveryDone')) return;
  writeStartupTiming();
}

function writeStartupTiming(): void {
  // Not worth holding anything up for, or failing over. Renamed into place so a reader never sees half a file.
  const file = path.join(app.getPath('userData'), 'startup-timing.json');
  void fs.promises
    .writeFile(`${file}.tmp`, JSON.stringify(startupTimer.report(), null, 2))
    .then(() => fs.promises.rename(`${file}.tmp`, file))
    .catch(() => undefined);
}

/**
 * Watches the launch for the things that leave a window blank: a main thread that stops answering, and a
 * graphics or page process that dies. Writes the finished picture once the watch is over.
 */
function watchStartup(): void {
  // The first beat is taken now, so that a launch step that blocks before the timer first fires still counts.
  startupTimer.beat(STARTUP_BEAT_MS);
  const beat = setInterval(() => startupTimer.beat(STARTUP_BEAT_MS), STARTUP_BEAT_MS);
  app.on('child-process-gone', (_event, details) => {
    startupTimer.note(`${details.type} process gone: ${details.reason} (exit code ${details.exitCode})`);
  });
  app.on('render-process-gone', (_event, _contents, details) => {
    startupTimer.note(`page process gone: ${details.reason} (exit code ${details.exitCode})`);
  });
  let finished = false;
  // Closing Orb before the watch is over still leaves what was seen so far.
  app.once('before-quit', () => {
    if (finished) return;
    try {
      fs.writeFileSync(path.join(app.getPath('userData'), 'startup-timing.json'), JSON.stringify(startupTimer.report(), null, 2));
    } catch {
      // Not worth failing a quit over.
    }
  });
  setTimeout(() => {
    finished = true;
    clearInterval(beat);
    try {
      const gpu = app.getGPUFeatureStatus();
      startupTimer.note(`graphics: compositing ${gpu.gpu_compositing}, rasterization ${gpu.rasterization}, webgl ${gpu.webgl}`);
    } catch {
      // The report is still worth having without it.
    }
    writeStartupTiming();
  }, STARTUP_WATCH_MS).unref();
}

/** The update feed and signing key a release build writes into package.json; absent in other builds. */
function readUpdateConfig() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { updates?: unknown };
    return parseUpdateConfig(pkg.updates);
  } catch {
    return null;
  }
}

function createUpdater(isEnabled: () => boolean): Updater {
  const config = readUpdateConfig();
  const installDir = path.dirname(process.execPath);
  return new Updater({
    channel: resolveUpdateChannel({
      platform: process.platform,
      isPackaged: app.isPackaged,
      windowsStore: Boolean(process.windowsStore),
      config,
      installDir,
    }),
    config,
    currentVersion: app.getVersion(),
    dir: path.join(app.getPath('userData'), 'updates'),
    installDir,
    // Chromium's network stack, so the user's system proxy settings apply.
    fetch: ((input: string | URL, init?: RequestInit) => net.fetch(String(input), init)) as typeof fetch,
    launchInstaller: launchDetached,
    isPerUserInstall,
    isProcessRunning,
    isEnabled,
    onStatus: () => {
      if (scheduler) broadcast('orb:state:sync', { reason: 'update', state: getBootstrap() });
    },
  });
}

function resolveAsset(filename: string): string {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'assets', filename) : '',
    path.resolve(__dirname, '../assets', filename),
    path.resolve(process.cwd(), 'dist/assets', filename),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[candidates.length - 1];
}

function getRendererUrl(hash = ''): string {
  const devUrl = process.env.ORB_DEV_URL;
  if (devUrl) return `${devUrl}${hash}`;
  const indexHtml = path.resolve(__dirname, '../renderer/index.html');
  return `${pathToFileURL(indexHtml).href}${hash}`;
}

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.webContents.send(channel, payload);
  }
}

function getBootstrap(): BootstrapState {
  return {
    version: app.getVersion(),
    hostname: os.hostname(),
    osVersion: `Windows ${os.release()}`,
    paused: scheduler.isPaused(),
    adapters: observatory.getAdapters(),
    networks: observatory.getNetworks(),
    hosts: observatory.getHosts(),
    events: alerts.getEvents(),
    alertRules: alerts.getRules(),
    snapshots: observatory.getSnapshots(),
    settings: observatory.getSettings(),
    summary: scheduler.getSummary(),
    tailscaleAvailable: observatory.isTailscaleAvailable(),
    tailscaleError: observatory.getTailscaleError(),
    engine: native.getStatus(),
    update: updater.getStatus(),
  };
}

function updateTrayFromSummary(summary: GlobalSummary): void {
  if (!tray) return;
  const nextState: 'ok' | 'warn' | 'crit' = summary.offlineHosts > 0 ? 'crit' : summary.degradedHosts > 0 ? 'warn' : 'ok';

  if (nextState !== lastTrayState) {
    lastTrayState = nextState;
    const iconFile = nextState === 'crit' ? 'tray-crit.png' : nextState === 'warn' ? 'tray-warn.png' : 'tray-ok.png';
    const iconPath = resolveAsset(iconFile);
    if (fs.existsSync(iconPath)) {
      tray.setImage(nativeImage.createFromPath(iconPath));
    }
  }

  const avgTxt = summary.avgRttMs !== null ? `${summary.avgRttMs}ms` : '—';
  tray.setToolTip(
    `Orb • ${summary.onlineHosts} online · ${summary.degradedHosts} degraded · ${summary.offlineHosts} offline · Avg ${avgTxt}`,
  );
}

function createMainWindow(): BrowserWindow {
  const iconPath = resolveAsset('orb.ico');
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    backgroundColor: '#07090d',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    startupTimer.mark('windowShown');
    saveStartupTiming();
  });

  win.webContents.once('dom-ready', () => startupTimer.mark('pageDomReady'));
  win.webContents.once('did-finish-load', () => startupTimer.mark('pageLoaded'));

  win.on('close', (e) => {
    if (!isQuitting && observatory?.getSettings().minimizeToTray) {
      e.preventDefault();
      win.hide();
    }
  });

  void win.loadURL(getRendererUrl());
  return win;
}

function toggleMiniHud(): boolean {
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.close();
    hudWindow = null;
    return false;
  }

  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workArea;
  const hudW = 360;
  const hudH = 216;

  hudWindow = new BrowserWindow({
    width: hudW,
    height: hudH,
    x: Math.max(16, width - hudW - 20),
    y: Math.max(16, height - hudH - 20),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });

  hudWindow.on('closed', () => {
    hudWindow = null;
  });

  void hudWindow.loadURL(getRendererUrl('#/hud'));
  return true;
}

function setupTray(): void {
  const iconPath = resolveAsset('tray-ok.png');
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip('Orb — Multi-Network Telemetry Observatory');

  const buildMenu = () =>
    Menu.buildFromTemplate([
      {
        label: 'Open Orb Observatory',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: hudWindow && !hudWindow.isDestroyed() ? 'Close Floating Mini-HUD' : 'Open Floating Mini-HUD',
        click: () => {
          toggleMiniHud();
          tray?.setContextMenu(buildMenu());
        },
      },
      { type: 'separator' },
      {
        label: 'Sweep All Active Networks',
        click: () => void observatory.scanAllNetworks(),
      },
      {
        label: scheduler.isPaused() ? 'Resume Monitoring' : 'Pause Monitoring',
        click: () => {
          scheduler.setPaused(!scheduler.isPaused());
          tray?.setContextMenu(buildMenu());
        },
      },
      { type: 'separator' },
      {
        label: 'Quit Orb',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

  tray.setContextMenu(buildMenu());
  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) mainWindow.focus();
      else mainWindow.show();
    }
  });
}

function reportStartupFailure(err: unknown): void {
  dialog.showErrorBox('Orb could not start', err instanceof Error ? err.stack || err.message : String(err));
  app.quit();
}

const isRendererUrl = createRendererUrlCheck(getRendererUrl());
installAppHardening(app, isRendererUrl, (url) => void shell.openExternal(url));

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app
  .whenReady()
  .then(async () => {
    // A second copy is already on its way out (see the lock above). It must not open the database or run a
    // waiting update, which would close the copy that is in use.
    if (!gotLock) return;
    startupTimer.mark('appReady');
    watchStartup();
    hardenSession(session.defaultSession);
    const dataDir = path.join(app.getPath('userData'), 'data');
    db = new OrbDatabase(dataDir);
    startupTimer.mark('databaseOpen');

    // Before the probe engine starts and holds files in the install folder open: if an update was downloaded
    // earlier and never got installed, install it now and reopen on the new version.
    updater = createUpdater(() => (observatory ? observatory.getSettings() : db.loadSettings()).autoUpdate);
    if (updater.applyPendingAtStartup()) {
      app.quit();
      return;
    }
    startupTimer.mark('pendingUpdateChecked');

    native = new NativeBridge();
    // start() records a failure instead of throwing, so the window still opens and can explain it.
    native.start();

    alerts = new AlertEngine(
      db,
      () => observatory.getSettings(),
      (event, notifyWindows, playSound) => {
        broadcast('orb:event:new', { event, playSound });
        if (notifyWindows && Notification.isSupported()) {
          const iconPath = resolveAsset('orb-256.png');
          const notif = new Notification({
            title: `Orb · ${event.title}`,
            body: event.detail,
            icon: fs.existsSync(iconPath) ? iconPath : undefined,
            silent: !playSound,
          });
          notif.on('click', () => {
            if (mainWindow) {
              mainWindow.show();
              mainWindow.focus();
              if (event.hostId) mainWindow.webContents.send('orb:focus:host', event.hostId);
            }
          });
          notif.show();
        }
      },
    );

    observatory = new ObservatoryManager(
      native,
      db,
      alerts,
      (reason) => {
        broadcast('orb:state:sync', { reason, state: getBootstrap() });
      },
      (net) => {
        broadcast('orb:scan:progress', net);
      },
    );

    scheduler = new MonitorScheduler(native, db, alerts, observatory, (tick) => {
      broadcast('orb:telemetry:tick', tick);
      updateTrayFromSummary(tick.summary);
    });

    // Tell the user when the probe engine stops or comes back, once per change.
    let engineWasOk = native.getStatus().ok;
    if (!engineWasOk) {
      alerts.emitEvent({
        severity: 'critical',
        kind: 'engine_status',
        title: 'Native probe engine unavailable',
        detail: native.getStatus().error || 'The Win32 probe engine is not running. Pings, ARP sweeps and traces are paused.',
      });
    }
    native.onStatusChange((status) => {
      if (status.ok === engineWasOk) return;
      engineWasOk = status.ok;
      alerts.emitEvent({
        severity: status.ok ? 'recovery' : 'critical',
        kind: 'engine_status',
        title: status.ok ? 'Native probe engine running again' : 'Native probe engine stopped',
        detail: status.ok ? 'Pings, ARP sweeps and traces have resumed.' : status.error || 'The Win32 probe engine stopped responding.',
        notifyWindows: !status.ok,
      });
      broadcast('orb:state:sync', { reason: 'engine', state: getBootstrap() });
    });

    tracer = new TraceManager(native, (state) => {
      broadcast('orb:trace:update', state);
    });

    registerIpcHandlers({
      isTrustedSender: (event) => isTrustedIpcSender(event, isRendererUrl),
      native,
      db,
      alerts,
      observatory,
      scheduler,
      tracer,
      getBootstrap: () => {
        // The first request comes from the page once its script is running; the answer is what it draws.
        startupTimer.mark('firstStateRequested');
        return getBootstrap();
      },
      broadcastState: (reason) => broadcast('orb:state:sync', { reason, state: getBootstrap() }),
      updater: {
        check: () => updater.checkNow({ force: true }),
        installNow: () => {
          if (!updater.requestInstallNow()) return false;
          isQuitting = true;
          app.quit();
          return true;
        },
      },
      windowControls: {
        minimize: () => mainWindow?.minimize(),
        toggleMaximize: () => {
          if (!mainWindow) return false;
          if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
            return false;
          }
          mainWindow.maximize();
          return true;
        },
        close: () => {
          if (observatory.getSettings().minimizeToTray && !isQuitting) {
            mainWindow?.hide();
          } else {
            isQuitting = true;
            app.quit();
          }
        },
        toggleHud: () => toggleMiniHud(),
        focusMain: (hostId?: string) => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
            if (hostId) mainWindow.webContents.send('orb:focus:host', hostId);
          }
        },
      },
    });

    // The window opens on the saved state straight away. Reading adapters, Tailscale and the ARP cache can
    // take seconds, so it happens behind the open window, which is sent the result when it lands.
    const background = runStartup({
      openWindow: () => {
        mainWindow = createMainWindow();
        setupTray();
        startupTimer.mark('windowCreated');
      },
      discover: () => {
        startupTimer.mark('discoveryStarted');
        return observatory.initialize();
      },
      onDiscoverError: (err) => {
        startupTimer.mark('discoveryFailed');
        // Keep going: an empty observatory with a visible error beats one that never starts.
        alerts.emitEvent({
          severity: 'critical',
          kind: 'engine_status',
          title: 'Orb started with errors',
          detail: `Network setup failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      },
      startMonitoring: () => {
        startupTimer.mark('discoveryDone');
        saveStartupTiming();
        broadcast('orb:state:sync', { reason: 'startup', state: getBootstrap() });
        scheduler.start();

        // Stream live NIC throughput counter updates to renderer every 2s
        setInterval(() => {
          broadcast('orb:adapters:update', observatory.getAdapters());
        }, 2000);

        updater.start();
        startupTimer.mark('updaterStarted');
      },
      isQuitting: () => isQuitting,
    });
    // Not awaited: this handler is done once the window is open. A failure in the background still ends up
    // in the same error box as one before it.
    background.catch(reportStartupFailure);
  })
  .catch(reportStartupFailure);

app.on('before-quit', () => {
  isQuitting = true;
  updater?.stop();
  tracer?.stopAll();
  scheduler?.stop();
  observatory?.stop();
  native?.stop();
  db?.close();
});

// Everything is shut down by now, so a downloaded update can replace the files without anyone noticing.
app.on('will-quit', () => {
  if (!updater) return;
  const installing = updater.applyOnQuit();
  // "Restart and update now" must always bring the app back, even if the installer could not be started.
  if (!installing && updater.restartRequested()) app.relaunch();
});

app.on('window-all-closed', () => {
  if (!observatory?.getSettings().minimizeToTray || isQuitting) {
    app.quit();
  }
});

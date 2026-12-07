import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AlertRule,
  AppSettings,
  BootstrapState,
  EngineStatus,
  UpdateStatus,
  GlobalSummary,
  HostRecord,
  NetworkAdapterInfo,
  NetworkGroup,
  NetworkSnapshot,
  OrbEvent,
  TraceSessionState,
  ViewId,
} from '@shared/types';
import { playTelemetryCue } from '../utils/audio';

export interface ToastItem {
  id: string;
  event: OrbEvent;
}

export function useOrbStore() {
  const [loaded, setLoaded] = useState(false);
  const [version, setVersion] = useState('0.1.0');
  const [hostname, setHostname] = useState('');
  const [osVersion, setOsVersion] = useState('Windows');
  const [paused, setPaused] = useState(false);
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [networks, setNetworks] = useState<NetworkGroup[]>([]);
  const [hosts, setHosts] = useState<HostRecord[]>([]);
  const [events, setEvents] = useState<OrbEvent[]>([]);
  const [alertRules, setAlertRules] = useState<AlertRule[]>([]);
  const [snapshots, setSnapshots] = useState<NetworkSnapshot[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [summary, setSummary] = useState<GlobalSummary>({
    totalHosts: 0,
    onlineHosts: 0,
    degradedHosts: 0,
    offlineHosts: 0,
    unknownHosts: 0,
    avgRttMs: null,
    activeNetworks: 0,
    activeScans: 0,
    totalTxBps: 0,
    totalRxBps: 0,
    unacknowledgedAlerts: 0,
  });
  const [tailscaleAvailable, setTailscaleAvailable] = useState(false);
  const [tailscaleError, setTailscaleError] = useState<string | undefined>(undefined);
  const [engine, setEngine] = useState<EngineStatus>({ ok: true });
  const [update, setUpdate] = useState<UpdateStatus>({ channel: 'none', state: 'idle' });

  const [activeView, setActiveView] = useState<ViewId>('radar');
  const [selectedNetworkId, setSelectedNetworkId] = useState<string | null>(null);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [compareHostIds, setCompareHostIds] = useState<string[]>([]);
  const [traceState, setTraceState] = useState<TraceSessionState | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [hudOpen, setHudOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [addNetworkOpen, setAddNetworkOpen] = useState(false);
  const [editingNetwork, setEditingNetwork] = useState<NetworkGroup | null>(null);
  const [addHostOpen, setAddHostOpen] = useState(false);
  const [lastPulseMap, setLastPulseMap] = useState<Record<string, number>>({});

  const settingsRef = useRef<AppSettings | null>(null);

  const applyBootstrap = useCallback((state: BootstrapState) => {
    setVersion(state.version);
    setHostname(state.hostname);
    setOsVersion(state.osVersion);
    setPaused(state.paused);
    setAdapters(state.adapters);
    setNetworks(state.networks);
    setHosts(state.hosts);
    setEvents(state.events);
    setAlertRules(state.alertRules);
    setSnapshots(state.snapshots);
    setSettings(state.settings);
    settingsRef.current = state.settings;
    setSummary(state.summary);
    setTailscaleAvailable(state.tailscaleAvailable);
    setTailscaleError(state.tailscaleError);
    setEngine(state.engine ?? { ok: true });
    setUpdate(state.update ?? { channel: 'none', state: 'idle' });
    document.documentElement.setAttribute('data-theme', state.settings.theme || 'obsidian');
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!window.orb) return;

    void window.orb.getBootstrap().then(applyBootstrap);

    const unsubTick = window.orb.onTelemetryTick((tick) => {
      setPaused(tick.paused);
      setSummary(tick.summary);
      if (tick.hostUpdates.length === 0) return;

      const updateMap = new Map(tick.hostUpdates.map((u) => [u.id, u]));
      const now = tick.timestamp;
      setLastPulseMap((prev) => {
        const next = { ...prev };
        for (const u of tick.hostUpdates) next[u.id] = now;
        return next;
      });

      setHosts((prev) =>
        prev.map((h) => {
          const u = updateMap.get(h.id);
          if (!u) return h;
          const samples = u.latestSample ? [...h.recentSamples, u.latestSample] : h.recentSamples;
          if (samples.length > 180) samples.shift();
          return {
            ...h,
            status: u.status,
            stats: u.stats,
            recentSamples: samples,
          };
        }),
      );
    });

    const unsubSync = window.orb.onStateSync(({ state }) => {
      applyBootstrap(state);
    });

    const unsubScan = window.orb.onScanProgress((net) => {
      setNetworks((prev) => prev.map((n) => (n.id === net.id ? net : n)));
    });

    const unsubAdapters = window.orb.onAdaptersUpdate((fresh) => {
      setAdapters(fresh);
    });

    const unsubEvent = window.orb.onEvent(({ event, playSound }) => {
      setEvents((prev) => [event, ...prev].slice(0, 350));
      if (event.severity === 'critical' || event.severity === 'warning' || event.severity === 'recovery') {
        const toastId = event.id;
        setToasts((prev) => [{ id: toastId, event }, ...prev].slice(0, 4));
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== toastId));
        }, 5500);
      }
      if (playSound && settingsRef.current?.soundEnabled) {
        playTelemetryCue(event.severity, settingsRef.current.soundVolume);
      }
    });

    const unsubTrace = window.orb.onTraceUpdate((st) => {
      setTraceState(st);
    });

    const unsubFocus = window.orb.onFocusHost((hostId) => {
      setSelectedHostId(hostId);
    });

    return () => {
      unsubTick();
      unsubSync();
      unsubScan();
      unsubAdapters();
      unsubEvent();
      unsubTrace();
      unsubFocus();
    };
  }, [applyBootstrap]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toggleCompareHost = useCallback((hostId: string) => {
    setCompareHostIds((prev) => {
      if (prev.includes(hostId)) return prev.filter((x) => x !== hostId);
      if (prev.length >= 6) return [...prev.slice(1), hostId];
      return [...prev, hostId];
    });
  }, []);

  const launchTraceForHost = useCallback((target: string, sourceIp?: string) => {
    setActiveView('path');
    void window.orb.startTrace({ target, sourceIp, maxHops: 24, intervalMs: 1800 });
  }, []);

  return {
    loaded,
    version,
    hostname,
    osVersion,
    paused,
    adapters,
    networks,
    hosts,
    events,
    alertRules,
    snapshots,
    settings,
    summary,
    tailscaleAvailable,
    tailscaleError,
    engine,
    update,
    activeView,
    setActiveView,
    selectedNetworkId,
    setSelectedNetworkId,
    selectedHostId,
    setSelectedHostId,
    compareHostIds,
    toggleCompareHost,
    setCompareHostIds,
    traceState,
    setTraceState,
    toasts,
    dismissToast,
    hudOpen,
    setHudOpen,
    paletteOpen,
    setPaletteOpen,
    addNetworkOpen,
    setAddNetworkOpen,
    editingNetwork,
    setEditingNetwork,
    addHostOpen,
    setAddHostOpen,
    lastPulseMap,
    launchTraceForHost,
  };
}

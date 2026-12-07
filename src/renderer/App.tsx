import React, { useEffect, useMemo } from 'react';
import type { ViewId } from '@shared/types';
import { useOrbStore } from './store/useOrbStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { HostInspector } from './components/HostInspector';
import { CommandPalette } from './components/CommandPalette';
import { AddNetworkModal } from './components/AddNetworkModal';
import { AddHostModal } from './components/AddHostModal';
import { ToastStack } from './components/ToastStack';
import { MiniHud } from './components/MiniHud';
import { OrbLogo } from './components/OrbLogo';
import { OrbitalRadarView } from './views/OrbitalRadarView';
import { PulseMatrixView } from './views/PulseMatrixView';
import { DiscoveryLabView } from './views/DiscoveryLabView';
import { PathRadarView } from './views/PathRadarView';
import { EventsAlertsView } from './views/EventsAlertsView';
import { SettingsView } from './views/SettingsView';

const VIEW_ORDER: ViewId[] = ['radar', 'matrix', 'discovery', 'path', 'events', 'settings'];

export const App: React.FC = () => {
  const isHud = window.location.hash === '#/hud';
  if (isHud) {
    return <MiniHud />;
  }

  return <ObservatoryShell />;
};

const ObservatoryShell: React.FC = () => {
  const store = useOrbStore();

  const selectedHost = useMemo(() => store.hosts.find((h) => h.id === store.selectedHostId) || null, [store.hosts, store.selectedHostId]);

  const selectedHostNetwork = useMemo(
    () => (selectedHost ? store.networks.find((n) => n.id === selectedHost.networkId) : undefined),
    [selectedHost, store.networks],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        store.setPaletteOpen((o) => !o);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        void window.orb.toggleMiniHud().then(store.setHudOpen);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void window.orb.scanAllNetworks();
        return;
      }
      if (e.key === 'Escape') {
        if (store.paletteOpen) store.setPaletteOpen(false);
        else if (store.addHostOpen) store.setAddHostOpen(false);
        else if (store.addNetworkOpen) {
          store.setAddNetworkOpen(false);
          store.setEditingNetwork(null);
        } else if (store.selectedHostId) store.setSelectedHostId(null);
        return;
      }

      if (inInput) return;

      if (e.key >= '1' && e.key <= '6') {
        const idx = Number(e.key) - 1;
        if (VIEW_ORDER[idx]) {
          e.preventDefault();
          store.setActiveView(VIEW_ORDER[idx]);
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        void window.orb.setPaused(!store.paused);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store]);

  const handleToggleHud = async () => {
    const open = await window.orb.toggleMiniHud();
    store.setHudOpen(open);
  };

  const openAddNetwork = () => {
    store.setEditingNetwork(null);
    store.setAddNetworkOpen(true);
  };

  const closeNetworkModal = () => {
    store.setAddNetworkOpen(false);
    store.setEditingNetwork(null);
  };

  if (!store.loaded) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center gap-3" style={{ backgroundColor: 'var(--orb-bg)' }}>
        <div className="relative w-16 h-16 flex items-center justify-center">
          <span className="absolute inset-0 rounded-full border-2 border-emerald-400/35 orb-pulse" />
          <OrbLogo size={56} />
        </div>
        <div className="text-sm font-semibold tracking-widest uppercase">Initializing Orb Telemetry Core</div>
        <div className="text-xs font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
          Binding Win32 ICMP/ARP native engine &amp; enumerating Windows interfaces…
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--orb-bg)', color: 'var(--orb-text)' }}>
      <TitleBar
        hostname={store.hostname}
        osVersion={store.osVersion}
        paused={store.paused}
        summary={store.summary}
        hudOpen={store.hudOpen}
        onTogglePause={() => void window.orb.setPaused(!store.paused)}
        onScanAll={() => void window.orb.scanAllNetworks()}
        onOpenPalette={() => store.setPaletteOpen(true)}
        onToggleHud={() => void handleToggleHud()}
      />

      {!store.engine.ok && (
        <div
          role="alert"
          className="px-4 py-2 text-xs border-b flex items-center gap-2"
          style={{ backgroundColor: 'rgba(244,63,94,0.12)', borderColor: 'rgba(244,63,94,0.35)', color: '#fda4af' }}
        >
          <span className="font-semibold uppercase tracking-wider text-[10px]">Probe engine offline</span>
          <span style={{ color: 'var(--orb-text-muted)' }}>{store.engine.error || 'Pings, ARP sweeps and traces are paused.'}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <Sidebar
          activeView={store.activeView}
          onSelectView={store.setActiveView}
          networks={store.networks}
          hosts={store.hosts}
          selectedNetworkId={store.selectedNetworkId}
          onSelectNetwork={store.setSelectedNetworkId}
          onScanNetwork={(id) => void window.orb.scanNetwork(id)}
          onOpenAddNetwork={openAddNetwork}
          onOpenAddHost={() => store.setAddHostOpen(true)}
          unackAlerts={store.summary.unacknowledgedAlerts}
        />

        <main className="flex-1 min-w-0 h-full overflow-hidden relative">
          {store.activeView === 'radar' && (
            <OrbitalRadarView
              hostname={store.hostname}
              networks={store.networks}
              hosts={store.hosts}
              selectedNetworkId={store.selectedNetworkId}
              selectedHostId={store.selectedHostId}
              lastPulseMap={store.lastPulseMap}
              onSelectHost={store.setSelectedHostId}
              onScanNetwork={(id) => void window.orb.scanNetwork(id)}
              onTraceHost={store.launchTraceForHost}
              onToggleCompare={(id) => {
                store.toggleCompareHost(id);
                store.setActiveView('matrix');
              }}
            />
          )}

          {store.activeView === 'matrix' && (
            <PulseMatrixView
              networks={store.networks}
              hosts={store.hosts}
              selectedNetworkId={store.selectedNetworkId}
              selectedHostId={store.selectedHostId}
              compareHostIds={store.compareHostIds}
              onSelectHost={store.setSelectedHostId}
              onToggleCompare={store.toggleCompareHost}
              onClearCompare={() => store.setCompareHostIds([])}
              onTraceHost={store.launchTraceForHost}
            />
          )}

          {store.activeView === 'discovery' && (
            <DiscoveryLabView
              adapters={store.adapters}
              networks={store.networks}
              settings={store.settings}
              tailscaleAvailable={store.tailscaleAvailable}
              tailscaleError={store.tailscaleError}
              onOpenAddNetwork={openAddNetwork}
              onEditNetwork={(net) => {
                store.setEditingNetwork(net);
                store.setAddNetworkOpen(true);
              }}
            />
          )}

          {store.activeView === 'path' && <PathRadarView adapters={store.adapters} traceState={store.traceState} />}

          {store.activeView === 'events' && (
            <EventsAlertsView
              events={store.events}
              alertRules={store.alertRules}
              snapshots={store.snapshots}
              networks={store.networks}
              onSelectHost={(id) => store.setSelectedHostId(id)}
            />
          )}

          {store.activeView === 'settings' && (
            <SettingsView settings={store.settings} version={store.version} osVersion={store.osVersion} update={store.update} />
          )}
        </main>

        {selectedHost && (
          <HostInspector
            host={selectedHost}
            network={selectedHostNetwork}
            adapters={store.adapters}
            onClose={() => store.setSelectedHostId(null)}
            onTrace={store.launchTraceForHost}
            onCompareToggle={(id) => {
              store.toggleCompareHost(id);
              store.setActiveView('matrix');
            }}
            isCompared={store.compareHostIds.includes(selectedHost.id)}
            defaultSlowMs={store.settings?.degradedRttMs}
          />
        )}
      </div>

      {/* Modals & Overlays */}
      <CommandPalette
        open={store.paletteOpen}
        onClose={() => store.setPaletteOpen(false)}
        hosts={store.hosts}
        networks={store.networks}
        paused={store.paused}
        onSelectHost={store.setSelectedHostId}
        onSelectView={store.setActiveView}
        onSelectNetwork={store.setSelectedNetworkId}
        onScanNetwork={(id) => void window.orb.scanNetwork(id)}
        onScanAll={() => void window.orb.scanAllNetworks()}
        onTogglePause={() => void window.orb.setPaused(!store.paused)}
        onToggleHud={() => void handleToggleHud()}
        onOpenAddNetwork={openAddNetwork}
        onOpenAddHost={() => store.setAddHostOpen(true)}
        onTraceTarget={(t) => store.launchTraceForHost(t)}
        onQuickSnapshot={() => void window.orb.createSnapshot(`Snapshot ${new Date().toLocaleTimeString()}`)}
        onExportHtml={() => void window.orb.exportReport({ format: 'html', includeEvents: true })}
      />

      <AddNetworkModal
        open={store.addNetworkOpen}
        editingNetwork={store.editingNetwork}
        onClose={closeNetworkModal}
        adapters={store.adapters}
      />

      <AddHostModal
        open={store.addHostOpen}
        onClose={() => store.setAddHostOpen(false)}
        networks={store.networks}
        adapters={store.adapters}
        defaultNetworkId={store.selectedNetworkId}
      />

      <ToastStack
        toasts={store.toasts}
        onDismiss={store.dismissToast}
        onFocusHost={store.setSelectedHostId}
        inspectorOpen={Boolean(selectedHost)}
      />
    </div>
  );
};

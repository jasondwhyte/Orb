import React, { useEffect, useState } from 'react';
import { Database, Download, Palette, RefreshCw, Send, Settings, Sliders, Trash2, Volume2 } from 'lucide-react';
import type { AppSettings, ThemeId, UpdateStatus } from '@shared/types';
import { formatBytes } from '../utils/format';
import { playTelemetryCue } from '../utils/audio';
import { isQuietTime } from '@shared/alerting';

interface SettingsViewProps {
  settings: AppSettings | null;
  version: string;
  osVersion: string;
  update: UpdateStatus;
}

/** One sentence on where this copy's updates stand. */
export function describeUpdate(update: UpdateStatus, autoUpdate: boolean): string {
  if (update.channel === 'store') return 'The Microsoft Store keeps this copy up to date.';
  if (update.channel === 'none') return "This copy doesn't update itself. Install a release build to get updates.";
  const v = update.availableVersion;
  switch (update.state) {
    case 'checking':
      return 'Checking for updates…';
    case 'downloading':
      return `Downloading version ${v} in the background…`;
    case 'ready':
      if (update.needsAdmin) return `Version ${v} is downloaded. This copy is installed for all users, so Windows will ask for permission.`;
      return autoUpdate
        ? `Version ${v} is downloaded and installs by itself the next time Orb closes.`
        : `Version ${v} is downloaded. Automatic updates are off, so it waits until you install it.`;
    case 'error':
      return update.error || "Couldn't check for updates.";
    default:
      if (!update.lastCheckedAt) return autoUpdate ? 'Orb checks for updates in the background.' : 'Automatic updates are off.';
      return `Up to date. Last checked ${new Date(update.lastCheckedAt).toLocaleString()}.`;
  }
}

const UpdatesSection: React.FC<{ update: UpdateStatus; autoUpdate: boolean; onToggle: (on: boolean) => void }> = ({
  update,
  autoUpdate,
  onToggle,
}) => {
  const direct = update.channel === 'direct';
  const busy = update.state === 'checking' || update.state === 'downloading';
  return (
    <section
      aria-label="Updates"
      className="rounded-2xl border p-4 space-y-3"
      style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
    >
      <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
        <RefreshCw className="w-4 h-4 text-cyan-400" /> Updates
      </div>
      <p
        role="status"
        className="text-xs"
        style={{ color: update.state === 'error' ? 'var(--orb-warn, #fbbf24)' : 'var(--orb-text-muted)' }}
      >
        {describeUpdate(update, autoUpdate)}
      </p>
      {direct && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input type="checkbox" checked={autoUpdate} onChange={(e) => onToggle(e.target.checked)} className="accent-emerald-400" />
            <span>Install updates automatically, without asking</span>
          </label>
          <button
            onClick={() => void window.orb.checkForUpdates()}
            disabled={busy}
            className="h-8 px-3 rounded-lg border cursor-pointer disabled:opacity-50 disabled:cursor-default"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            Check now
          </button>
          {update.state === 'ready' && (
            <button
              onClick={() => void window.orb.installUpdateNow()}
              className="h-8 px-3 rounded-lg border border-emerald-500/50 bg-emerald-500/10 text-emerald-300 cursor-pointer"
            >
              Restart and update now
            </button>
          )}
        </div>
      )}
    </section>
  );
};

const THEMES: Array<{ id: ThemeId; name: string; preview: [string, string, string] }> = [
  { id: 'obsidian', name: 'Obsidian Precision', preview: ['#07090d', '#22d3a7', '#38bdf8'] },
  { id: 'sapphire', name: 'Midnight Sapphire', preview: ['#050a14', '#38bdf8', '#818cf8'] },
  { id: 'phosphor', name: 'Phosphor Tactical', preview: ['#040806', '#34d399', '#2dd4bf'] },
  { id: 'daylight', name: 'Daylight Instrument', preview: ['#f1f5f9', '#059669', '#0284c7'] },
];

/**
 * A time box that keeps what you type and saves when you leave it or press Enter. Saving on every keystroke
 * would round-trip through the main process and reset the box mid-entry, so typing 1145 could save 17:00.
 * It remounts when the stored value changes, so a change saved elsewhere shows up.
 */
const TimeField: React.FC<{ label: string; value: string; onCommit: (value: string) => void }> = ({ label, value, onCommit }) => {
  const commit = (el: HTMLInputElement) => {
    if (el.value && el.value !== value) onCommit(el.value);
  };
  return (
    <input
      key={value}
      type="time"
      aria-label={label}
      defaultValue={value}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)}
      className="h-8 px-2 rounded-lg border font-mono-tabular"
      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
    />
  );
};

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, version, osVersion, update }) => {
  const [storage, setStorage] = useState<{ engine: string; dbPath: string; sizeBytes: number; sampleCount: number } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    void window.orb.getStorageStats().then(setStorage);
  }, []);

  if (!settings) return null;

  const patch = (next: Partial<AppSettings>) => {
    void window.orb.updateSettings(next);
    if (next.theme) {
      document.documentElement.setAttribute('data-theme', next.theme);
    }
  };

  const handlePrune = async () => {
    const removed = await window.orb.pruneHistory(settings.historyRetentionHours);
    setStatusMsg(`Pruned ${removed} expired telemetry sample(s)`);
    void window.orb.getStorageStats().then(setStorage);
    setTimeout(() => setStatusMsg(null), 3500);
  };

  const handleExport = async (format: 'csv' | 'json' | 'markdown' | 'html') => {
    const res = await window.orb.exportReport({ format, includeEvents: true });
    if (res.saved) {
      setStatusMsg(`Exported report → ${res.filePath}`);
      setTimeout(() => setStatusMsg(null), 4000);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5 max-w-5xl">
      <div>
        <h1 className="text-base font-semibold flex items-center gap-2">
          <Settings className="w-5 h-5 text-cyan-400" />
          Engine Options, Themes, Webhooks &amp; Persistence
        </h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
          Orb v{version} · {osVersion} · Native Win32 x64 ICMP/ARP Telemetry Engine
        </p>
      </div>

      {statusMsg && (
        <div className="px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-xs font-mono-tabular text-emerald-300">
          {statusMsg}
        </div>
      )}

      <UpdatesSection update={update} autoUpdate={settings.autoUpdate} onToggle={(on) => patch({ autoUpdate: on })} />

      {/* Themes */}
      <section
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Palette className="w-4 h-4 text-emerald-400" /> Instrument Theme
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {THEMES.map((t) => {
            const active = settings.theme === t.id;
            return (
              <button
                key={t.id}
                onClick={() => patch({ theme: t.id })}
                className="p-3 rounded-xl border text-left transition-all cursor-pointer"
                style={{
                  backgroundColor: 'var(--orb-surface)',
                  borderColor: active ? 'var(--orb-accent)' : 'var(--orb-border)',
                }}
              >
                <div className="flex items-center gap-1.5 mb-2">
                  {t.preview.map((c, i) => (
                    <span key={i} className="w-4 h-4 rounded-full border border-white/15" style={{ backgroundColor: c }} />
                  ))}
                </div>
                <div className="text-xs font-semibold">{t.name}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Monitoring & ICMP Defaults */}
      <section
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Sliders className="w-4 h-4 text-cyan-400" /> Probe Engine &amp; Health Thresholds
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Default Interval (ms)
            </label>
            <input
              type="number"
              min={250}
              max={60000}
              step={250}
              defaultValue={settings.defaultProbeIntervalMs}
              onBlur={(e) => patch({ defaultProbeIntervalMs: Math.max(250, Number(e.target.value) || 3000) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              ICMP Timeout (ms)
            </label>
            <input
              type="number"
              min={200}
              max={10000}
              step={100}
              defaultValue={settings.defaultTimeoutMs}
              onBlur={(e) => patch({ defaultTimeoutMs: Math.max(200, Number(e.target.value) || 1000) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Payload Bytes
            </label>
            <input
              type="number"
              min={0}
              max={65000}
              defaultValue={settings.defaultPayloadSize}
              onBlur={(e) => patch({ defaultPayloadSize: Math.max(0, Number(e.target.value) || 32) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Default TTL
            </label>
            <input
              type="number"
              min={1}
              max={255}
              defaultValue={settings.defaultTtl}
              onBlur={(e) => patch({ defaultTtl: Math.max(1, Math.min(255, Number(e.target.value) || 128)) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Degraded RTT (ms)
            </label>
            <input
              type="number"
              min={10}
              max={5000}
              defaultValue={settings.degradedRttMs}
              onBlur={(e) => patch({ degradedRttMs: Math.max(10, Number(e.target.value) || 80) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Degraded Loss (%)
            </label>
            <input
              type="number"
              min={1}
              max={100}
              defaultValue={settings.degradedLossPct}
              onBlur={(e) => patch({ degradedLossPct: Math.max(1, Number(e.target.value) || 10) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Offline After Fails
            </label>
            <input
              type="number"
              min={1}
              max={20}
              defaultValue={settings.offlineAfterFailures}
              onBlur={(e) => patch({ offlineAfterFailures: Math.max(1, Number(e.target.value) || 3) })}
              className="w-full h-8 px-2.5 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.defaultDontFragment}
              onChange={(e) => patch({ defaultDontFragment: e.target.checked })}
              className="accent-emerald-400"
            />
            <span>Default DF Flag</span>
          </label>
        </div>
      </section>

      {/* Windows Behavior & Audio */}
      <section
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-indigo-400" /> Windows Desktop &amp; Audio Telemetry
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.minimizeToTray}
              onChange={(e) => patch({ minimizeToTray: e.target.checked })}
              className="accent-emerald-400"
            />
            <span>Minimize to Windows System Tray when closing window</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.windowsNotifications}
              onChange={(e) => patch({ windowsNotifications: e.target.checked })}
              className="accent-emerald-400"
            />
            <span>Native Windows Toast Notifications for alerts</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.autoDiscoverOnStartup}
              onChange={(e) => patch({ autoDiscoverOnStartup: e.target.checked })}
              className="accent-emerald-400"
            />
            <span>Run automatic local subnet discovery on startup</span>
          </label>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.soundEnabled}
                onChange={(e) => patch({ soundEnabled: e.target.checked })}
                className="accent-emerald-400"
              />
              <span>Synthesized Audio Cues</span>
            </label>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={settings.soundVolume}
              onChange={(e) => patch({ soundVolume: Number(e.target.value) })}
              className="w-24 accent-emerald-400"
            />
            <button
              onClick={() => playTelemetryCue('recovery', settings.soundVolume)}
              className="px-2 py-0.5 rounded border text-[10.5px] cursor-pointer"
              style={{ borderColor: 'var(--orb-border)' }}
            >
              Test
            </button>
          </div>
        </div>

        {/* Quiet hours */}
        <div className="pt-3 border-t space-y-2 text-xs" style={{ borderColor: 'var(--orb-border)' }}>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.quietHours.enabled}
                onChange={(e) => patch({ quietHours: { ...settings.quietHours, enabled: e.target.checked } })}
                className="accent-emerald-400"
              />
              <span>Quiet hours</span>
            </label>
            <span style={{ color: 'var(--orb-text-muted)' }}>from</span>
            <TimeField
              label="Quiet hours start"
              value={settings.quietHours.start}
              onCommit={(start) => patch({ quietHours: { ...settings.quietHours, start } })}
            />
            <span style={{ color: 'var(--orb-text-muted)' }}>to</span>
            <TimeField
              label="Quiet hours end"
              value={settings.quietHours.end}
              onCommit={(end) => patch({ quietHours: { ...settings.quietHours, end } })}
            />
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.quietHours.allowCritical}
                onChange={(e) => patch({ quietHours: { ...settings.quietHours, allowCritical: e.target.checked } })}
                className="accent-emerald-400"
              />
              <span>Still notify for critical alerts</span>
            </label>
            {isQuietTime(settings.quietHours) && (
              <span className="px-1.5 py-0.5 rounded text-[10.5px] bg-indigo-500/15 text-indigo-300">Quiet now</span>
            )}
          </div>
          <p className="text-[11px]" style={{ color: 'var(--orb-text-dim)' }}>
            Holds back Windows toasts and sounds in this window (this PC&apos;s time). Alerts still appear in Events, and webhooks still
            fire.
          </p>
        </div>
      </section>

      {/* Outbound Webhooks */}
      <section
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
          <Send className="w-4 h-4 text-amber-400" /> Alert Webhook Integration
        </div>
        <div className="flex flex-wrap gap-2.5">
          <select
            value={settings.webhookFormat}
            onChange={(e) => patch({ webhookFormat: e.target.value as AppSettings['webhookFormat'] })}
            className="h-9 px-2.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <option value="generic">Generic JSON</option>
            <option value="discord">Discord Embed</option>
            <option value="slack">Slack Incoming</option>
            <option value="teams">Microsoft Teams</option>
          </select>
          <input
            defaultValue={settings.webhookUrl}
            onBlur={(e) => patch({ webhookUrl: e.target.value.trim() })}
            placeholder="https://discord.com/api/webhooks/… or Slack/Teams webhook URL"
            className="flex-1 min-w-[260px] h-9 px-3 rounded-lg border text-xs font-mono-tabular"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          />
          <button
            onClick={() =>
              void window.orb.testWebhook().then((r) => {
                setStatusMsg(r.ok ? `Webhook test OK (HTTP ${r.status})` : r.error || 'Webhook failed');
                setTimeout(() => setStatusMsg(null), 4000);
              })
            }
            className="h-9 px-3.5 rounded-lg border text-xs font-medium hover:border-cyan-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            Send Test
          </button>
        </div>
      </section>

      {/* SQLite Storage & Full Export Suite */}
      <section
        className="rounded-2xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2">
            <Database className="w-4 h-4 text-emerald-400" /> Telemetry Persistence &amp; Reports
          </span>
          {storage && (
            <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
              {storage.engine.toUpperCase()} · {formatBytes(storage.sizeBytes)} · {storage.sampleCount.toLocaleString()} stored samples
            </span>
          )}
        </div>

        {storage && (
          <div className="text-[11px] font-mono-tabular truncate" style={{ color: 'var(--orb-text-dim)' }}>
            Path: {storage.dbPath}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-xs">
            <span style={{ color: 'var(--orb-text-muted)' }}>Every probe (hours):</span>
            <input
              type="number"
              min={1}
              max={720}
              defaultValue={settings.historyRetentionHours}
              onBlur={(e) => patch({ historyRetentionHours: Math.max(1, Number(e.target.value) || 24) })}
              title="Individual probe results, used by the 1H/6H/24H charts"
              className="w-20 h-8 px-2 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
            <span style={{ color: 'var(--orb-text-muted)' }}>Hourly summaries (days):</span>
            <input
              type="number"
              min={7}
              max={730}
              defaultValue={settings.rollupRetentionDays}
              onBlur={(e) => patch({ rollupRetentionDays: Math.min(730, Math.max(7, Math.round(Number(e.target.value)) || 90)) })}
              title="Uptime and average latency per hour, used by the 7D/30D charts"
              className="w-20 h-8 px-2 rounded-lg border font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
            <button
              onClick={() => void handlePrune()}
              className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-amber-400/50 cursor-pointer"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <Trash2 className="w-3.5 h-3.5 text-amber-400" /> Prune Now
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(['html', 'csv', 'json', 'markdown'] as const).map((fmt) => (
              <button
                key={fmt}
                onClick={() => void handleExport(fmt)}
                className="h-8 px-3 rounded-lg border text-xs font-medium uppercase flex items-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              >
                <Download className="w-3.5 h-3.5 text-cyan-400" /> {fmt}
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};

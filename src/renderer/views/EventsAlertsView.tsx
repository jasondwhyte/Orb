import React, { useMemo, useState } from 'react';
import { AlertTriangle, Bell, Camera, CheckCheck, CheckCircle2, GitCompare, Info, OctagonAlert, Plus, Send, Trash2 } from 'lucide-react';
import type { AlertConditionType, AlertRule, EventSeverity, NetworkGroup, NetworkSnapshot, OrbEvent, SnapshotDiff } from '@shared/types';
import { formatRelativeTime } from '../utils/format';

interface EventsAlertsViewProps {
  events: OrbEvent[];
  alertRules: AlertRule[];
  snapshots: NetworkSnapshot[];
  networks: NetworkGroup[];
  onSelectHost: (id: string) => void;
}

export const EventsAlertsView: React.FC<EventsAlertsViewProps> = ({ events, alertRules, snapshots, networks, onSelectHost }) => {
  const [tab, setTab] = useState<'events' | 'rules' | 'snapshots'>('events');
  const [sevFilter, setSevFilter] = useState<'all' | EventSeverity>('all');
  const [snapName, setSnapName] = useState('');
  const [snapNetId, setSnapNetId] = useState('');
  const [activeDiff, setActiveDiff] = useState<SnapshotDiff | null>(null);
  const [webhookStatus, setWebhookStatus] = useState<string | null>(null);

  const filteredEvents = useMemo(
    () => (sevFilter === 'all' ? events : events.filter((e) => e.severity === sevFilter)),
    [events, sevFilter],
  );

  const handleCreateRule = () => {
    const rule: AlertRule = {
      id: `rule-${Date.now()}`,
      name: 'Custom Latency Guard (>90ms)',
      enabled: true,
      condition: 'latency_above',
      threshold: 90,
      consecutiveCount: 3,
      severity: 'warning',
      notifyWindows: true,
      notifySound: false,
      notifyWebhook: false,
      cooldownSec: 120,
    };
    void window.orb.upsertAlertRule(rule);
  };

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    const snap = await window.orb.createSnapshot(snapName.trim() || `Baseline ${new Date().toLocaleTimeString()}`, snapNetId || undefined);
    setSnapName('');
    const diff = await window.orb.diffSnapshot(snap.id);
    setActiveDiff(diff);
  };

  const handleCompareSnapshot = async (id: string) => {
    const diff = await window.orb.diffSnapshot(id);
    setActiveDiff(diff);
  };

  const handleTestWebhook = async () => {
    const res = await window.orb.testWebhook();
    setWebhookStatus(res.ok ? `Webhook delivered (HTTP ${res.status})` : res.error || 'Delivery failed');
    setTimeout(() => setWebhookStatus(null), 4000);
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold flex items-center gap-2">
            <Bell className="w-5 h-5 text-amber-400" />
            Events, Alert Rules &amp; Baseline Diff Studio
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
            Real-time anomaly audit stream, automated Windows toast &amp; webhook alerts, and point-in-time network drift comparison.
          </p>
        </div>

        <div
          className="flex items-center gap-1 p-1 rounded-xl border"
          style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
        >
          {(
            [
              { id: 'events', label: `Timeline (${events.length})` },
              { id: 'rules', label: `Alert Rules (${alertRules.length})` },
              { id: 'snapshots', label: `Baseline Diff (${snapshots.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              style={{
                backgroundColor: tab === t.id ? 'rgba(245, 158, 11, 0.16)' : 'transparent',
                color: tab === t.id ? '#fbbf24' : 'var(--orb-text-muted)',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: EVENT TIMELINE */}
      {tab === 'events' && (
        <div className="flex-1 min-h-0 flex flex-col gap-3">
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex items-center gap-1 p-0.5 rounded-lg border"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              {(['all', 'critical', 'warning', 'recovery', 'info'] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setSevFilter(s)}
                  className="px-2.5 py-1 rounded-md text-[11px] capitalize cursor-pointer"
                  style={{
                    backgroundColor: sevFilter === s ? 'var(--orb-surface-2)' : 'transparent',
                    color: sevFilter === s ? 'var(--orb-accent)' : 'var(--orb-text-muted)',
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void window.orb.acknowledgeAllEvents()}
                className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-emerald-400/50 cursor-pointer"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                <CheckCheck className="w-3.5 h-3.5 text-emerald-400" /> Acknowledge All
              </button>
              <button
                onClick={() => void window.orb.clearEvents()}
                className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-rose-400/50 text-slate-400 hover:text-rose-300 cursor-pointer"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                <Trash2 className="w-3.5 h-3.5" /> Clear
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-y-auto rounded-2xl border divide-y"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            {filteredEvents.length === 0 ? (
              <div className="p-12 text-center text-xs" style={{ color: 'var(--orb-text-dim)' }}>
                No telemetry events recorded yet.
              </div>
            ) : (
              filteredEvents.map((ev) => {
                const Icon =
                  ev.severity === 'critical'
                    ? OctagonAlert
                    : ev.severity === 'warning'
                      ? AlertTriangle
                      : ev.severity === 'recovery'
                        ? CheckCircle2
                        : Info;
                const col =
                  ev.severity === 'critical'
                    ? '#f43f5e'
                    : ev.severity === 'warning'
                      ? '#f59e0b'
                      : ev.severity === 'recovery'
                        ? '#22d3a7'
                        : '#38bdf8';

                return (
                  <div
                    key={ev.id}
                    onClick={() => ev.hostId && onSelectHost(ev.hostId)}
                    className={`px-4 py-3 flex items-start justify-between gap-4 transition-colors ${ev.hostId ? 'cursor-pointer hover:bg-slate-500/5' : ''}`}
                    style={{ borderColor: 'var(--orb-border)', opacity: ev.acknowledged ? 0.68 : 1 }}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <Icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color: col }} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold">{ev.title}</span>
                          <span
                            className="px-1.5 py-0.2 rounded text-[9.5px] font-mono-tabular uppercase"
                            style={{ backgroundColor: `${col}20`, color: col }}
                          >
                            {ev.kind.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
                          {ev.detail}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-mono-tabular text-[10.5px]" style={{ color: 'var(--orb-text-dim)' }}>
                      <div>{new Date(ev.timestamp).toLocaleTimeString()}</div>
                      <div>{formatRelativeTime(ev.timestamp)}</div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ALERT RULES ENGINE */}
      {tab === 'rules' && (
        <div className="flex-1 overflow-y-auto space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <button
                onClick={handleCreateRule}
                className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Alert Rule
              </button>
              <button
                onClick={() => void handleTestWebhook()}
                className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                <Send className="w-3.5 h-3.5 text-cyan-400" /> Test Webhook
              </button>
              {webhookStatus && <span className="text-xs font-mono-tabular text-cyan-300">{webhookStatus}</span>}
            </div>
          </div>

          <div className="space-y-2.5">
            {alertRules.map((rule) => (
              <div
                key={rule.id}
                className="rounded-2xl border p-4 space-y-3"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => void window.orb.upsertAlertRule({ ...rule, enabled: e.target.checked })}
                      className="accent-emerald-400 w-4 h-4"
                    />
                    <input
                      defaultValue={rule.name}
                      onBlur={(e) => void window.orb.upsertAlertRule({ ...rule, name: e.target.value })}
                      className="bg-transparent text-xs font-semibold border-b border-transparent focus:border-cyan-400 outline-none w-72"
                    />
                  </div>
                  <button
                    onClick={() => void window.orb.deleteAlertRule(rule.id)}
                    className="p-1.5 rounded hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                      Condition
                    </label>
                    <select
                      value={rule.condition}
                      onChange={(e) => void window.orb.upsertAlertRule({ ...rule, condition: e.target.value as AlertConditionType })}
                      className="w-full h-8 px-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <option value="host_offline">Host Unreachable (failures)</option>
                      <option value="latency_above">Latency Above (ms)</option>
                      <option value="loss_above">Packet Loss Above (%)</option>
                      <option value="new_unknown_device">New Unknown Device</option>
                      <option value="mac_changed">MAC Changed / ARP Spoof</option>
                      <option value="tls_expiring_days">TLS Cert Expiry (days)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                      Threshold
                    </label>
                    <input
                      type="number"
                      defaultValue={rule.threshold}
                      onBlur={(e) => void window.orb.upsertAlertRule({ ...rule, threshold: Number(e.target.value) || 1 })}
                      className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                      Cooldown (sec)
                    </label>
                    <input
                      type="number"
                      defaultValue={rule.cooldownSec}
                      onBlur={(e) => void window.orb.upsertAlertRule({ ...rule, cooldownSec: Math.max(5, Number(e.target.value) || 60) })}
                      className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                      Network Scope
                    </label>
                    <select
                      value={rule.networkId || ''}
                      onChange={(e) => void window.orb.upsertAlertRule({ ...rule, networkId: e.target.value || undefined })}
                      className="w-full h-8 px-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <option value="">All Networks</option>
                      {networks.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-end gap-3 pb-1.5 text-[11px]">
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.notifyWindows}
                        onChange={(e) => void window.orb.upsertAlertRule({ ...rule, notifyWindows: e.target.checked })}
                        className="accent-emerald-400"
                      />
                      Toast
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.notifySound}
                        onChange={(e) => void window.orb.upsertAlertRule({ ...rule, notifySound: e.target.checked })}
                        className="accent-emerald-400"
                      />
                      Audio
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.notifyWebhook}
                        onChange={(e) => void window.orb.upsertAlertRule({ ...rule, notifyWebhook: e.target.checked })}
                        className="accent-emerald-400"
                      />
                      Hook
                    </label>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: BASELINE SNAPSHOTS & DIFF */}
      {tab === 'snapshots' && (
        <div className="flex-1 overflow-y-auto space-y-4">
          <form
            onSubmit={(e) => void handleCreateSnapshot(e)}
            className="rounded-2xl border p-4 flex flex-wrap items-end gap-3"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Baseline Name
              </label>
              <input
                value={snapName}
                onChange={(e) => setSnapName(e.target.value)}
                placeholder="e.g. Known Good Office Baseline"
                className="w-full h-9 px-3 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div className="w-48">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Scope
              </label>
              <select
                value={snapNetId}
                onChange={(e) => setSnapNetId(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              >
                <option value="">All Networks</option>
                {networks.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-4 h-4" /> Capture Snapshot
            </button>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="space-y-2">
              {snapshots.length === 0 ? (
                <div
                  className="p-6 rounded-2xl border text-center text-xs"
                  style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)', color: 'var(--orb-text-dim)' }}
                >
                  No baseline snapshots saved yet. Capture one to track device drift, rogue MACs, and port changes!
                </div>
              ) : (
                snapshots.map((s) => (
                  <div
                    key={s.id}
                    className="p-3.5 rounded-xl border space-y-2"
                    style={{
                      backgroundColor: 'var(--orb-panel)',
                      borderColor: activeDiff?.snapshotId === s.id ? 'rgba(129,140,248,0.6)' : 'var(--orb-border)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">{s.name}</div>
                        <div className="text-[10.5px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
                          {new Date(s.createdAt).toLocaleString()} · {s.onlineCount}/{s.hostCount} online
                        </div>
                      </div>
                      <button
                        onClick={() => void window.orb.deleteSnapshot(s.id)}
                        className="p-1 rounded hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <button
                      onClick={() => void handleCompareSnapshot(s.id)}
                      className="w-full py-1.5 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 hover:border-indigo-400/60 cursor-pointer"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <GitCompare className="w-3.5 h-3.5 text-indigo-400" /> Compare Live vs Snapshot
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Diff Results Panel */}
            <div
              className="lg:col-span-2 rounded-2xl border p-4 space-y-4"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              {activeDiff ? (
                <>
                  <div className="flex items-center justify-between border-b pb-2.5" style={{ borderColor: 'var(--orb-border)' }}>
                    <div>
                      <div className="text-sm font-semibold">Drift Analysis vs &ldquo;{activeDiff.snapshotName}&rdquo;</div>
                      <div className="text-[11px] font-mono-tabular" style={{ color: 'var(--orb-text-dim)' }}>
                        Compared {new Date(activeDiff.comparedAt).toLocaleTimeString()}
                      </div>
                    </div>
                    <div className="flex gap-2 text-[11px] font-mono-tabular">
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400">+{activeDiff.added.length} New</span>
                      <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-400">-{activeDiff.missing.length} Missing</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-400">{activeDiff.macChanged.length} MAC Drift</span>
                    </div>
                  </div>

                  {activeDiff.added.length === 0 &&
                  activeDiff.missing.length === 0 &&
                  activeDiff.macChanged.length === 0 &&
                  activeDiff.portChanged.length === 0 &&
                  activeDiff.latencyShifts.length === 0 ? (
                    <div className="py-10 text-center text-xs text-emerald-400">
                      Zero drift detected — live network matches baseline snapshot!
                    </div>
                  ) : (
                    <div className="space-y-3 text-xs">
                      {activeDiff.added.length > 0 && (
                        <div>
                          <div className="text-[10.5px] uppercase font-semibold text-emerald-400 mb-1">Newly Appeared Hosts</div>
                          {activeDiff.added.map((h) => (
                            <div key={h.ip} className="font-mono-tabular py-1 px-2 rounded bg-emerald-500/10 mb-1">
                              + {h.ip} {h.hostname ? `(${h.hostname})` : ''} {h.mac || ''} {h.vendor || ''}
                            </div>
                          ))}
                        </div>
                      )}
                      {activeDiff.missing.length > 0 && (
                        <div>
                          <div className="text-[10.5px] uppercase font-semibold text-rose-400 mb-1">Missing / Offline Since Baseline</div>
                          {activeDiff.missing.map((h) => (
                            <div key={h.ip} className="font-mono-tabular py-1 px-2 rounded bg-rose-500/10 mb-1">
                              − {h.ip} {h.hostname ? `(${h.hostname})` : ''} {h.mac || ''}
                            </div>
                          ))}
                        </div>
                      )}
                      {activeDiff.macChanged.length > 0 && (
                        <div>
                          <div className="text-[10.5px] uppercase font-semibold text-amber-400 mb-1">MAC Address Changes</div>
                          {activeDiff.macChanged.map((m) => (
                            <div key={m.ip} className="font-mono-tabular py-1 px-2 rounded bg-amber-500/10 mb-1">
                              ! {m.ip}: {m.oldMac} → {m.newMac}
                            </div>
                          ))}
                        </div>
                      )}
                      {activeDiff.latencyShifts.length > 0 && (
                        <div>
                          <div className="text-[10.5px] uppercase font-semibold text-cyan-400 mb-1">
                            Significant Latency Shifts (&ge;5ms)
                          </div>
                          {activeDiff.latencyShifts.slice(0, 8).map((l) => (
                            <div key={l.ip} className="font-mono-tabular py-1 px-2 rounded bg-slate-800/60 mb-1 flex justify-between">
                              <span>
                                {l.ip} {l.hostname ? `(${l.hostname})` : ''}
                              </span>
                              <span className={l.deltaMs > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                                {l.baselineRttMs}ms → {l.currentRttMs}ms ({l.deltaMs > 0 ? '+' : ''}
                                {l.deltaMs}ms)
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--orb-text-dim)' }}>
                  Select a saved baseline snapshot on the left to inspect live network drift.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Compass,
  Cpu,
  Globe,
  Pencil,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Shield,
  Sliders,
  Square,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { AppSettings, DiscoveryOptions, DiscoveryProfileId, NetworkAdapterInfo, NetworkGroup } from '@shared/types';
import { formatBps, formatBytes, formatRelativeTime } from '../utils/format';

const NicSparkline: React.FC<{ rx: number[]; tx: number[] }> = ({ rx, tx }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 180;
    const h = 36;
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const maxV = Math.max(10_000, ...rx, ...tx) * 1.15;
    const drawLine = (arr: number[], color: string) => {
      if (arr.length < 2) return;
      ctx.beginPath();
      arr.forEach((v, i) => {
        const x = (i / (arr.length - 1)) * w;
        const y = h - 3 - (v / maxV) * (h - 6);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    drawLine(rx, '#22d3a7');
    drawLine(tx, '#38bdf8');
  }, [rx, tx]);

  return <canvas ref={ref} className="w-[180px] h-[36px] rounded" style={{ backgroundColor: 'var(--orb-bg)' }} />;
};

const PROFILE_PRESETS: Record<Exclude<DiscoveryProfileId, 'custom'>, Partial<DiscoveryOptions>> = {
  quick: {
    profile: 'quick',
    useIcmp: true,
    useArp: true,
    useMdns: false,
    useSsdp: false,
    useNetbios: false,
    useReverseDns: true,
    useTailscale: true,
    usePortScan: false,
    icmpTimeoutMs: 550,
    concurrency: 96,
  },
  standard: {
    profile: 'standard',
    useIcmp: true,
    useArp: true,
    useMdns: true,
    useSsdp: true,
    useNetbios: true,
    useReverseDns: true,
    useTailscale: true,
    usePortScan: true,
    portPreset: 'top12',
    icmpTimeoutMs: 750,
    concurrency: 64,
  },
  deep: {
    profile: 'deep',
    useIcmp: true,
    useArp: true,
    useMdns: true,
    useSsdp: true,
    useNetbios: true,
    useReverseDns: true,
    useTailscale: true,
    usePortScan: true,
    portPreset: 'infra',
    icmpTimeoutMs: 1000,
    concurrency: 48,
  },
  stealth: {
    profile: 'stealth',
    useIcmp: false,
    useArp: false,
    useMdns: true,
    useSsdp: true,
    useNetbios: false,
    useReverseDns: true,
    useTailscale: true,
    usePortScan: false,
  },
};

interface DiscoveryLabViewProps {
  adapters: NetworkAdapterInfo[];
  networks: NetworkGroup[];
  settings: AppSettings | null;
  tailscaleAvailable: boolean;
  tailscaleError?: string;
  onOpenAddNetwork: () => void;
  onEditNetwork: (network: NetworkGroup) => void;
}

export const DiscoveryLabView: React.FC<DiscoveryLabViewProps> = ({
  adapters,
  networks,
  settings,
  tailscaleAvailable,
  tailscaleError,
  onOpenAddNetwork,
  onEditNetwork,
}) => {
  const [opts, setOpts] = useState<DiscoveryOptions>(
    settings?.discoveryDefaults || {
      profile: 'standard',
      useIcmp: true,
      useArp: true,
      useMdns: true,
      useSsdp: true,
      useNetbios: true,
      useReverseDns: true,
      useTailscale: true,
      usePortScan: true,
      portPreset: 'top12',
      customPorts: [22, 80, 443, 3389, 8080],
      icmpTimeoutMs: 750,
      icmpPayloadSize: 32,
      icmpTtl: 128,
      icmpDontFragment: false,
      concurrency: 64,
    },
  );
  const [customPortsText, setCustomPortsText] = useState(opts.customPorts.join(', '));
  const [refreshingNics, setRefreshingNics] = useState(false);

  const applyProfile = (profile: Exclude<DiscoveryProfileId, 'custom'>) => {
    setOpts((prev) => ({ ...prev, ...PROFILE_PRESETS[profile] }));
  };

  const buildScanOptions = (): DiscoveryOptions => {
    const parsedPorts = customPortsText
      .split(/[,\s]+/)
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
    return { ...opts, customPorts: parsedPorts.length > 0 ? parsedPorts : [22, 80, 443, 3389] };
  };

  const saveAsDefault = () => {
    void window.orb.updateSettings({ discoveryDefaults: buildScanOptions() });
  };

  const handleRefreshNics = async () => {
    setRefreshingNics(true);
    try {
      await window.orb.refreshAdapters();
    } finally {
      setRefreshingNics(false);
    }
  };

  const sortedAdapters = [...adapters].sort((a, b) => {
    if (a.status === 'Up' && b.status !== 'Up') return -1;
    if (a.status !== 'Up' && b.status === 'Up') return 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold flex items-center gap-2">
            <Compass className="w-5 h-5 text-emerald-400" />
            Multi-Network Adapter Cockpit &amp; Deep Discovery Lab
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
            Live Windows NIC telemetry via native Win32 APIs paired with configurable multi-protocol subnet discovery.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleRefreshNics()}
            className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-cyan-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${refreshingNics ? 'animate-spin' : ''}`} />
            Refresh Adapters
          </button>
          <button
            onClick={onOpenAddNetwork}
            className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:border-emerald-400/50 cursor-pointer"
            style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
          >
            <Plus className="w-3.5 h-3.5 text-emerald-400" /> Add Subnet / VLAN
          </button>
          <button
            onClick={() => void window.orb.scanAllNetworks(buildScanOptions())}
            className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Radar className="w-3.5 h-3.5" /> Sweep All Active
          </button>
        </div>
      </div>

      {/* Discovery Pipeline Builder */}
      <div className="rounded-2xl border p-4 space-y-4" style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-cyan-400" />
            <span className="text-xs font-semibold uppercase tracking-wider">Discovery Pipeline Profile</span>
            {tailscaleAvailable && !tailscaleError && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono-tabular bg-violet-500/15 text-violet-300 border border-violet-500/30">
                Tailscale Mesh Detected
              </span>
            )}
            {networks.some((n) => n.id === 'net-tailscale') && tailscaleError && (
              <span
                title={tailscaleError}
                className="px-2 py-0.5 rounded-full text-[10px] font-mono-tabular bg-amber-500/15 text-amber-300 border border-amber-500/30"
              >
                Tailscale CLI Unavailable
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {(['quick', 'standard', 'deep', 'stealth'] as const).map((p) => (
              <button
                key={p}
                onClick={() => applyProfile(p)}
                className="px-3 py-1 rounded-lg text-xs font-medium capitalize border transition-all cursor-pointer"
                style={{
                  backgroundColor: opts.profile === p ? 'rgba(34, 211, 167, 0.16)' : 'var(--orb-surface)',
                  borderColor: opts.profile === p ? 'rgba(34, 211, 167, 0.5)' : 'var(--orb-border)',
                  color: opts.profile === p ? 'var(--orb-accent)' : 'var(--orb-text-muted)',
                }}
              >
                {p === 'deep' ? 'Deep Audit' : p === 'stealth' ? 'Stealth / Passive' : p}
              </button>
            ))}
            <button
              onClick={saveAsDefault}
              className="px-2.5 py-1 rounded-lg border text-[11px] hover:border-cyan-400/50 cursor-pointer"
              style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}
            >
              Save Default
            </button>
          </div>
        </div>

        {/* Protocol Engine Checkboxes */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(
            [
              { key: 'useArp', label: 'Win32 L2 ARP (SendARP)', sub: 'Finds firewalled LAN devices + MAC' },
              { key: 'useIcmp', label: 'Win32 ICMP Echo', sub: 'Sub-ms IcmpSendEcho2Ex sweep' },
              { key: 'useMdns', label: 'mDNS / Bonjour (5353)', sub: 'Apple, Cast, Printers, IoT services' },
              { key: 'useSsdp', label: 'SSDP / UPnP (1900)', sub: 'Router, TV & smart device XML' },
              { key: 'useNetbios', label: 'NetBIOS NBSTAT (137)', sub: 'Windows machine name & workgroup' },
              { key: 'useReverseDns', label: 'Reverse DNS (PTR)', sub: 'Local DNS & ISP hostnames' },
              { key: 'useTailscale', label: 'Tailscale Mesh API', sub: 'Overlay peers, OS & DERP state' },
              { key: 'usePortScan', label: 'TCP Ports + Banner/TLS', sub: 'Open ports, HTTP title & cert expiry' },
            ] as const
          ).map((eng) => {
            const checked = Boolean(opts[eng.key]);
            return (
              <label
                key={eng.key}
                className="p-2.5 rounded-xl border flex items-start gap-2.5 cursor-pointer transition-colors"
                style={{
                  backgroundColor: checked ? 'rgba(34, 211, 167, 0.06)' : 'var(--orb-surface)',
                  borderColor: checked ? 'rgba(34, 211, 167, 0.35)' : 'var(--orb-border)',
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setOpts((prev) => ({ ...prev, profile: 'custom', [eng.key]: e.target.checked }))}
                  className="mt-0.5 accent-emerald-400"
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium">{eng.label}</div>
                  <div className="text-[10.5px]" style={{ color: 'var(--orb-text-dim)' }}>
                    {eng.sub}
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        {/* Low-level Engine Tuning */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 pt-2 border-t text-xs" style={{ borderColor: 'var(--orb-border)' }}>
          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Port Preset
            </label>
            <select
              value={opts.portPreset}
              onChange={(e) => setOpts((p) => ({ ...p, portPreset: e.target.value as DiscoveryOptions['portPreset'] }))}
              className="w-full h-8 px-2 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value="top12">Fast Top 12</option>
              <option value="infra">Infrastructure (24)</option>
              <option value="web">Web / Dev (13)</option>
              <option value="security">Security Audit (27)</option>
              <option value="custom">Custom List</option>
            </select>
          </div>

          {opts.portPreset === 'custom' && (
            <div className="col-span-2">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Custom Ports (CSV)
              </label>
              <input
                value={customPortsText}
                onChange={(e) => setCustomPortsText(e.target.value)}
                className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Timeout (ms)
            </label>
            <input
              type="number"
              min={200}
              max={5000}
              step={50}
              value={opts.icmpTimeoutMs}
              onChange={(e) => setOpts((p) => ({ ...p, icmpTimeoutMs: Number(e.target.value) || 750 }))}
              className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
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
              value={opts.icmpPayloadSize}
              onChange={(e) => setOpts((p) => ({ ...p, icmpPayloadSize: Number(e.target.value) || 32 }))}
              className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>

          <div>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              Concurrency
            </label>
            <input
              type="number"
              min={8}
              max={256}
              value={opts.concurrency}
              onChange={(e) => setOpts((p) => ({ ...p, concurrency: Number(e.target.value) || 64 }))}
              className="w-full h-8 px-2 rounded-lg border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>

          <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={opts.icmpDontFragment}
              onChange={(e) => setOpts((p) => ({ ...p, icmpDontFragment: e.target.checked }))}
              className="accent-emerald-400"
            />
            <span className="text-[11px]">Don&apos;t Frag (DF)</span>
          </label>
        </div>
      </div>

      {/* Configured Network Scopes */}
      <div className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--orb-text-dim)' }}>
          Monitored Network Scopes ({networks.length})
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {networks.map((net) => (
            <div
              key={net.id}
              className="rounded-2xl border p-3.5 flex flex-col justify-between gap-2.5"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: net.color, boxShadow: `0 0 10px ${net.color}88` }}
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{net.name}</div>
                    <div className="text-[11px] font-mono-tabular" style={{ color: 'var(--orb-text-muted)' }}>
                      {net.id === 'net-tailscale' ? `Tailscale API (${net.cidr})` : net.cidr}
                      {net.sourceIp ? ` · src ${net.sourceIp}` : ''}
                      {net.gatewayIp ? ` · gw ${net.gatewayIp}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {net.scanStatus === 'scanning' ? (
                    <button
                      onClick={() => void window.orb.cancelScan(net.id)}
                      title="Stop this sweep after the current batch. Devices found so far are kept."
                      className="h-7 px-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 hover:border-rose-400/60 cursor-pointer"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <Square className="w-3 h-3 text-rose-400" />
                      Stop · {net.scanProgress}%
                    </button>
                  ) : (
                    <button
                      onClick={() => void window.orb.scanNetwork(net.id, buildScanOptions())}
                      className="h-7 px-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 hover:border-emerald-400/60 cursor-pointer"
                      style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
                    >
                      <Play className="w-3 h-3 text-emerald-400" />
                      Sweep
                    </button>
                  )}
                  <button
                    onClick={() => onEditNetwork(net)}
                    className="p-1.5 rounded-lg hover:bg-cyan-500/15 text-slate-400 hover:text-cyan-300 cursor-pointer"
                    title={net.isSystemManaged ? 'Edit Network Label & Schedule' : 'Edit Network'}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  {!net.isSystemManaged && (
                    <button
                      onClick={() => void window.orb.deleteNetwork(net.id)}
                      className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 cursor-pointer"
                      title="Delete Network"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {net.id === 'net-tailscale' && tailscaleError && (
                <div
                  className="text-[11px] rounded-lg border px-2.5 py-1.5"
                  style={{ backgroundColor: 'rgba(245, 158, 11, 0.08)', borderColor: 'rgba(245, 158, 11, 0.35)', color: '#fbbf24' }}
                >
                  {tailscaleError}
                </div>
              )}

              {net.scanStatus === 'scanning' && (
                <div className="space-y-1">
                  <div className="text-[11px] text-indigo-300 font-mono-tabular">{net.scanStage || 'Scanning…'}</div>
                  <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-800">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${net.scanProgress}%`, backgroundColor: net.color }}
                    />
                  </div>
                </div>
              )}

              <div
                className="flex items-center justify-between text-[11px] pt-1 border-t"
                style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-dim)' }}
              >
                <span>Last sweep: {formatRelativeTime(net.lastScanAt)}</span>
                <div className="flex items-center gap-3">
                  <select
                    value={net.autoScanMinutes}
                    onChange={(e) => void window.orb.updateNetwork(net.id, { autoScanMinutes: Number(e.target.value) })}
                    className="bg-transparent border rounded px-1.5 py-0.5 text-[10.5px]"
                    style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}
                  >
                    <option value={0}>Manual scan</option>
                    <option value={2}>Auto 2m</option>
                    <option value={5}>Auto 5m</option>
                    <option value={10}>Auto 10m</option>
                    <option value={30}>Auto 30m</option>
                    <option value={60}>Auto 60m</option>
                  </select>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={net.enabled}
                      onChange={(e) => void window.orb.updateNetwork(net.id, { enabled: e.target.checked })}
                      className="accent-emerald-400"
                    />
                    <span>Active</span>
                  </label>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Windows Network Adapters Cockpit */}
      <div className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--orb-text-dim)' }}>
          Windows Network Interfaces ({adapters.length})
        </h2>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {sortedAdapters.map((nic) => {
            const isUp = nic.status === 'Up';
            const NicIcon = nic.name.toLowerCase().includes('tailscale')
              ? Shield
              : nic.type.toLowerCase().includes('wireless')
                ? Wifi
                : nic.description.toLowerCase().includes('hyper-v')
                  ? Cpu
                  : Globe;

            return (
              <div
                key={nic.id}
                className="rounded-2xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--orb-panel)',
                  borderColor: isUp ? 'var(--orb-border-strong)' : 'var(--orb-border)',
                  opacity: isUp ? 1 : 0.68,
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: isUp ? 'rgba(34,211,167,0.12)' : 'var(--orb-surface)',
                        borderColor: isUp ? 'rgba(34,211,167,0.35)' : 'var(--orb-border)',
                        color: isUp ? '#22d3a7' : '#64748b',
                      }}
                    >
                      <NicIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold truncate">{nic.name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono-tabular uppercase font-semibold ${
                            isUp ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-700/40 text-slate-400'
                          }`}
                        >
                          {nic.status}
                        </span>
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--orb-text-dim)' }}>
                        {nic.description}
                      </div>
                    </div>
                  </div>

                  <NicSparkline rx={nic.rxHistory || []} tx={nic.txHistory || []} />
                </div>

                <div
                  className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-tabular pt-2 border-t"
                  style={{ borderColor: 'var(--orb-border)' }}
                >
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                      IPv4 / CIDR
                    </div>
                    <div className="truncate">{nic.ipv4[0] ? `${nic.ipv4[0].address}/${nic.ipv4[0].prefixLength}` : '—'}</div>
                  </div>
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                      Gateway
                    </div>
                    <div className="truncate">{nic.gateways[0] || '—'}</div>
                  </div>
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                      Link / MTU
                    </div>
                    <div>
                      {nic.speedBps > 0 ? formatBps(nic.speedBps) : '—'} · {nic.mtu}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9.5px] uppercase" style={{ color: 'var(--orb-text-dim)' }}>
                      MAC
                    </div>
                    <div className="truncate">{nic.mac || 'Tunnel'}</div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1 text-emerald-400">
                      <ArrowDown className="w-3 h-3" /> {formatBps(nic.rxBps)}
                      <span className="text-[10px] opacity-60">({formatBytes(nic.bytesReceived)})</span>
                    </span>
                    <span className="flex items-center gap-1 text-sky-400">
                      <ArrowUp className="w-3 h-3" /> {formatBps(nic.txBps)}
                      <span className="text-[10px] opacity-60">({formatBytes(nic.bytesSent)})</span>
                    </span>
                  </div>
                  {nic.dnsServers.length > 0 && (
                    <span className="text-[10px] truncate max-w-[160px]" style={{ color: 'var(--orb-text-dim)' }}>
                      DNS: {nic.dnsServers.join(', ')}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

import React, { useState } from 'react';
import { friendlyIpcError } from '@shared/validation';
import { X } from 'lucide-react';
import type { NetworkAdapterInfo, NetworkGroup, ProbeMode } from '@shared/types';

interface AddHostModalProps {
  open: boolean;
  onClose: () => void;
  networks: NetworkGroup[];
  adapters: NetworkAdapterInfo[];
  defaultNetworkId?: string | null;
}

export const AddHostModal: React.FC<AddHostModalProps> = ({ open, onClose, networks, adapters, defaultNetworkId }) => {
  const [networkId, setNetworkId] = useState(defaultNetworkId || networks[0]?.id || 'net-wan');
  const [ip, setIp] = useState('');
  const [alias, setAlias] = useState('');
  const [mode, setMode] = useState<ProbeMode>('icmp');
  const [intervalMs, setIntervalMs] = useState(2000);
  const [timeoutMs, setTimeoutMs] = useState(1200);
  const [payloadSize, setPayloadSize] = useState(32);
  const [ttl, setTtl] = useState(128);
  const [dontFragment, setDontFragment] = useState(false);
  const [tcpPort, setTcpPort] = useState(443);
  const [httpUrl, setHttpUrl] = useState('');
  const [httpExpectedStatus, setHttpExpectedStatus] = useState(200);
  const [dnsQueryDomain, setDnsQueryDomain] = useState('cloudflare.com');
  const [dnsRecordType, setDnsRecordType] = useState<'A' | 'AAAA' | 'TXT' | 'MX'>('A');
  const [sourceIp, setSourceIp] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [pinned, setPinned] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTarget = ip.trim();
    if (!cleanTarget) return;

    const targetNetId = networks.some((n) => n.id === networkId) ? networkId : networks[0]?.id || 'net-wan';
    setError(null);
    setSubmitting(true);
    try {
      await window.orb.addHost({
        networkId: targetNetId,
        ip: cleanTarget,
        alias: alias.trim() || undefined,
        tags: tagsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        pinned,
        trusted: true,
        probe: {
          mode,
          intervalMs,
          timeoutMs,
          payloadSize,
          ttl,
          dontFragment,
          sourceIp: sourceIp || undefined,
          tcpPort: mode === 'tcp' ? tcpPort : undefined,
          httpUrl: mode === 'http' ? httpUrl.trim() || `https://${cleanTarget}` : undefined,
          httpExpectedStatus: mode === 'http' ? httpExpectedStatus : undefined,
          dnsQueryDomain: mode === 'dns' ? dnsQueryDomain.trim() || 'cloudflare.com' : undefined,
          dnsRecordType: mode === 'dns' ? dnsRecordType : undefined,
        },
      });
      setIp('');
      setAlias('');
      setHttpUrl('');
      onClose();
    } catch (err) {
      setError(friendlyIpcError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4" onClick={onClose}>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border p-5 shadow-2xl space-y-4"
        style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border-strong)' }}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Add Multi-Mode Monitor Target</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
              Monitor any IP, domain, TCP port, HTTP(S) endpoint, or DNS server with custom parameters.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/20 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Probe Mode Selector */}
        <div
          className="grid grid-cols-4 gap-1.5 p-1 rounded-xl border"
          style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
        >
          {(['icmp', 'tcp', 'http', 'dns'] as ProbeMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className="py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer"
              style={{
                backgroundColor: mode === m ? 'rgba(34, 211, 167, 0.16)' : 'transparent',
                color: mode === m ? 'var(--orb-accent)' : 'var(--orb-text-muted)',
              }}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Target IP or Hostname
            </label>
            <input
              required
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              placeholder={mode === 'http' ? 'api.example.com' : '192.168.50.1, 1.1.1.1 or 2606:4700:4700::1111'}
              className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Display Alias (optional)
            </label>
            <input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="e.g. Core Firewall, Prod API"
              className="w-full h-9 px-3 rounded-lg border text-xs outline-none focus:border-cyan-400"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Network Group
            </label>
            <select
              value={networkId}
              onChange={(e) => setNetworkId(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              {networks.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Bind Source NIC
            </label>
            <select
              value={sourceIp}
              onChange={(e) => setSourceIp(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value="">Default Routing</option>
              {activeIps.map((a) => (
                <option key={a.ip} value={a.ip}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Mode-specific deep parameters */}
        {mode === 'icmp' && (
          <div
            className="grid grid-cols-3 gap-2.5 p-3 rounded-xl border"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Payload Bytes
              </label>
              <input
                type="number"
                min={0}
                max={65000}
                value={payloadSize}
                onChange={(e) => setPayloadSize(Number(e.target.value))}
                className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                TTL (1-255)
              </label>
              <input
                type="number"
                min={1}
                max={255}
                value={ttl}
                onChange={(e) => setTtl(Number(e.target.value))}
                className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <label className="flex items-center gap-2 text-xs self-end pb-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={dontFragment}
                onChange={(e) => setDontFragment(e.target.checked)}
                className="accent-emerald-400"
              />
              <span>Don&apos;t Frag (DF)</span>
            </label>
          </div>
        )}

        {mode === 'tcp' && (
          <div className="p-3 rounded-xl border" style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}>
            <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
              TCP Port
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={tcpPort}
              onChange={(e) => setTcpPort(Number(e.target.value))}
              className="w-36 h-8 px-2.5 rounded border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
            />
          </div>
        )}

        {mode === 'http' && (
          <div
            className="grid grid-cols-3 gap-2.5 p-3 rounded-xl border"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <div className="col-span-2">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Endpoint URL
              </label>
              <input
                value={httpUrl}
                onChange={(e) => setHttpUrl(e.target.value)}
                placeholder="https://example.com/health"
                className="w-full h-8 px-2.5 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Expected HTTP
              </label>
              <input
                type="number"
                value={httpExpectedStatus}
                onChange={(e) => setHttpExpectedStatus(Number(e.target.value))}
                className="w-full h-8 px-2.5 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
          </div>
        )}

        {mode === 'dns' && (
          <div
            className="grid grid-cols-3 gap-2.5 p-3 rounded-xl border"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          >
            <div className="col-span-2">
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Query Domain
              </label>
              <input
                value={dnsQueryDomain}
                onChange={(e) => setDnsQueryDomain(e.target.value)}
                className="w-full h-8 px-2.5 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
                Record
              </label>
              <select
                value={dnsRecordType}
                onChange={(e) => setDnsRecordType(e.target.value as 'A' | 'AAAA' | 'TXT' | 'MX')}
                className="w-full h-8 px-2 rounded border text-xs font-mono-tabular"
                style={{ backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' }}
              >
                <option value="A">A</option>
                <option value="AAAA">AAAA</option>
                <option value="TXT">TXT</option>
                <option value="MX">MX</option>
              </select>
            </div>
          </div>
        )}

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Interval (ms)
            </label>
            <input
              type="number"
              min={250}
              max={60000}
              step={250}
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Timeout (ms)
            </label>
            <input
              type="number"
              min={200}
              max={10000}
              step={100}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              className="w-full h-9 px-2.5 rounded-lg border text-xs font-mono-tabular"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Tags (csv)
            </label>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="prod, critical"
              className="w-full h-9 px-2.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="text-[11px] rounded-lg border px-3 py-2"
            style={{ color: '#fb7185', borderColor: 'rgba(244,63,94,0.4)' }}
          >
            {error}
          </p>
        )}

        <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--orb-border)' }}>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} className="accent-emerald-400" />
            <span>Pin to Mini-HUD & Watchlist</span>
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs border cursor-pointer"
              style={{ borderColor: 'var(--orb-border)', color: 'var(--orb-text-muted)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Adding…' : 'Start Monitoring'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

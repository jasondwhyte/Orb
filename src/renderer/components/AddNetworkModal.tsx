import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { NetworkAdapterInfo, NetworkKind } from '@shared/types';
import { expandTargets, parseCidr, SCAN_ADDRESS_LIMIT } from '@shared/cidr';
import { friendlyIpcError, MAX_CUSTOM_TARGETS } from '@shared/validation';

const COLORS = ['#22d3a7', '#38bdf8', '#a78bfa', '#f59e0b', '#fb7185', '#34d399', '#818cf8', '#f97316'];

interface AddNetworkModalProps {
  open: boolean;
  onClose: () => void;
  adapters: NetworkAdapterInfo[];
}

export const AddNetworkModal: React.FC<AddNetworkModalProps> = ({ open, onClose, adapters }) => {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<NetworkKind>('custom');
  const [cidr, setCidr] = useState('192.168.1.0/24');
  const [customTargetsText, setCustomTargetsText] = useState('');
  const [sourceIp, setSourceIp] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [autoScanMinutes, setAutoScanMinutes] = useState(0);
  const [scanImmediately, setScanImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const customCount = customTargetsText.trim() ? expandTargets(customTargetsText, MAX_CUSTOM_TARGETS + 1).length : 0;
  const parsedCidr = parseCidr(cidr.trim());
  const sizeHint =
    customCount > MAX_CUSTOM_TARGETS
      ? `Only the first ${MAX_CUSTOM_TARGETS} targets will be kept.`
      : !customCount && parsedCidr && parsedCidr.hostCount > SCAN_ADDRESS_LIMIT
        ? `This range has ${parsedCidr.hostCount.toLocaleString('en-US')} addresses. Each sweep covers the first ${SCAN_ADDRESS_LIMIT.toLocaleString('en-US')}; split it into /20 or smaller networks to cover it all.`
        : null;

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const parsedCustom = customTargetsText.trim() ? expandTargets(customTargetsText, MAX_CUSTOM_TARGETS) : undefined;
      const net = await window.orb.addNetwork({
        name: name.trim(),
        kind,
        cidr: parsedCustom && parsedCustom.length > 0 ? `${parsedCustom.length} targets` : cidr.trim(),
        color,
        sourceIp: sourceIp || undefined,
        autoScanMinutes,
        customTargets: parsedCustom,
      });
      if (scanImmediately) {
        void window.orb.scanNetwork(net.id);
      }
      setName('');
      setCustomTargetsText('');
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
            <h2 className="text-sm font-semibold">Add Network / Subnet / Watchlist</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
              Add a VLAN CIDR block, IP range, or multi-host watchlist bound to any Windows interface.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/20 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Network Name
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Corp VLAN 20, Homelab, Site B"
              className="w-full h-9 px-3 rounded-lg border text-xs outline-none focus:border-cyan-400"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Classification
            </label>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as NetworkKind)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value="local">Local Subnet / VLAN</option>
              <option value="vpn">VPN / Overlay Mesh</option>
              <option value="virtual">Virtual Switch / Lab</option>
              <option value="wan">WAN / Remote Watchlist</option>
              <option value="custom">Custom Scope</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
            CIDR Block or IP Range (e.g. <span className="font-mono-tabular">10.10.0.0/24</span> or{' '}
            <span className="font-mono-tabular">192.168.50.1-192.168.50.100</span>)
          </label>
          <input
            value={cidr}
            onChange={(e) => setCidr(e.target.value)}
            placeholder="10.0.20.0/24"
            className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
            Or Paste Explicit Targets (optional — IPs, hostnames, ranges separated by newline or comma)
          </label>
          <textarea
            rows={3}
            value={customTargetsText}
            onChange={(e) => setCustomTargetsText(e.target.value)}
            placeholder={'10.99.0.1\n10.99.0.11\n10.99.100.1-10.99.100.5'}
            className="w-full p-2.5 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400 resize-none"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Bind Windows Source NIC
            </label>
            <select
              value={sourceIp}
              onChange={(e) => setSourceIp(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value="">Automatic (Windows Routing Table)</option>
              {activeIps.map((item) => (
                <option key={item.ip} value={item.ip}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Auto-Rescan Interval
            </label>
            <select
              value={autoScanMinutes}
              onChange={(e) => setAutoScanMinutes(Number(e.target.value))}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value={0}>Manual only</option>
              <option value={2}>Every 2 minutes</option>
              <option value={5}>Every 5 minutes</option>
              <option value={10}>Every 10 minutes</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every 60 minutes</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1.5">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                className="w-5 h-5 rounded-full transition-transform cursor-pointer"
                style={{
                  backgroundColor: c,
                  transform: color === c ? 'scale(1.2)' : 'scale(1)',
                  outline: color === c ? '2px solid white' : 'none',
                  outlineOffset: '2px',
                }}
              />
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={scanImmediately}
              onChange={(e) => setScanImmediately(e.target.checked)}
              className="accent-emerald-400"
            />
            <span>Sweep immediately</span>
          </label>
        </div>

        {sizeHint && (
          <p className="text-[11px] rounded-lg border px-3 py-2" style={{ color: '#f59e0b', borderColor: 'rgba(245,158,11,0.35)' }}>
            {sizeHint}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="text-[11px] rounded-lg border px-3 py-2"
            style={{ color: '#fb7185', borderColor: 'rgba(244,63,94,0.4)' }}
          >
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--orb-border)' }}>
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
            {submitting ? 'Adding…' : 'Create Network'}
          </button>
        </div>
      </form>
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { NetworkAdapterInfo, NetworkGroup, NetworkKind } from '@shared/types';
import { expandTargets, parseCidr, SCAN_ADDRESS_LIMIT } from '@shared/cidr';
import { friendlyIpcError, MAX_CUSTOM_TARGETS } from '@shared/validation';

const COLORS = ['#22d3a7', '#38bdf8', '#a78bfa', '#f59e0b', '#fb7185', '#34d399', '#818cf8', '#f97316'];

interface AddNetworkModalProps {
  open: boolean;
  editingNetwork?: NetworkGroup | null;
  onClose: () => void;
  adapters: NetworkAdapterInfo[];
}

export const AddNetworkModal: React.FC<AddNetworkModalProps> = ({ open, editingNetwork = null, onClose, adapters }) => {
  const isEditing = Boolean(editingNetwork);
  const isSystemManaged = Boolean(editingNetwork?.isSystemManaged);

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

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    if (editingNetwork) {
      const hasCustomTargets = Boolean(editingNetwork.customTargets && editingNetwork.customTargets.length > 0);
      setName(editingNetwork.name);
      setKind(editingNetwork.kind);
      setCidr(hasCustomTargets ? '' : editingNetwork.cidr);
      setCustomTargetsText(hasCustomTargets ? editingNetwork.customTargets!.join('\n') : '');
      setSourceIp(editingNetwork.sourceIp || '');
      setColor(editingNetwork.color || COLORS[0]);
      setAutoScanMinutes(editingNetwork.autoScanMinutes);
      setScanImmediately(false);
    } else {
      setName('');
      setKind('custom');
      setCidr('192.168.1.0/24');
      setCustomTargetsText('');
      setSourceIp('');
      setColor(COLORS[0]);
      setAutoScanMinutes(0);
      setScanImmediately(true);
    }
  }, [open, editingNetwork]);

  if (!open) return null;

  const customCount = customTargetsText.trim() ? expandTargets(customTargetsText, MAX_CUSTOM_TARGETS + 1).length : 0;
  const parsedCidr = parseCidr(cidr.trim());
  const sizeHint = isSystemManaged
    ? null
    : customCount > MAX_CUSTOM_TARGETS
      ? `Only the first ${MAX_CUSTOM_TARGETS} targets will be kept.`
      : !customCount && parsedCidr && parsedCidr.hostCount > SCAN_ADDRESS_LIMIT
        ? `This range has ${parsedCidr.hostCount.toLocaleString('en-US')} addresses. Each sweep covers the first ${SCAN_ADDRESS_LIMIT.toLocaleString('en-US')}; split it into /20 or smaller networks to cover it all.`
        : null;

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  const hasCurrentSourceIpInActive = !sourceIp || activeIps.some((item) => item.ip === sourceIp);
  const colorChoices = color && !COLORS.includes(color) ? [color, ...COLORS] : COLORS;
  const standardIntervals = [0, 2, 5, 10, 30, 60];
  const hasCustomInterval = !standardIntervals.includes(autoScanMinutes);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      if (editingNetwork) {
        if (isSystemManaged) {
          await window.orb.updateNetwork(editingNetwork.id, {
            name: name.trim(),
            color,
            autoScanMinutes,
          });
        } else {
          const trimmedCustom = customTargetsText.trim();
          const parsedCustom = trimmedCustom ? expandTargets(trimmedCustom, MAX_CUSTOM_TARGETS) : undefined;
          if (trimmedCustom && (!parsedCustom || parsedCustom.length === 0)) {
            setError('No valid IPv4 addresses, ranges, or hostnames found in Explicit Targets.');
            return;
          }
          const hasCustom = Boolean(parsedCustom && parsedCustom.length > 0);
          await window.orb.updateNetwork(editingNetwork.id, {
            name: name.trim(),
            kind,
            cidr: hasCustom ? `${parsedCustom!.length} targets` : cidr.trim(),
            color,
            sourceIp: sourceIp || '',
            autoScanMinutes,
            customTargets: hasCustom ? parsedCustom : [],
          });
        }
        if (scanImmediately) {
          void window.orb.scanNetwork(editingNetwork.id);
        }
        onClose();
        return;
      }

      const trimmedCustom = customTargetsText.trim();
      const parsedCustom = trimmedCustom ? expandTargets(trimmedCustom, MAX_CUSTOM_TARGETS) : undefined;
      if (trimmedCustom && (!parsedCustom || parsedCustom.length === 0)) {
        setError('No valid IPv4 addresses, ranges, or hostnames found in Explicit Targets.');
        return;
      }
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
            <h2 className="text-sm font-semibold">{isEditing ? 'Edit Network' : 'Add Network / Subnet / Watchlist'}</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--orb-text-muted)' }}>
              {isEditing
                ? isSystemManaged
                  ? 'Rename this auto-detected network or change its color and scan schedule. Address range and interface are managed by Windows.'
                  : 'Update this network’s name, address range, explicit targets, source interface, or scan schedule.'
                : 'Add a VLAN CIDR block, IP range, or multi-host watchlist bound to any Windows interface.'}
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
              disabled={isSystemManaged}
              onChange={(e) => setKind(e.target.value as NetworkKind)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none disabled:opacity-60 disabled:cursor-not-allowed"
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
            CIDR Block (e.g. <span className="font-mono-tabular">10.10.0.0/24</span> or{' '}
            <span className="font-mono-tabular">192.168.50.0/24</span>)
          </label>
          <input
            value={cidr}
            disabled={isSystemManaged}
            onChange={(e) => setCidr(e.target.value)}
            placeholder="10.0.20.0/24"
            className="w-full h-9 px-3 rounded-lg border text-xs font-mono-tabular outline-none focus:border-cyan-400 disabled:opacity-60 disabled:cursor-not-allowed"
            style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
          />
        </div>

        {!isSystemManaged && (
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
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--orb-text-muted)' }}>
              Bind Windows Source NIC
            </label>
            <select
              value={sourceIp}
              disabled={isSystemManaged}
              onChange={(e) => setSourceIp(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border text-xs outline-none disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' }}
            >
              <option value="">Automatic (Windows Routing Table)</option>
              {!hasCurrentSourceIpInActive && <option value={sourceIp}>{sourceIp} (current)</option>}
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
              {hasCustomInterval && <option value={autoScanMinutes}>Every {autoScanMinutes} minutes</option>}
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1.5">
            {colorChoices.map((c) => (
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
            <span>{isEditing ? 'Sweep after saving' : 'Sweep immediately'}</span>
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
            {submitting ? (isEditing ? 'Saving…' : 'Adding…') : isEditing ? 'Save Changes' : 'Create Network'}
          </button>
        </div>
      </form>
    </div>
  );
};

import React, { useId, useState } from 'react';
import type { HostRecord, NetworkAdapterInfo, ProbeConfig, ProbeMode } from '@shared/types';
import { FieldLabel, fieldStyle, sectionStyle } from './shared';

const inputClass = 'w-full h-8 px-2 rounded border text-xs font-mono-tabular';

/**
 * A labelled text or number field that saves on blur. The input is remounted whenever the host or the stored value
 * changes, so switching devices never leaves the previous device's value in the box, and a clamped value shows up.
 */
const CommitField: React.FC<{
  label: React.ReactNode;
  title?: string;
  className?: string;
  resetKey: string;
  value: string | number | undefined;
  onCommit: (raw: string) => void;
  type?: 'number' | 'text';
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
}> = ({ label, title, className, resetKey, value, onCommit, type = 'number', ...rest }) => {
  const id = useId();
  return (
    <div className={className}>
      <FieldLabel htmlFor={id} title={title}>
        {label}
      </FieldLabel>
      <input
        key={resetKey}
        id={id}
        type={type}
        defaultValue={value ?? ''}
        onBlur={(e) => onCommit(e.target.value)}
        className={inputClass}
        style={fieldStyle}
        {...rest}
      />
    </div>
  );
};

interface ProbeConfigPanelProps {
  host: HostRecord;
  adapters: NetworkAdapterInfo[];
  /** Global "degraded above" latency, shown as the default for this host's threshold. */
  defaultSlowMs?: number;
}

/** Collapsible per-device probe settings: mode, timing, packet options, source adapter and the slow threshold. */
export const ProbeConfigPanel: React.FC<ProbeConfigPanelProps> = ({ host, adapters, defaultSlowMs }) => {
  const [open, setOpen] = useState(false);
  const ids = useId();
  const probe = host.probe;
  const setProbe = (patch: Partial<ProbeConfig>) => void window.orb.updateHost(host.id, { probe: { ...probe, ...patch } });
  const k = (field: string, v: unknown) => `${host.id}-${field}-${String(v ?? '')}`;

  const activeIps = adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));

  return (
    <div className="rounded-xl border p-3" style={sectionStyle}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider cursor-pointer"
        style={{ color: 'var(--orb-text-muted)' }}
      >
        <span>Monitor Probe Configuration ({probe.mode.toUpperCase()})</span>
        <span>{open ? '−' : '+'}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <FieldLabel htmlFor={`${ids}-mode`}>Mode</FieldLabel>
              <select
                id={`${ids}-mode`}
                value={probe.mode}
                onChange={(e) => setProbe({ mode: e.target.value as ProbeMode })}
                className="w-full h-8 px-2 rounded border text-xs uppercase"
                style={fieldStyle}
              >
                <option value="icmp">ICMP Echo</option>
                <option value="tcp">TCP Connect</option>
                <option value="http">HTTP / HTTPS</option>
                <option value="dns">DNS Query</option>
              </select>
            </div>
            <CommitField
              label="Interval (ms)"
              resetKey={k('interval', probe.intervalMs)}
              min={250}
              max={60000}
              step={250}
              value={probe.intervalMs}
              onCommit={(v) => setProbe({ intervalMs: Math.max(250, Number(v) || 3000) })}
            />
            <CommitField
              label={<>Slow above (ms){defaultSlowMs ? ` · default ${defaultSlowMs}` : ''}</>}
              title="Above this latency the host shows as degraded and the latency alert can fire. Empty uses the global setting."
              className="col-span-2"
              resetKey={k('slow', host.latencyThresholdMs)}
              min={1}
              max={60000}
              placeholder={defaultSlowMs ? String(defaultSlowMs) : 'Global default'}
              value={host.latencyThresholdMs}
              onCommit={(raw) => {
                const v = raw.trim();
                void window.orb.updateHost(host.id, { latencyThresholdMs: v === '' ? null : Math.max(1, Math.round(Number(v))) });
              }}
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <CommitField
              label="Timeout ms"
              resetKey={k('timeout', probe.timeoutMs)}
              value={probe.timeoutMs}
              onCommit={(v) => setProbe({ timeoutMs: Math.max(200, Number(v) || 1000) })}
            />
            <CommitField
              label="Payload B"
              resetKey={k('payload', probe.payloadSize)}
              value={probe.payloadSize}
              onCommit={(v) => setProbe({ payloadSize: Math.max(0, Number(v) || 32) })}
            />
            <CommitField
              label="TTL"
              resetKey={k('ttl', probe.ttl)}
              value={probe.ttl}
              onCommit={(v) => setProbe({ ttl: Math.max(1, Math.min(255, Number(v) || 128)) })}
            />
          </div>

          {probe.mode === 'tcp' && (
            <CommitField
              label="TCP Port"
              resetKey={k('tcpPort', probe.tcpPort)}
              value={probe.tcpPort || 443}
              onCommit={(v) => setProbe({ tcpPort: Number(v) || 443 })}
            />
          )}

          {probe.mode === 'http' && (
            <CommitField
              label="HTTP(S) URL"
              type="text"
              resetKey={k('httpUrl', probe.httpUrl)}
              value={probe.httpUrl || `https://${host.ip}`}
              onCommit={(v) => setProbe({ httpUrl: v })}
            />
          )}

          <div>
            <FieldLabel htmlFor={`${ids}-source`}>Bind Source Adapter IP</FieldLabel>
            <select
              id={`${ids}-source`}
              value={probe.sourceIp || ''}
              onChange={(e) => setProbe({ sourceIp: e.target.value || undefined })}
              className="w-full h-8 px-2 rounded border text-xs"
              style={fieldStyle}
            >
              <option value="">Automatic</option>
              {activeIps.map((a) => (
                <option key={a.ip} value={a.ip}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={probe.dontFragment}
                onChange={(e) => setProbe({ dontFragment: e.target.checked })}
                className="accent-emerald-400"
              />
              <span>Don&apos;t Fragment (DF)</span>
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={host.monitoringEnabled}
                onChange={(e) => void window.orb.updateHost(host.id, { monitoringEnabled: e.target.checked })}
                className="accent-emerald-400"
              />
              <span>Monitor Active</span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useCallback, useState } from 'react';
import type { NetworkAdapterInfo } from '@shared/types';

/** Runs a diagnostic and turns a thrown IPC error into the view's error banner. */
export type RunDiag = (fn: () => Promise<void>) => Promise<void>;

export const cardStyle: React.CSSProperties = { backgroundColor: 'var(--orb-panel)', borderColor: 'var(--orb-border)' };
export const inputStyle: React.CSSProperties = { backgroundColor: 'var(--orb-surface)', borderColor: 'var(--orb-border)' };

export const FieldLabel: React.FC<{ htmlFor?: string; children: React.ReactNode }> = ({ htmlFor, children }) => (
  <label htmlFor={htmlFor} className="block text-[10px] uppercase mb-1" style={{ color: 'var(--orb-text-dim)' }}>
    {children}
  </label>
);

/** Tracks whether a diagnostic is in flight while it runs through runDiag. */
export function useDiagRunner(runDiag: RunDiag): [boolean, (fn: () => Promise<void>) => Promise<void>] {
  const [running, setRunning] = useState(false);
  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setRunning(true);
      try {
        await runDiag(fn);
      } finally {
        setRunning(false);
      }
    },
    [runDiag],
  );
  return [running, run];
}

export function activeAdapterIps(adapters: NetworkAdapterInfo[]) {
  return adapters
    .filter((a) => a.status === 'Up')
    .flatMap((a) => a.ipv4.map((v) => ({ label: `${a.name} (${v.address})`, ip: v.address })));
}

/** The source adapter picker. MTR, Path MTU and the ping burst share one choice, so it shows the same value everywhere. */
export const SourceAdapterSelect: React.FC<{
  id: string;
  adapters: NetworkAdapterInfo[];
  value: string;
  onChange: (ip: string) => void;
}> = ({ id, adapters, value, onChange }) => (
  <select
    id={id}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className="w-full h-9 px-2 rounded-lg border text-xs"
    style={inputStyle}
  >
    <option value="">Auto Routing</option>
    {activeAdapterIps(adapters).map((a) => (
      <option key={a.ip} value={a.ip}>
        {a.label}
      </option>
    ))}
  </select>
);

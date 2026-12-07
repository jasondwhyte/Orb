import { useSyncExternalStore } from 'react';

/**
 * Deep scans in progress, shared by every Deep Scan button. Kept outside any component so the inspector's
 * "Scanning…" state survives switching to another device and back, and a second click can't start a second scan.
 */
const running = new Set<string>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const notify = () => listeners.forEach((l) => l());

export function useDeepScanRunning(hostId: string): boolean {
  return useSyncExternalStore(subscribe, () => running.has(hostId));
}

export async function runDeepScan(hostId: string): Promise<void> {
  if (running.has(hostId)) return;
  running.add(hostId);
  notify();
  try {
    await window.orb.deepScanHost(hostId);
  } finally {
    running.delete(hostId);
    notify();
  }
}

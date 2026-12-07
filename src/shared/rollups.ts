import type { HourlyRollup } from './types';

export interface RollupSummary {
  sent: number;
  ok: number;
  /** Share of probes answered, 0-100. 100 when nothing was sent. */
  uptimePct: number;
  /** Average latency across answered probes, weighted by how many answered each hour. */
  avgRttMs: number | null;
  /** Hours with at least one probe. */
  hours: number;
}

export function summarizeRollups(rollups: HourlyRollup[]): RollupSummary {
  let sent = 0;
  let ok = 0;
  let weighted = 0;
  let weight = 0;
  let hours = 0;
  for (const r of rollups) {
    if (r.sent <= 0) continue;
    hours++;
    sent += r.sent;
    ok += r.ok;
    if (r.avgRttMs !== null && r.ok > 0) {
      weighted += r.avgRttMs * r.ok;
      weight += r.ok;
    }
  }
  return {
    sent,
    ok,
    uptimePct: sent > 0 ? (ok / sent) * 100 : 100,
    avgRttMs: weight > 0 ? Math.round((weighted / weight) * 100) / 100 : null,
    hours,
  };
}

/** Two decimals, rounded down, so a single lost probe never reads as 100%. */
export function formatUptime(pct: number): string {
  if (pct >= 100) return '100%';
  // Truncate to hundredths (never round up to 100%), allowing for float error: 57 of 100 is
  // 56.99999999999999 in floating point and must still show 57.00%.
  const hundredths = Math.min(9999, Math.floor(pct * 100 + 1e-7));
  return `${(hundredths / 100).toFixed(2)}%`;
}

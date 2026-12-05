import type { HostRecord, QuietHours } from './types';

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** True when `now` (local time) is inside the quiet window. Windows may wrap past midnight (22:00-07:00). */
export function isQuietTime(q: QuietHours | undefined, now: Date = new Date()): boolean {
  if (!q?.enabled) return false;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  if (start === end) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

/** Muted for good, or snoozed until a time that hasn't come yet. */
export function isHostSilenced(host: Pick<HostRecord, 'muted' | 'mutedUntil'>, nowMs: number = Date.now()): boolean {
  return host.muted || (host.mutedUntil !== undefined && host.mutedUntil > nowMs);
}

/**
 * The order things happen in at launch. The window opens on what is already saved; reading the adapters,
 * asking Tailscale and reading the ARP cache can take seconds (a cold engine, a slow Tailscale service), so
 * that runs behind the open window and the window is told when it lands.
 */
import fs from 'node:fs';

export interface StartupSteps {
  /** Opens the window and tray from saved state. Must not wait for the network. */
  openWindow: () => void;
  /** Reads adapters, Tailscale and the ARP cache. May take seconds. */
  discover: () => Promise<void>;
  /** Discovery failed; the app carries on with what it has. */
  onDiscoverError: (err: unknown) => void;
  /** Starts probing and the other background work that needs to know which adapters are up. */
  startMonitoring: () => void;
  /** True once the app is on its way out, after which nothing more may start. */
  isQuitting: () => boolean;
}

/**
 * Opens the window straight away and returns a promise for the background work. A failed discovery is
 * handed to onDiscoverError and does not reject it; only an error from one of the other steps does.
 * Monitoring waits for discovery: until the adapters are known, a host behind an adapter that is down
 * would be probed and reported offline.
 */
export function runStartup(steps: StartupSteps): Promise<void> {
  steps.openWindow();
  return (async () => {
    try {
      await steps.discover();
    } catch (err) {
      if (steps.isQuitting()) return;
      steps.onDiscoverError(err);
    }
    if (steps.isQuitting()) return;
    steps.startMonitoring();
  })();
}

/**
 * Saves a report in place of the one before it. The new text is written beside the file and moved over it only
 * once it is complete, so a write that fails (a full disk, say) leaves the previous report readable. Synchronous,
 * so a report saved as the app quits is on disk before the process ends. Returns whether it was saved.
 */
export function saveReportFile(
  file: string,
  report: unknown,
  io: Pick<typeof fs, 'writeFileSync' | 'renameSync' | 'rmSync'> = fs,
): boolean {
  const tmp = `${file}.tmp`;
  try {
    io.writeFileSync(tmp, JSON.stringify(report, null, 2));
    io.renameSync(tmp, file);
    return true;
  } catch {
    try {
      io.rmSync(tmp, { force: true });
    } catch {
      // Nothing more to do about a leftover temp file.
    }
    return false;
  }
}

export interface StartupTiming {
  version: string;
  /** When the process was created, as an ISO date. */
  startedAt: string;
  /** Milliseconds from process creation to each step, in the order they happened. */
  marks: Record<string, number>;
  /** Times the app's main thread stopped answering: when it stopped (ms from process creation) and for how long. */
  stalls: Array<{ atMs: number; forMs: number }>;
  /** Anything else worth knowing about this launch, such as a graphics process that crashed. */
  notes: string[];
}

const MAX_STALLS = 50;
const MAX_NOTES = 50;

/** Records how long after process creation each startup step happened, so a slow launch can be explained. */
export class StartupTimer {
  private readonly marks: Record<string, number> = {};
  private readonly stalls: StartupTiming['stalls'] = [];
  private readonly notes: string[] = [];
  private lastBeat: number | null = null;

  constructor(
    private readonly version: string,
    private readonly processStartMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Notes that a step has happened. Only the first time counts. */
  public mark(name: string): void {
    if (name in this.marks) return;
    this.marks[name] = Math.max(0, Math.round(this.now() - this.processStartMs));
  }

  public has(...names: string[]): boolean {
    return names.every((n) => n in this.marks);
  }

  /**
   * Call on a short repeating timer. A beat that arrives much later than `everyMs` after the one before means
   * the main thread was stuck in between, which is when a window stays blank; that gap is recorded as a stall.
   */
  public beat(everyMs: number, slackMs = 250): void {
    const now = this.now();
    if (this.lastBeat !== null) {
      const late = now - this.lastBeat - everyMs;
      if (late > slackMs && this.stalls.length < MAX_STALLS) {
        this.stalls.push({ atMs: Math.max(0, Math.round(this.lastBeat - this.processStartMs)), forMs: Math.round(now - this.lastBeat) });
      }
    }
    this.lastBeat = now;
  }

  /** Adds a line to the report, stamped with when it happened. */
  public note(text: string): void {
    if (this.notes.length < MAX_NOTES) this.notes.push(`${Math.max(0, Math.round(this.now() - this.processStartMs))} ms: ${text}`);
  }

  public report(): StartupTiming {
    return {
      version: this.version,
      startedAt: new Date(this.processStartMs).toISOString(),
      marks: { ...this.marks },
      stalls: this.stalls.map((s) => ({ ...s })),
      notes: [...this.notes],
    };
  }
}

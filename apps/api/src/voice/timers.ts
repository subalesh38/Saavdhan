import type { Clock } from "@saavdhan/core";

/** Short call timers (ring, silence, keypad). In-process: call sessions live in memory. */
export interface Timers {
  set(key: string, delayMs: number, fn: () => Promise<void>): void;
  clear(key: string): void;
  clearAll(): void;
}

export class RealTimers implements Timers {
  private readonly handles = new Map<string, NodeJS.Timeout>();
  constructor(private readonly onError: (key: string, err: unknown) => void) {}

  set(key: string, delayMs: number, fn: () => Promise<void>): void {
    this.clear(key);
    const h = setTimeout(() => {
      this.handles.delete(key);
      fn().catch((err: unknown) => this.onError(key, err));
    }, Math.max(0, delayMs));
    h.unref?.();
    this.handles.set(key, h);
  }

  clear(key: string): void {
    const h = this.handles.get(key);
    if (h) clearTimeout(h);
    this.handles.delete(key);
  }

  clearAll(): void {
    for (const h of this.handles.values()) clearTimeout(h);
    this.handles.clear();
  }
}

/** Timers driven by a TestClock: call runDue() after advancing the clock. */
export class ManualTimers implements Timers {
  private timers = new Map<string, { runAt: number; seq: number; fn: () => Promise<void> }>();
  private seq = 0;
  readonly failures: { key: string; error: unknown }[] = [];

  constructor(private readonly clock: Clock) {}

  set(key: string, delayMs: number, fn: () => Promise<void>): void {
    this.timers.set(key, { runAt: this.clock.now().getTime() + Math.max(0, delayMs), seq: this.seq++, fn });
  }

  clear(key: string): void {
    this.timers.delete(key);
  }

  clearAll(): void {
    this.timers.clear();
  }

  nextDueAt(): number | null {
    let min: number | null = null;
    for (const t of this.timers.values()) if (min === null || t.runAt < min) min = t.runAt;
    return min;
  }

  pending(): string[] {
    return [...this.timers.keys()];
  }

  async runDue(): Promise<number> {
    let ran = 0;
    for (let guard = 0; guard < 10_000; guard++) {
      const now = this.clock.now().getTime();
      const due = [...this.timers.entries()].filter(([, t]) => t.runAt <= now).sort((a, b) => a[1].runAt - b[1].runAt || a[1].seq - b[1].seq)[0];
      if (!due) return ran;
      this.timers.delete(due[0]);
      try {
        await due[1].fn();
      } catch (error) {
        this.failures.push({ key: due[0], error });
      }
      ran++;
    }
    throw new Error("ManualTimers.runDue: too many iterations");
  }
}

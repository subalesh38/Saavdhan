export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

/** Fully controlled clock for tests. */
export class TestClock implements Clock {
  private current: number;

  constructor(start: Date | number = Date.UTC(2026, 10, 1, 4, 30, 0)) {
    this.current = typeof start === "number" ? start : start.getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new Error("TestClock.advance requires a non-negative number");
    this.current += ms;
  }

  set(date: Date): void {
    this.current = date.getTime();
  }
}

/** Real time plus an adjustable offset. Used by the dev server for /dev/clock/advance. */
export class OffsetClock implements Clock {
  private offsetMs = 0;

  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new Error("OffsetClock.advance requires a non-negative number");
    this.offsetMs += ms;
  }

  reset(): void {
    this.offsetMs = 0;
  }

  get offset(): number {
    return this.offsetMs;
  }
}

export const MS_PER_SECOND = 1000;
export const MS_PER_HOUR = 60 * 60 * 1000;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

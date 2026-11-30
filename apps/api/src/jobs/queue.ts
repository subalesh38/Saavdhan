import PgBoss from "pg-boss";
import type { Clock } from "@saavdhan/core";
import type { Logger } from "../deps.js";

export interface JobPayloads {
  "hold-expiry": { transactionId: string };
  "webhook-delivery": { deliveryId: string };
  "tp-change-apply": { changeId: string };
  "enrol-retry": { bankId: string; customerId: string };
  sweep: Record<string, never>;
}
export type JobName = keyof JobPayloads;
export type JobHandler<N extends JobName> = (data: JobPayloads[N]) => Promise<void>;

export const JOB_NAMES: JobName[] = ["hold-expiry", "webhook-delivery", "tp-change-apply", "enrol-retry", "sweep"];

export interface JobQueue {
  /** Run `name` after `delayMs` (measured on the injected Clock). Handlers must be idempotent. */
  send<N extends JobName>(name: N, data: JobPayloads[N], opts?: { delayMs?: number }): Promise<void>;
  register<N extends JobName>(name: N, handler: JobHandler<N>): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

type AnyHandler = (data: unknown) => Promise<void>;

/**
 * In-process queue driven by a Clock. Used by tests (with TestClock):
 * call `runDue()` after advancing the clock.
 */
export class InMemoryJobQueue implements JobQueue {
  private readonly handlers = new Map<JobName, AnyHandler>();
  private jobs: { seq: number; name: JobName; data: unknown; runAt: number }[] = [];
  private seq = 0;
  readonly failures: { name: JobName; error: unknown }[] = [];

  constructor(private readonly clock: Clock) {}

  async send<N extends JobName>(name: N, data: JobPayloads[N], opts?: { delayMs?: number }): Promise<void> {
    const delay = Math.max(0, opts?.delayMs ?? 0);
    this.jobs.push({ seq: this.seq++, name, data, runAt: this.clock.now().getTime() + delay });
  }

  register<N extends JobName>(name: N, handler: JobHandler<N>): void {
    this.handlers.set(name, handler as AnyHandler);
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  pending(name?: JobName): { name: JobName; data: unknown; runAt: Date }[] {
    return this.jobs
      .filter((j) => name === undefined || j.name === name)
      .map((j) => ({ name: j.name, data: j.data, runAt: new Date(j.runAt) }));
  }

  /** Run every job due at the current clock time, including jobs those jobs enqueue. */
  async runDue(): Promise<number> {
    let ran = 0;
    for (let guard = 0; guard < 10_000; guard++) {
      const now = this.clock.now().getTime();
      const due = this.jobs.filter((j) => j.runAt <= now).sort((a, b) => a.runAt - b.runAt || a.seq - b.seq)[0];
      if (!due) return ran;
      this.jobs = this.jobs.filter((j) => j !== due);
      const handler = this.handlers.get(due.name);
      if (!handler) throw new Error(`No handler registered for job ${due.name}`);
      try {
        await handler(due.data);
      } catch (error) {
        this.failures.push({ name: due.name, error });
      }
      ran++;
    }
    throw new Error("InMemoryJobQueue.runDue: too many iterations");
  }
}

/** Production queue on Postgres via pg-boss. Delays are converted from Clock time to real seconds. */
export class PgBossJobQueue implements JobQueue {
  private readonly boss: PgBoss;
  private readonly handlers = new Map<JobName, AnyHandler>();
  private started = false;

  constructor(
    connectionString: string,
    private readonly logger: Logger,
    private readonly options: { sweepCron?: string | null } = {},
  ) {
    this.boss = new PgBoss({ connectionString, application_name: "saavdhan-api" });
    this.boss.on("error", (err: Error) => this.logger.error({ err: err.message }, "pg-boss error"));
  }

  register<N extends JobName>(name: N, handler: JobHandler<N>): void {
    this.handlers.set(name, handler as AnyHandler);
  }

  async start(): Promise<void> {
    await this.boss.start();
    for (const name of JOB_NAMES) {
      await this.boss.createQueue(name, { name, retryLimit: 3, retryDelay: 2, retryBackoff: true });
    }
    for (const [name, handler] of this.handlers) {
      await this.boss.work(name, { pollingIntervalSeconds: 1 }, async (jobs) => {
        for (const job of jobs) await handler(job.data);
      });
    }
    const cron = this.options.sweepCron === undefined ? "* * * * *" : this.options.sweepCron;
    if (cron) await this.boss.schedule("sweep", cron, {}, { tz: "UTC" });
    this.started = true;
  }

  async send<N extends JobName>(name: N, data: JobPayloads[N], opts?: { delayMs?: number }): Promise<void> {
    if (!this.started) throw new Error("PgBossJobQueue not started");
    const startAfter = Math.max(0, Math.ceil((opts?.delayMs ?? 0) / 1000));
    await this.boss.send(name, data as object, { startAfter });
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.boss.stop({ graceful: true, timeout: 5_000 });
  }
}

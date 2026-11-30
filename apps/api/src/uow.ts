import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { DomainEventName, DomainEvents } from "@saavdhan/core";
import type { WebhookEvent } from "@saavdhan/shared";
import type { Deps } from "./deps.js";
import type { JobName, JobPayloads } from "./jobs/queue.js";
import { toJson } from "./serialize.js";

export type Tx = Prisma.TransactionClient;

/**
 * Unit of work for one DB transaction. Audit rows and webhook outbox rows are written
 * inside the transaction; jobs and domain events are released only after commit.
 */
export class UnitOfWork {
  readonly now: Date;
  private readonly jobs: { name: JobName; data: unknown; delayMs: number }[] = [];
  private readonly events: { name: DomainEventName; payload: unknown }[] = [];

  constructor(
    readonly tx: Tx,
    readonly bankId: string,
    readonly actor: string,
    now: Date,
  ) {
    this.now = now;
  }

  async audit(action: string, entityType: string, entityId: string, before: unknown, after: unknown): Promise<void> {
    await this.tx.auditLog.create({
      data: {
        bankId: this.bankId,
        actor: this.actor,
        action,
        entityType,
        entityId,
        before: before === null || before === undefined ? undefined : toJson(before),
        after: after === null || after === undefined ? undefined : toJson(after),
        createdAt: this.now,
      },
    });
  }

  /** Writes a webhook outbox row and schedules its delivery after commit. */
  async webhook(event: WebhookEvent, data: Record<string, unknown>): Promise<string> {
    const id = randomUUID();
    const payload = { id, type: event, createdAt: this.now.toISOString(), data: toJson(data) };
    await this.tx.webhookDelivery.create({
      data: { id, bankId: this.bankId, event, payload, createdAt: this.now },
    });
    this.schedule("webhook-delivery", { deliveryId: id });
    return id;
  }

  schedule<N extends JobName>(name: N, data: JobPayloads[N], delayMs = 0): void {
    this.jobs.push({ name, data, delayMs });
  }

  emit<K extends DomainEventName>(name: K, payload: DomainEvents[K]): void {
    this.events.push({ name, payload });
  }

  /** @internal */
  async flush(deps: Pick<Deps, "queue" | "bus" | "logger">): Promise<void> {
    for (const j of this.jobs) {
      try {
        await deps.queue.send(j.name, j.data as never, { delayMs: j.delayMs });
      } catch (err) {
        // The sweep job recovers lost hold/TP-change jobs; webhook rows stay PENDING for the sweep.
        deps.logger.error({ job: j.name, err: (err as Error).message }, "failed to enqueue job after commit");
      }
    }
    for (const e of this.events) await deps.bus.emit(e.name, e.payload as never);
  }
}

export interface UowContext {
  bankId: string;
  actor: string;
}

/** Run `fn` in a DB transaction, then release scheduled jobs and domain events. */
export async function runInTx<T>(deps: Deps, ctx: UowContext, fn: (uow: UnitOfWork) => Promise<T>): Promise<T> {
  let uow: UnitOfWork | undefined;
  const result = await deps.prisma.$transaction(
    async (tx) => {
      uow = new UnitOfWork(tx, ctx.bankId, ctx.actor, deps.clock.now());
      return fn(uow);
    },
    { timeout: 15_000, maxWait: 10_000 },
  );
  if (uow) await uow.flush(deps);
  return result;
}

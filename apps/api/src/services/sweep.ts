import type { Deps } from "../deps.js";
import { expireDueHolds } from "./payments.js";
import { applyDueChanges } from "./trusted-persons.js";

/**
 * Safety net run every minute by pg-boss and after /dev/clock/advance:
 * expires due holds, applies due trusted-person changes, re-queues stuck webhooks.
 */
export async function runSweep(deps: Deps): Promise<{ expiredHolds: number; appliedChanges: number; requeuedWebhooks: number }> {
  const expiredHolds = await expireDueHolds(deps);
  const appliedChanges = await applyDueChanges(deps);
  // Webhooks still PENDING with no attempt after 1 minute probably lost their job.
  const stuck = await deps.prisma.webhookDelivery.findMany({
    where: { status: "PENDING", attempts: 0, createdAt: { lte: new Date(deps.clock.now().getTime() - 60_000) } },
    select: { id: true },
    take: 500,
  });
  for (const { id } of stuck) await deps.queue.send("webhook-delivery", { deliveryId: id });
  return { expiredHolds, appliedChanges, requeuedWebhooks: stuck.length };
}

import type { Deps } from "../deps.js";
import { AppError } from "../errors.js";
import { startEnrolment } from "../services/customers.js";
import { expireHold } from "../services/payments.js";
import { runSweep } from "../services/sweep.js";
import { applyChange } from "../services/trusted-persons.js";
import { deliverWebhook } from "../services/webhooks.js";

export function registerJobHandlers(deps: Deps): void {
  deps.queue.register("hold-expiry", async ({ transactionId }) => expireHold(deps, transactionId));
  deps.queue.register("webhook-delivery", async ({ deliveryId }) => deliverWebhook(deps, deliveryId));
  deps.queue.register("tp-change-apply", async ({ changeId }) => {
    await applyChange(deps, changeId);
  });
  // ENROL call ended without a choice: try again later (idempotent: skipped once enrolled).
  deps.queue.register("enrol-retry", async ({ bankId, customerId }) => {
    try {
      await startEnrolment(deps, bankId, customerId);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  });
  deps.queue.register("sweep", async () => {
    const r = await runSweep(deps);
    if (r.expiredHolds || r.appliedChanges || r.requeuedWebhooks) deps.logger.info(r, "sweep");
  });
}

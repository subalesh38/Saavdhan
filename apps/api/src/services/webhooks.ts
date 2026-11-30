import type { Deps } from "../deps.js";
import { signWebhook } from "../crypto.js";

/**
 * Deliver one webhook outbox row. Idempotent: delivered/failed rows are ignored.
 * On failure the job re-enqueues itself with exponential backoff until WEBHOOK_MAX_ATTEMPTS.
 */
export async function deliverWebhook(deps: Deps, deliveryId: string): Promise<void> {
  const delivery = await deps.prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { bank: true } });
  if (!delivery || delivery.status !== "PENDING") return;

  const { bank } = delivery;
  if (!bank.webhookUrl || !bank.webhookSecret) {
    await deps.prisma.webhookDelivery.updateMany({
      where: { id: deliveryId, status: "PENDING" },
      data: { status: "SKIPPED", lastError: "bank has no webhook configured" },
    });
    return;
  }

  const body = JSON.stringify(delivery.payload);
  const secret = deps.cipher.decrypt(bank.webhookSecret);
  const attempt = delivery.attempts + 1;
  let error: string | null = null;
  try {
    const res = await deps.webhookSender.post(bank.webhookUrl, body, {
      "x-saavdhan-signature": signWebhook(body, secret),
      "x-saavdhan-event": delivery.event,
      "x-saavdhan-delivery": delivery.id,
    });
    if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.name : "send failed";
  }

  if (error === null) {
    await deps.prisma.webhookDelivery.updateMany({
      where: { id: deliveryId, status: "PENDING" },
      data: { status: "DELIVERED", attempts: attempt, deliveredAt: deps.clock.now(), lastError: null },
    });
    return;
  }

  const exhausted = attempt >= deps.env.WEBHOOK_MAX_ATTEMPTS;
  await deps.prisma.webhookDelivery.updateMany({
    where: { id: deliveryId, status: "PENDING" },
    data: { attempts: attempt, lastError: error, status: exhausted ? "FAILED" : "PENDING" },
  });
  deps.logger.warn({ deliveryId, attempt, error, exhausted }, "webhook delivery failed");
  if (!exhausted) {
    const delayMs = deps.env.WEBHOOK_BACKOFF_BASE_MS * 2 ** (attempt - 1);
    await deps.queue.send("webhook-delivery", { deliveryId }, { delayMs });
  }
}

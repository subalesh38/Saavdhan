import { generateApiKey, generateSecret, hashApiKey } from "../crypto.js";
import type { Deps } from "../deps.js";
import { notFound } from "../errors.js";
import { runInTx } from "../uow.js";

// ---------------------------------------------------------------- live API traffic (in memory, no bodies)

export interface TrafficEntry {
  at: string;
  method: string;
  path: string;
  status: number;
  auth: "api-key" | "officer";
  ms: number;
}

const traffic = new Map<string, TrafficEntry[]>();
const MAX_TRAFFIC = 200;

/** Record one bank API request: method, path (no query string), status, auth kind, duration. Never bodies. */
export function recordTraffic(bankId: string, e: TrafficEntry): void {
  const list = traffic.get(bankId) ?? [];
  list.push(e);
  if (list.length > MAX_TRAFFIC) list.splice(0, list.length - MAX_TRAFFIC);
  traffic.set(bankId, list);
}

export function listTraffic(bankId: string, limit: number): { entries: TrafficEntry[] } {
  return { entries: [...(traffic.get(bankId) ?? [])].reverse().slice(0, limit) };
}

// ---------------------------------------------------------------- bank connection

export async function bankConnection(deps: Deps, bankId: string) {
  const bank = await deps.prisma.bank.findUnique({ where: { id: bankId } });
  if (!bank) throw notFound("Bank");
  const pending = await deps.prisma.webhookDelivery.count({ where: { bankId, status: "PENDING" } });
  return {
    id: bank.id,
    name: bank.name,
    callerId: bank.callerId,
    webhookUrl: bank.webhookUrl,
    webhookSecretSet: !!bank.webhookSecret,
    apiKeySet: true,
    mode: deps.env.APP_MODE,
    pendingWebhooks: pending,
  };
}

/** Issue a new API key. The old one stops working at once. The new key is returned only this once. */
export async function rotateApiKey(deps: Deps, bankId: string): Promise<{ apiKey: string }> {
  const apiKey = generateApiKey();
  await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await uow.tx.bank.update({ where: { id: bankId }, data: { apiKeyHash: hashApiKey(apiKey) } });
    await uow.audit("API_KEY_ROTATED", "Bank", bankId, null, { rotated: true });
  });
  return { apiKey };
}

/** Set (or clear) the webhook URL. A signing secret is created the first time and returned only then. */
export async function setWebhook(deps: Deps, bankId: string, url: string | null): Promise<{ webhookUrl: string | null; secret?: string }> {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const bank = await uow.tx.bank.findUniqueOrThrow({ where: { id: bankId } });
    let secret: string | undefined;
    const data: { webhookUrl: string | null; webhookSecret?: string } = { webhookUrl: url };
    if (url && !bank.webhookSecret) {
      secret = generateSecret();
      data.webhookSecret = deps.cipher.encrypt(secret);
    }
    await uow.tx.bank.update({ where: { id: bankId }, data });
    await uow.audit("WEBHOOK_UPDATED", "Bank", bankId, { webhookUrl: bank.webhookUrl }, { webhookUrl: url, secretCreated: !!secret });
    return { webhookUrl: url, ...(secret ? { secret } : {}) };
  });
}

export async function rotateWebhookSecret(deps: Deps, bankId: string): Promise<{ secret: string }> {
  const secret = generateSecret();
  await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await uow.tx.bank.update({ where: { id: bankId }, data: { webhookSecret: deps.cipher.encrypt(secret) } });
    await uow.audit("WEBHOOK_SECRET_ROTATED", "Bank", bankId, null, { rotated: true });
  });
  return { secret };
}

export async function listWebhookDeliveries(deps: Deps, bankId: string, limit: number) {
  const rows = await deps.prisma.webhookDelivery.findMany({ where: { bankId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  return {
    deliveries: rows.map((d) => ({
      id: d.id,
      event: d.event,
      status: d.status,
      attempts: d.attempts,
      lastError: d.lastError,
      createdAt: d.createdAt.toISOString(),
      deliveredAt: d.deliveredAt?.toISOString() ?? null,
    })),
  };
}

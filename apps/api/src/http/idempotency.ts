import type { Prisma } from "@prisma/client";
import { Prisma as P } from "@prisma/client";
import type { FastifyReply, FastifyRequest } from "fastify";
import { sha256Hex } from "../crypto.js";
import { AppError } from "../errors.js";
import { requireBank } from "./auth.js";

export const IDEMPOTENCY_HEADER = "idempotency-key";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function idempotencyKeyOf(request: FastifyRequest): string {
  if (!request.idempotency) throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header is required");
  return request.idempotency.key;
}

/** preHandler: require Idempotency-Key on writes; replay the stored response for a repeated key. */
export async function idempotencyPreHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!WRITE_METHODS.has(request.method)) return;
  const bank = requireBank(request);
  const raw = request.headers[IDEMPOTENCY_HEADER];
  const key = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!key) throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header is required");
  if (key.length > 128) throw new AppError(400, "IDEMPOTENCY_KEY_INVALID", "Idempotency-Key is too long");

  const requestHash = sha256Hex(`${request.method} ${request.url}\n${JSON.stringify(request.body ?? null)}`);
  const prisma = request.server.deps.prisma;

  try {
    const record = await prisma.idempotencyRecord.create({ data: { bankId: bank.id, key, requestHash } });
    request.idempotency = { recordId: record.id, key, replayed: false };
    return;
  } catch (err) {
    if (!(err instanceof P.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }

  const existing = await prisma.idempotencyRecord.findUnique({ where: { bankId_key: { bankId: bank.id, key } } });
  if (!existing) throw new AppError(409, "IDEMPOTENCY_RETRY", "Concurrent request with this key; retry");
  if (existing.requestHash !== requestHash) {
    throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "Idempotency-Key was already used for a different request");
  }
  if (existing.state !== "COMPLETED" || existing.responseStatus === null) {
    throw new AppError(409, "REQUEST_IN_PROGRESS", "A request with this Idempotency-Key is still being processed");
  }
  request.idempotency = { recordId: existing.id, key, replayed: true };
  reply.header("idempotent-replayed", "true");
  return reply.code(existing.responseStatus).send(existing.responseBody);
}

/** onSend: store the response for the key (5xx responses are not stored, so the client may retry). */
export async function idempotencyOnSend(request: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  const state = request.idempotency;
  if (!state || state.replayed) return payload;
  const prisma = request.server.deps.prisma;
  if (reply.statusCode >= 500) {
    await prisma.idempotencyRecord.deleteMany({ where: { id: state.recordId, state: "IN_PROGRESS" } });
    return payload;
  }
  let body: Prisma.InputJsonValue | typeof P.JsonNull = P.JsonNull;
  if (typeof payload === "string" && payload.length > 0) {
    try {
      body = JSON.parse(payload) as Prisma.InputJsonValue;
    } catch {
      body = P.JsonNull;
    }
  }
  await prisma.idempotencyRecord.update({
    where: { id: state.recordId },
    data: { state: "COMPLETED", responseStatus: reply.statusCode, responseBody: body },
  });
  return payload;
}

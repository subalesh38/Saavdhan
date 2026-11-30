import type { FastifyRequest } from "fastify";
import { hashApiKey } from "../crypto.js";
import { AppError } from "../errors.js";
import { verifySession } from "./session.js";

export const API_KEY_HEADER = "x-api-key";

function header(request: FastifyRequest, name: string): string | undefined {
  const raw = request.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Bank authentication: either the bank's X-Api-Key (machine-to-machine) or an officer's
 * `Authorization: Bearer <session>` from POST /auth/login (the web app).
 */
export async function authenticateBank(request: FastifyRequest): Promise<void> {
  const { prisma, env } = request.server.deps;
  const key = header(request, API_KEY_HEADER);
  if (key) {
    const bank = await prisma.bank.findUnique({ where: { apiKeyHash: hashApiKey(key) } });
    if (!bank) throw new AppError(401, "UNAUTHENTICATED", "Invalid API key");
    request.bank = bank;
    return;
  }
  const auth = header(request, "authorization");
  if (auth?.startsWith("Bearer ")) {
    // Session lifetime uses real time, not the (dev-adjustable) bank clock.
    const session = verifySession(auth.slice(7), env.ENCRYPTION_KEY, Date.now());
    if (!session) throw new AppError(401, "UNAUTHENTICATED", "Session expired or invalid; sign in again");
    const officer = await prisma.officer.findUnique({ where: { email: session.email }, include: { bank: true } });
    if (!officer) throw new AppError(401, "UNAUTHENTICATED", "Unknown officer");
    request.bank = officer.bank;
    return;
  }
  throw new AppError(401, "UNAUTHENTICATED", "Missing X-Api-Key or officer session");
}

export function requireBank(request: FastifyRequest) {
  if (!request.bank) throw new AppError(401, "UNAUTHENTICATED", "Not authenticated");
  return request.bank;
}

/** Rate-limit bucket: per bank (hash of key), per officer session, else per IP. */
export function rateLimitKey(request: FastifyRequest): string {
  const key = header(request, API_KEY_HEADER);
  if (key) return `bank:${hashApiKey(key)}`;
  const auth = header(request, "authorization");
  if (auth?.startsWith("Bearer ")) return `session:${hashApiKey(auth.slice(7))}`;
  return `ip:${request.ip}`;
}

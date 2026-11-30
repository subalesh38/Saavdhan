import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless officer session tokens: base64url(JSON{em,exp}).base64url(HMAC-SHA256).
 * Keyed by a key derived from ENCRYPTION_KEY; nothing is stored server-side. The officer is identified by
 * e-mail (signed, so it cannot be forged) – this survives a dev data reset, which recreates officer rows.
 */
export interface OfficerSession {
  email: string;
  /** Expiry, epoch ms. */
  exp: number;
}

function key(encryptionKey: string): Buffer {
  return createHmac("sha256", Buffer.from(encryptionKey, "base64")).update("officer-session-v1").digest();
}

export function signSession(s: OfficerSession, encryptionKey: string): string {
  const body = Buffer.from(JSON.stringify({ em: s.email, exp: s.exp })).toString("base64url");
  const sig = createHmac("sha256", key(encryptionKey)).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySession(token: string, encryptionKey: string, nowMs: number): OfficerSession | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(createHmac("sha256", key(encryptionKey)).update(body).digest("base64url"));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { em?: unknown; exp?: unknown };
    if (typeof p.em !== "string" || typeof p.exp !== "number") return null;
    if (p.exp <= nowMs) return null;
    return { email: p.em, exp: p.exp };
  } catch {
    return null;
  }
}

export function secretsEqual(a: string, b: string): boolean {
  const x = createHmac("sha256", "cmp").update(a).digest();
  const y = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(x, y);
}

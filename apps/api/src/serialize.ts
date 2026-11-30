import type { Prisma } from "@prisma/client";

/**
 * Convert a value to JSON safe for audit logs and API responses:
 * bigint -> number, Date -> ISO string, and any encrypted/phone field removed.
 */
export function toJson(value: unknown): Prisma.InputJsonValue {
  return convert(value) as Prisma.InputJsonValue;
}

function convert(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(convert);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/phone|secret|apikey/i.test(k)) continue;
      if (v === undefined) continue;
      out[k] = convert(v);
    }
    return out;
  }
  return value;
}

export function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

export function maskAccountRef(ref: string): string {
  return ref.length <= 4 ? ref : `${"*".repeat(Math.min(ref.length - 4, 8))}${ref.slice(-4)}`;
}

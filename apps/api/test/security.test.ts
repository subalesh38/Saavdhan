import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { FieldCipher, maskPhone } from "../src/crypto.js";
import { createTestContext, disconnectShared, type TestContext } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, "..");
const repoRoot = path.resolve(apiDir, "../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Split identifiers and words: "userPinCode" -> ["user", "pin", "code"]. */
function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

const FORBIDDEN = new Set(["otp", "pin", "mpin", "upipin", "password", "passwd", "passcode"]);

describe("Saavdhan never stores or requests OTP, PIN or password", () => {
  it("no schema field, shared schema or route source contains those words", () => {
    const files = [
      path.join(apiDir, "prisma/schema.prisma"),
      ...walk(path.join(apiDir, "src/routes")),
      ...walk(path.join(repoRoot, "packages/shared/src")),
    ];
    for (const f of files) {
      const hits = words(readFileSync(f, "utf8")).filter((w) => FORBIDDEN.has(w));
      expect({ file: path.relative(repoRoot, f), hits }).toEqual({ file: path.relative(repoRoot, f), hits: [] });
    }
  });

  it("no registered route path contains those words", async () => {
    const ctx = await createTestContext({ devRoutes: true });
    try {
      const routes = ctx.app.printRoutes({ commonPrefix: false });
      expect(words(routes).filter((w) => FORBIDDEN.has(w))).toEqual([]);
      expect(ctx.app.hasRoute({ method: "POST", url: "/v1/payments/evaluate" })).toBe(true);
      expect(routes).toContain("/evaluate");
    } finally {
      await ctx.close();
    }
  });
});

describe("audit log is append-only", () => {
  it("no code updates or deletes audit rows", () => {
    const sources = [...walk(path.join(apiDir, "src")), ...walk(path.join(apiDir, "prisma")).filter((f) => f.endsWith(".ts"))];
    for (const f of sources) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/auditLog\s*\.\s*(update|updateMany|delete|deleteMany|upsert)\b/);
    }
  });

  describe("database trigger", () => {
    let ctx: TestContext;
    beforeEach(async () => {
      ctx = await createTestContext();
    });
    afterEach(async () => {
      await ctx.close();
    });

    it("rejects UPDATE and DELETE on AuditLog", async () => {
      const row = await ctx.prisma.auditLog.findFirstOrThrow();
      await expect(ctx.prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET action = 'X' WHERE id = '${row.id}'`)).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = '${row.id}'`)).rejects.toThrow(/append-only/);
    });

    it("only one ACTIVE trusted person per customer is allowed by the database", async () => {
      const tp = await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: ctx.seed.trustedPersons.neha } });
      await expect(
        ctx.prisma.trustedPerson.create({
          data: { customerId: tp.customerId, name: "X", relation: "x", phoneEncrypted: tp.phoneEncrypted, preferredLanguage: "en", status: "ACTIVE", createdAt: new Date() },
        }),
      ).rejects.toThrow();
    });
  });
});

describe("privacy helpers", () => {
  it("AES-256-GCM round-trips and detects tampering", () => {
    const cipher = new FieldCipher(Buffer.alloc(32, 7).toString("base64"));
    const a = cipher.encrypt("+919876543210");
    const b = cipher.encrypt("+919876543210");
    expect(a).not.toBe(b);
    expect(cipher.decrypt(a)).toBe("+919876543210");
    const parts = a.split(":");
    const tampered = [...parts.slice(0, 3), Buffer.from("x").toString("base64")].join(":");
    expect(() => cipher.decrypt(tampered)).toThrow();
  });

  it("masks phones to the last 4 digits", () => {
    expect(maskPhone("+919876543210")).toBe("+91******3210");
  });
});

afterAll(disconnectShared);

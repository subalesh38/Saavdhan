/**
 * First-start setup for the real application (`pnpm voice wake up`). Idempotent.
 * Creates the bank, its default settings and the officer – never fake customers. A new API key is printed once.
 */
import { PrismaClient } from "@prisma/client";
import { DEFAULT_BANK_SETTINGS } from "@saavdhan/core";
import { loadEnv } from "../src/config.js";
import { generateApiKey, hashApiKey } from "../src/crypto.js";

async function main(): Promise<void> {
  const env = loadEnv();
  if (env.APP_MODE !== "live") throw new Error("live-setup is for APP_MODE=live (pnpm voice wake up)");
  const bankName = process.env.LIVE_BANK_NAME?.trim() || "Sahyadri Bank";
  const callerId = process.env.LIVE_CALLER_ID?.trim() || "Sahyadri Bank (Official) 1600-000-111";
  const officerEmail = (process.env.LIVE_OFFICER_EMAIL?.trim() || "officer@sahyadri.test").toLowerCase();
  const prisma = new PrismaClient();
  try {
    let bank = await prisma.bank.findFirst({ orderBy: { createdAt: "asc" } });
    let apiKey: string | null = null;
    if (!bank) {
      apiKey = generateApiKey();
      bank = await prisma.bank.create({
        data: {
          name: bankName,
          callerId,
          apiKeyHash: hashApiKey(apiKey),
          settings: {
            create: {
              ...DEFAULT_BANK_SETTINGS,
              tpThresholdPaise: BigInt(DEFAULT_BANK_SETTINGS.tpThresholdPaise),
              cumulativeLimitPaise: BigInt(DEFAULT_BANK_SETTINGS.cumulativeLimitPaise),
              enabledLanguages: [...DEFAULT_BANK_SETTINGS.enabledLanguages],
            },
          },
        },
      });
      await prisma.auditLog.create({
        data: { bankId: bank.id, actor: "system:live-setup", action: "BANK_CREATED", entityType: "Bank", entityId: bank.id, after: { name: bankName }, createdAt: new Date() },
      });
    }
    await prisma.officer.upsert({
      where: { email: officerEmail },
      create: { bankId: bank.id, email: officerEmail, name: "Bank officer" },
      update: {},
    });
    if (apiKey) {
      console.log(`[saavdhan] Live bank created: ${bank.name}`);
      console.log(`[saavdhan] Bank API key (shown ONCE – store it in your core banking system): ${apiKey}`);
    } else {
      console.log(`[saavdhan] Live bank: ${bank.name} (already set up). Lost the API key? Rotate it in the Bank connection console.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

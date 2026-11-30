import { PrismaClient } from "@prisma/client";
import { SystemClock } from "@saavdhan/core";
import { loadEnv } from "../src/config.js";
import { FieldCipher } from "../src/crypto.js";
import { SEED_BANK_NAME, SEED_CALLER_ID, SEED_OFFICER_EMAIL, seed } from "../src/seed-data.js";

async function main(): Promise<void> {
  const env = loadEnv();
  if (env.NODE_ENV === "production") throw new Error("Refusing to seed a production database");
  const prisma = new PrismaClient();
  try {
    const existing = await prisma.bank.findFirst({ where: { name: SEED_BANK_NAME } });
    if (existing) {
      // Upgrade an older seed in place (officer sign-in and official caller ID were added in Prompt 3).
      if (existing.callerId !== SEED_CALLER_ID) await prisma.bank.update({ where: { id: existing.id }, data: { callerId: SEED_CALLER_ID } });
      await prisma.officer.upsert({
        where: { email: SEED_OFFICER_EMAIL },
        create: { bankId: existing.id, email: SEED_OFFICER_EMAIL, name: "Priya Deshmukh" },
        update: {},
      });
      console.log(`"${SEED_BANK_NAME}" already seeded (bank ${existing.id}). Use POST /dev/reset to wipe and reseed.`);
      return;
    }
    const r = await seed(prisma, new FieldCipher(env.ENCRYPTION_KEY), new SystemClock(), { apiKey: env.DEV_API_KEY });
    console.log("Seeded Sahyadri Bank");
    console.log(`  bankId          ${r.bankId}`);
    console.log(`  DEV API KEY     ${r.apiKey}`);
    console.log(`  webhook secret  ${r.webhookSecret}`);
    console.log(`  Suresh Kulkarni ${r.customers.suresh}  (externalRef SAH-CUST-0001, enrolled, TP Neha ${r.trustedPersons.neha})`);
    console.log(`  Lakshmi Iyer    ${r.customers.lakshmi}  (SAH-CUST-0002, NOT_ENROLLED)`);
    console.log(`  Arjun Reddy     ${r.customers.arjun}  (SAH-CUST-0003, aged 45)`);
    console.log(`  contacts        Neha ${r.contacts.neha}, Rahul ${r.contacts.rahul}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

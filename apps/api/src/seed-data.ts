import type { Prisma, PrismaClient } from "@prisma/client";
import { DEFAULT_BANK_SETTINGS, MS_PER_DAY, type Clock } from "@saavdhan/core";
import { generateApiKey, generateSecret, hashApiKey, type FieldCipher } from "./crypto.js";

export const SEED_BANK_NAME = "Sahyadri Bank";
export const SEED_CALLER_ID = "Sahyadri Bank (Official) 1600-000-111";
export const SEED_OFFICER_EMAIL = "officer@sahyadri.test";

const TABLES = [
  "AuditLog",
  "CallTurn",
  "Officer",
  "Alert",
  "Call",
  "ConsentRecord",
  "TrustedPersonApproval",
  "TrustedPersonChange",
  "RiskEvaluation",
  "Transaction",
  "Payee",
  "Contact",
  "TrustedPerson",
  "Customer",
  "WebhookDelivery",
  "IdempotencyRecord",
  "BankSettings",
  "Bank",
];

/** Delete ALL application data (dev/test only). TRUNCATE bypasses the audit UPDATE/DELETE trigger by design. */
export async function truncateAll(prisma: PrismaClient): Promise<void> {
  const list = TABLES.map((t) => `"${t}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

export interface SeedResult {
  bankId: string;
  apiKey: string;
  webhookSecret: string;
  customers: { suresh: string; lakshmi: string; arjun: string };
  trustedPersons: { neha: string };
  contacts: { neha: string; rahul: string };
}

export async function seed(
  prisma: PrismaClient,
  cipher: FieldCipher,
  clock: Clock,
  opts: { apiKey?: string; webhookUrl?: string | null; enrolSuresh?: boolean } = {},
): Promise<SeedResult> {
  return prisma.$transaction((tx) => seedInTx(tx, cipher, clock, opts), { timeout: 30_000 });
}

/**
 * Wipe and reseed in ONE transaction (dev reset / scenario load). Concurrent requests wait on the TRUNCATE lock
 * and then see the new data – never an empty database (which would, e.g., sign the officer out).
 */
export async function resetAndSeed(
  prisma: PrismaClient,
  cipher: FieldCipher,
  clock: Clock,
  opts: { apiKey?: string; webhookUrl?: string | null; enrolSuresh?: boolean } = {},
): Promise<SeedResult> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
      return seedInTx(tx, cipher, clock, opts);
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}

async function seedInTx(
  tx: Prisma.TransactionClient,
  cipher: FieldCipher,
  clock: Clock,
  opts: { apiKey?: string; webhookUrl?: string | null; enrolSuresh?: boolean },
): Promise<SeedResult> {
  const now = clock.now();
  const daysAgo = (d: number) => new Date(now.getTime() - d * MS_PER_DAY);
  const apiKey = opts.apiKey && opts.apiKey.length > 0 ? opts.apiKey : generateApiKey();
  const webhookSecret = generateSecret();
  const enrolSuresh = opts.enrolSuresh ?? true;
  {
    const bank = await tx.bank.create({
      data: {
        name: SEED_BANK_NAME,
        apiKeyHash: hashApiKey(apiKey),
        webhookUrl: opts.webhookUrl ?? null,
        webhookSecret: cipher.encrypt(webhookSecret),
        callerId: SEED_CALLER_ID,
        createdAt: now,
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

    const suresh = await tx.customer.create({
      data: {
        bankId: bank.id,
        externalRef: "SAH-CUST-0001",
        name: "Suresh Kulkarni",
        dateOfBirth: new Date("1955-08-15T00:00:00Z"),
        phoneEncrypted: cipher.encrypt("+919800000001"),
        preferredLanguage: "mr",
        enrolmentStatus: enrolSuresh ? "ENROLLED" : "NOT_ENROLLED",
        createdAt: daysAgo(400),
      },
    });
    const neha = await tx.contact.create({
      data: { customerId: suresh.id, name: "Neha Kulkarni", relation: "daughter", phoneEncrypted: cipher.encrypt("+919800000002"), createdAt: daysAgo(90) },
    });
    const rahul = await tx.contact.create({
      data: { customerId: suresh.id, name: "Rahul Kulkarni", relation: "son", phoneEncrypted: cipher.encrypt("+919800000003"), createdAt: daysAgo(90) },
    });
    const nehaTp = !enrolSuresh ? null : await tx.trustedPerson.create({
      data: {
        customerId: suresh.id,
        contactId: neha.id,
        name: neha.name,
        relation: neha.relation,
        phoneEncrypted: neha.phoneEncrypted,
        preferredLanguage: "hi",
        status: "ACTIVE",
        activeFrom: daysAgo(90),
        createdAt: daysAgo(90),
      },
    });
    if (nehaTp) await tx.consentRecord.createMany({
      data: [
        { subjectType: "CUSTOMER", subjectId: suresh.id, purpose: "ENROLMENT", accepted: true, method: "VOICE", evidenceRef: "seed", createdAt: daysAgo(90) },
        { subjectType: "TRUSTED_PERSON", subjectId: nehaTp.id, purpose: "TRUSTED_PERSON", accepted: true, method: "VOICE", evidenceRef: "seed", createdAt: daysAgo(90) },
      ],
    });
    await tx.payee.createMany({
      data: [
        { customerId: suresh.id, name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471", firstPaidAt: daysAgo(300), createdAt: daysAgo(300) },
        { customerId: suresh.id, name: "City Pharmacy", accountRef: "CITYPHARM-0099", firstPaidAt: daysAgo(200), createdAt: daysAgo(200) },
      ],
    });

    const lakshmi = await tx.customer.create({
      data: {
        bankId: bank.id,
        externalRef: "SAH-CUST-0002",
        name: "Lakshmi Iyer",
        dateOfBirth: new Date("1950-03-02T00:00:00Z"),
        phoneEncrypted: cipher.encrypt("+919800000004"),
        preferredLanguage: "ta",
        enrolmentStatus: "NOT_ENROLLED",
        createdAt: daysAgo(100),
      },
    });
    const arjun = await tx.customer.create({
      data: {
        bankId: bank.id,
        externalRef: "SAH-CUST-0003",
        name: "Arjun Reddy",
        dateOfBirth: new Date("1981-01-10T00:00:00Z"),
        phoneEncrypted: cipher.encrypt("+919800000005"),
        preferredLanguage: "te",
        enrolmentStatus: "ENROLLED",
        createdAt: daysAgo(100),
      },
    });

    await tx.officer.create({ data: { bankId: bank.id, email: SEED_OFFICER_EMAIL, name: "Priya Deshmukh", createdAt: now } });

    await tx.auditLog.create({
      data: {
        bankId: bank.id,
        actor: "system:seed",
        action: "SEEDED",
        entityType: "Bank",
        entityId: bank.id,
        after: { customers: [suresh.id, lakshmi.id, arjun.id], trustedPersons: nehaTp ? [nehaTp.id] : [] },
        createdAt: now,
      },
    });

    return {
      bankId: bank.id,
      apiKey,
      webhookSecret,
      customers: { suresh: suresh.id, lakshmi: lakshmi.id, arjun: arjun.id },
      trustedPersons: { neha: nehaTp?.id ?? "" },
      contacts: { neha: neha.id, rahul: rahul.id },
    };
  }
}

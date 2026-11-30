import type { Language } from "@prisma/client";
import { MONEY_MOVED_STATUSES, ageInYears, type RiskReason } from "@saavdhan/core";
import { describeReason, type VoiceSettingsDto } from "@saavdhan/shared";
import type { VoiceSettings } from "@saavdhan/voice";
import type { Deps } from "../deps.js";
import { notFound, unprocessable } from "../errors.js";
import { runInTx } from "../uow.js";
import { getCustomer, trustedPersonDto } from "./common.js";
import { loadSettings } from "./settings.js";

const VOICE_KEYS = [
  "silenceTimeoutMs",
  "keypadTimeoutMs",
  "failuresBeforeKeypad",
  "sttFailuresBeforeKeypad",
  "noiseNoSpeechProb",
  "noiseMinDurationSec",
  "lowAvgLogprob",
  "fuzzyMinGraphemes",
  "fuzzyMaxDistance",
  "langSwitchConsecutive",
  "seniorRate",
  "trustedPersonRate",
  "sttTimeoutMs",
  "sttRetries",
  "sttMaxBytes",
  "ringTimeoutMs",
  "scamMinSignals",
  "saidLineDays",
  "enrolRetryHours",
  "maxRecoverRepeats",
] as const satisfies readonly (keyof VoiceSettingsDto & keyof VoiceSettings)[];

export function voiceDto(s: VoiceSettings): VoiceSettingsDto {
  return Object.fromEntries(VOICE_KEYS.map((k) => [k, s[k]])) as VoiceSettingsDto;
}

/** Per-bank VoiceSettings = env defaults + the bank's validated overrides. */
export async function voiceSettingsFor(deps: Deps, bankId: string, base: VoiceSettings): Promise<VoiceSettings> {
  const s = await deps.prisma.bankSettings.findUnique({ where: { bankId }, select: { voiceOverrides: true } });
  const overrides = (s?.voiceOverrides ?? {}) as Partial<VoiceSettingsDto>;
  const merged: VoiceSettings = { ...base, hallucinations: [...base.hallucinations] };
  for (const k of VOICE_KEYS) if (typeof overrides[k] === "number") (merged[k] as number) = overrides[k]!;
  return merged;
}

export async function updateVoiceSettings(deps: Deps, bankId: string, base: VoiceSettings, patch: Partial<VoiceSettingsDto>): Promise<VoiceSettingsDto> {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const row = await uow.tx.bankSettings.findUniqueOrThrow({ where: { bankId } });
    const before = (row.voiceOverrides ?? {}) as Record<string, number>;
    const after = { ...before, ...patch };
    await uow.tx.bankSettings.update({ where: { bankId }, data: { voiceOverrides: after } });
    await uow.audit("VOICE_SETTINGS_UPDATED", "BankSettings", row.id, before, after);
    const merged = { ...base };
    for (const k of VOICE_KEYS) if (typeof after[k] === "number") (merged[k] as number) = after[k]!;
    return voiceDto(merged);
  });
}

// ------------------------------------------------------------------ customers

export async function listCustomers(deps: Deps, bankId: string) {
  const now = deps.clock.now();
  const rows = await deps.prisma.customer.findMany({
    where: { bankId },
    orderBy: { externalRef: "asc" },
    include: {
      contacts: { orderBy: { createdAt: "asc" } },
      trustedPersons: { where: { status: { not: "REVOKED" } }, orderBy: { createdAt: "asc" } },
      tpChanges: { where: { status: "PENDING" }, take: 1 },
    },
  });
  return {
    customers: rows.map((c) => {
      const active = c.trustedPersons.find((t) => t.status === "ACTIVE") ?? null;
      const change = c.tpChanges[0];
      const newTp = change ? c.trustedPersons.find((t) => t.id === change.newTpId) : undefined;
      return {
        id: c.id,
        externalRef: c.externalRef,
        name: c.name,
        ageYears: ageInYears(c.dateOfBirth, now),
        preferredLanguage: c.preferredLanguage,
        enrolmentStatus: c.enrolmentStatus,
        stopSwitchOn: c.stopSwitchOn,
        trustedPerson: active ? trustedPersonDto(active) : null,
        trustedPersons: c.trustedPersons.map(trustedPersonDto),
        pendingChange: change
          ? { changeId: change.id, effectiveAt: change.effectiveAt.toISOString(), newTrustedPersonName: newTp?.name ?? null }
          : null,
        contacts: c.contacts.map((k) => ({ id: k.id, name: k.name, relation: k.relation })),
      };
    }),
  };
}

export async function listPayees(deps: Deps, bankId: string, customerId: string) {
  await getCustomer(deps.prisma, bankId, customerId);
  const payees = await deps.prisma.payee.findMany({ where: { customerId }, orderBy: { createdAt: "asc" } });
  return {
    payees: payees.map((p) => ({ id: p.id, name: p.name, accountRef: p.accountRef, firstPaidAt: p.firstPaidAt?.toISOString() ?? null })),
  };
}

export async function setCustomerLanguage(deps: Deps, bankId: string, customerId: string, lang: Language) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const c = await getCustomer(uow.tx, bankId, customerId);
    await uow.tx.customer.update({ where: { id: c.id }, data: { preferredLanguage: lang } });
    await uow.audit("LANGUAGE_CHANGED", "Customer", c.id, { preferredLanguage: c.preferredLanguage }, { preferredLanguage: lang });
    return { id: c.id, preferredLanguage: lang };
  });
}

export async function setTrustedPersonLanguage(deps: Deps, bankId: string, tpId: string, lang: Language) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const tp = await uow.tx.trustedPerson.findFirst({ where: { id: tpId, customer: { bankId } } });
    if (!tp) throw notFound("Trusted person");
    const settings = await loadSettings(uow.tx, bankId);
    if (!settings.enabledLanguages.includes(lang)) throw unprocessable("LANGUAGE_NOT_ENABLED", "Language is not enabled for this bank");
    await uow.tx.trustedPerson.update({ where: { id: tp.id }, data: { preferredLanguage: lang } });
    await uow.audit("LANGUAGE_CHANGED", "TrustedPerson", tp.id, { preferredLanguage: tp.preferredLanguage }, { preferredLanguage: lang });
    return { id: tp.id, preferredLanguage: lang };
  });
}

export async function listAlerts(deps: Deps, bankId: string, tpId: string, limit: number) {
  const tp = await deps.prisma.trustedPerson.findFirst({ where: { id: tpId, customer: { bankId } } });
  if (!tp) throw notFound("Trusted person");
  const alerts = await deps.prisma.alert.findMany({
    where: { trustedPersonId: tpId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  return {
    alerts: alerts.map((a) => ({ id: a.id, type: a.type, payload: a.payload, createdAt: a.createdAt.toISOString(), readAt: a.readAt?.toISOString() ?? null })),
  };
}

// ------------------------------------------------------------------ payments & calls

export async function listPayments(deps: Deps, bankId: string, customerId: string | undefined, limit: number) {
  const rows = await deps.prisma.transaction.findMany({
    where: { bankId, ...(customerId ? { customerId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    include: { customer: true, payee: true, riskEvaluation: true },
  });
  return {
    payments: rows.map((t) => {
      const reasons = (t.riskEvaluation?.reasons ?? []) as unknown as RiskReason[];
      return {
        transactionId: t.id,
        createdAt: t.createdAt.toISOString(),
        customerId: t.customerId,
        customerName: t.customer.name,
        customerRef: t.customer.externalRef,
        payeeName: t.payee.name,
        accountRef: t.payee.accountRef,
        amountPaise: Number(t.amountPaise),
        riskLevel: t.riskLevel,
        status: t.status,
        decidedBy: t.decidedBy,
        decidedAt: t.decidedAt?.toISOString() ?? null,
        holdExpiresAt: t.holdExpiresAt?.toISOString() ?? null,
        holdPaused: t.holdPausedAt !== null,
        holdRemainingSeconds: t.holdRemainingMs === null ? null : Math.ceil(t.holdRemainingMs / 1000),
        reasons,
        reasonTexts: reasons.map((r) => describeReason(r as unknown as { code: string })),
      };
    }),
  };
}

export async function listCalls(deps: Deps, bankId: string, customerId: string | undefined, limit: number) {
  const rows = await deps.prisma.call.findMany({
    where: { customer: { bankId }, ...(customerId ? { customerId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    include: { customer: true },
  });
  const tpIds = [...new Set(rows.map((r) => r.trustedPersonId).filter((x): x is string => !!x))];
  const tps = new Map((await deps.prisma.trustedPerson.findMany({ where: { id: { in: tpIds } } })).map((t) => [t.id, t.name]));
  return {
    calls: rows.map((c) => ({
      id: c.id,
      flow: c.flow,
      personType: c.personType,
      personName: c.personType === "SENIOR" ? c.customer.name : (tps.get(c.trustedPersonId ?? "") ?? "Trusted person"),
      customerName: c.customer.name,
      language: c.language,
      status: c.status,
      outcome: c.outcome,
      transactionId: c.transactionId,
      createdAt: c.createdAt.toISOString(),
      startedAt: c.startedAt?.toISOString() ?? null,
      endedAt: c.endedAt?.toISOString() ?? null,
      durationSec: c.startedAt && c.endedAt ? Math.round((c.endedAt.getTime() - c.startedAt.getTime()) / 1000) : null,
    })),
  };
}

// ------------------------------------------------------------------ dashboard

export async function dashboardMetrics(deps: Deps, bankId: string) {
  const { prisma } = deps;
  const settings = await loadSettings(prisma, bankId);
  const now = deps.clock.now();
  const customers = await prisma.customer.findMany({ where: { bankId }, select: { enrolmentStatus: true, dateOfBirth: true } });
  const enrolledSeniors = customers.filter((c) => c.enrolmentStatus === "ENROLLED" && ageInYears(c.dateOfBirth, now) >= settings.eligibleMinAge).length;
  const offered = customers.filter((c) => c.enrolmentStatus !== "NOT_ENROLLED").length;
  const enrolled = customers.filter((c) => c.enrolmentStatus === "ENROLLED").length;
  const warningsSent = await prisma.call.count({ where: { customer: { bankId }, flow: "WARNING" } });
  const trustedPersonCalls = await prisma.call.count({ where: { customer: { bankId }, personType: "TRUSTED_PERSON" } });
  const stopped = await prisma.transaction.findMany({ where: { bankId, status: { in: ["DECLINED", "EXPIRED", "BLOCKED"] } }, select: { amountPaise: true } });
  const tpDecided = await prisma.transaction.findMany({
    where: { bankId, decidedBy: "TRUSTED_PERSON", decidedAt: { not: null } },
    select: { createdAt: true, decidedAt: true },
  });
  const avg = tpDecided.length
    ? Math.round(tpDecided.reduce((s, t) => s + (t.decidedAt!.getTime() - t.createdAt.getTime()), 0) / tpDecided.length / 1000)
    : null;
  const heldApproved = await prisma.transaction.count({ where: { bankId, status: "APPROVED" } });
  const expiredHolds = await prisma.transaction.count({ where: { bankId, status: "EXPIRED" } });
  const moved = await prisma.transaction.count({ where: { bankId, status: { in: [...MONEY_MOVED_STATUSES] } } });
  return {
    enrolledSeniors,
    enrolmentConversionPct: offered ? Math.round((enrolled / offered) * 100) : null,
    warningsSent,
    trustedPersonCalls,
    paymentsStoppedCount: stopped.length,
    paymentsStoppedPaise: stopped.reduce((s, t) => s + Number(t.amountPaise), 0),
    avgTrustedPersonResponseSec: avg,
    heldApproved,
    expiredHolds,
    paymentsCompleted: moved,
  };
}

import { Prisma, type Customer, type Payee, type RiskEvaluation, type Transaction } from "@prisma/client";
import {
  MONEY_MOVED_STATUSES,
  MS_PER_DAY,
  ageInYears,
  engineVersion,
  evaluatePayment,
  initialOutcome,
  isNewPayee,
  transition,
  type PaymentAction,
  type RiskReason,
} from "@saavdhan/core";
import type { DecisionRequest, EvaluatePaymentRequest, WebhookEvent } from "@saavdhan/shared";
import type { Deps } from "../deps.js";
import { conflict, notFound } from "../errors.js";
import { iso, toJson } from "../serialize.js";
import { runInTx, type UnitOfWork } from "../uow.js";
import { activeTrustedPerson, createAlert, lockCustomer, lockTransaction } from "./common.js";
import { loadSettings } from "./settings.js";

type TxWithRelations = Transaction & { customer: Customer; payee: Payee; riskEvaluation: RiskEvaluation | null };

const include = { customer: true, payee: true, riskEvaluation: true } as const;

export function paymentDto(t: TxWithRelations) {
  return {
    transactionId: t.id,
    customerId: t.customerId,
    customerRef: t.customer.externalRef,
    payee: { id: t.payee.id, name: t.payee.name, accountRef: t.payee.accountRef },
    amountPaise: Number(t.amountPaise),
    riskLevel: t.riskLevel,
    status: t.status,
    reasons: (t.riskEvaluation?.reasons ?? []) as unknown as RiskReason[],
    holdExpiresAt: iso(t.holdExpiresAt),
    holdPaused: t.holdPausedAt !== null,
    holdRemainingSeconds: t.holdRemainingMs === null ? null : Math.ceil(t.holdRemainingMs / 1000),
    decidedBy: t.decidedBy,
    decidedAt: iso(t.decidedAt),
    createdAt: t.createdAt.toISOString(),
  };
}
export type PaymentDto = ReturnType<typeof paymentDto>;

function webhookData(t: TxWithRelations) {
  return {
    transactionId: t.id,
    customerRef: t.customer.externalRef,
    amountPaise: Number(t.amountPaise),
    riskLevel: t.riskLevel,
    status: t.status,
    decidedBy: t.decidedBy,
    holdExpiresAt: iso(t.holdExpiresAt),
  };
}

async function loadPayment(deps: Deps, bankId: string, id: string): Promise<TxWithRelations> {
  const t = await deps.prisma.transaction.findFirst({ where: { id, bankId }, include });
  if (!t) throw notFound("Payment");
  return t;
}

export async function getPayment(deps: Deps, bankId: string, id: string): Promise<PaymentDto> {
  return paymentDto(await loadPayment(deps, bankId, id));
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// ---------------------------------------------------------------- evaluate

export async function evaluate(
  deps: Deps,
  bankId: string,
  idempotencyKey: string,
  req: EvaluatePaymentRequest,
): Promise<PaymentDto> {
  const existing = await deps.prisma.transaction.findUnique({
    where: { bankId_idempotencyKey: { bankId, idempotencyKey } },
    include,
  });
  if (existing) return paymentDto(existing);

  try {
    return await runInTx(deps, { bankId, actor: `bank:${bankId}` }, (uow) => evaluateInTx(uow, req, idempotencyKey));
  } catch (err) {
    if (isUniqueViolation(err)) {
      const raced = await deps.prisma.transaction.findUnique({
        where: { bankId_idempotencyKey: { bankId, idempotencyKey } },
        include,
      });
      if (raced) return paymentDto(raced);
    }
    throw err;
  }
}

async function evaluateInTx(uow: UnitOfWork, req: EvaluatePaymentRequest, idempotencyKey: string): Promise<PaymentDto> {
  const { tx, now, bankId } = uow;
  const found = await tx.customer.findUnique({ where: { bankId_externalRef: { bankId, externalRef: req.customerRef } } });
  if (!found) throw notFound("Customer");
  await lockCustomer(tx, found.id);
  // Re-read after the lock so the stop switch / enrolment state is current.
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: found.id } });
  const settings = await loadSettings(tx, bankId);

  const payee = await tx.payee.upsert({
    where: { customerId_accountRef: { customerId: customer.id, accountRef: req.payee.accountRef } },
    create: { customerId: customer.id, name: req.payee.name, accountRef: req.payee.accountRef, createdAt: now },
    update: {},
  });

  const historyDays = Math.max(settings.cumulativeWindowDays, settings.newPayeeWindowDays);
  const historyRows = await tx.transaction.findMany({
    where: {
      customerId: customer.id,
      createdAt: { gte: new Date(now.getTime() - historyDays * MS_PER_DAY) },
      status: { in: [...MONEY_MOVED_STATUSES] },
    },
    include: { payee: { select: { firstPaidAt: true } } },
  });
  const history = historyRows.map((h) => ({
    payeeId: h.payeeId,
    amountPaise: Number(h.amountPaise),
    createdAt: h.createdAt,
    status: h.status,
    payeeFirstPaidAt: h.payee.firstPaidAt,
  }));

  const result = evaluatePayment({ customer, settings, payee, amountPaise: req.amountPaise, now, history });
  const outcome = initialOutcome(result.level, now, settings);
  const tp = outcome.status === "HELD" ? await activeTrustedPerson(tx, customer.id) : null;

  const created = await tx.transaction.create({
    data: {
      bankId,
      customerId: customer.id,
      payeeId: payee.id,
      amountPaise: BigInt(req.amountPaise),
      idempotencyKey,
      createdAt: now,
      riskLevel: result.level,
      status: outcome.status,
      decidedBy: outcome.status === "HELD" ? null : outcome.decidedBy,
      decidedAt: outcome.status === "HELD" ? null : now,
      holdExpiresAt: outcome.holdExpiresAt,
      trustedPersonId: tp?.id ?? null,
    },
  });
  await tx.riskEvaluation.create({
    data: {
      transactionId: created.id,
      level: result.level,
      reasons: toJson(result.reasons),
      engineVersion,
      inputsSnapshot: toJson({
        now,
        amountPaise: req.amountPaise,
        customer: {
          enrolmentStatus: customer.enrolmentStatus,
          stopSwitchOn: customer.stopSwitchOn,
          ageYears: ageInYears(customer.dateOfBirth, now),
        },
        payee: { id: payee.id, firstPaidAt: payee.firstPaidAt, isNew: isNewPayee(payee.firstPaidAt, now, settings.newPayeeDefinitionDays) },
        settings,
        history,
      }),
    },
  });

  if (outcome.setPayeeFirstPaid) await markFirstPaid(uow, payee);

  const t = await tx.transaction.findUniqueOrThrow({ where: { id: created.id }, include });
  await uow.audit("PAYMENT_EVALUATED", "Transaction", t.id, null, { ...paymentDto(t), engineVersion });

  const base = { bankId, customerId: customer.id, transactionId: t.id };
  if (outcome.status === "HELD" && outcome.holdExpiresAt) {
    await uow.webhook("payment.held", webhookData(t));
    uow.schedule("hold-expiry", { transactionId: t.id }, outcome.holdExpiresAt.getTime() - now.getTime());
  }
  for (const event of outcome.events) {
    if (event === "WARNING_REQUIRED") {
      const warnTp = await activeTrustedPerson(tx, customer.id);
      if (warnTp) {
        await createAlert(uow, customer.id, warnTp.id, "WARNING_NOTE", toJson({ transactionId: t.id, reasons: result.reasons }));
      }
      uow.emit("WARNING_REQUIRED", { ...base, amountPaise: req.amountPaise, reasons: result.reasons });
    } else if (event === "DECISION_REQUIRED" && outcome.holdExpiresAt) {
      uow.emit("DECISION_REQUIRED", {
        ...base,
        trustedPersonId: tp?.id ?? null,
        amountPaise: req.amountPaise,
        holdExpiresAt: outcome.holdExpiresAt,
        reasons: result.reasons,
      });
    } else if (event === "BLOCKED_BY_STOP_SWITCH") {
      uow.emit("BLOCKED_BY_STOP_SWITCH", { ...base, amountPaise: req.amountPaise });
    }
  }
  return paymentDto(t);
}

async function markFirstPaid(uow: UnitOfWork, payee: Payee): Promise<void> {
  if (payee.firstPaidAt !== null) return;
  // Conditional update: only the first money-moving payment sets it.
  const res = await uow.tx.payee.updateMany({ where: { id: payee.id, firstPaidAt: null }, data: { firstPaidAt: uow.now } });
  if (res.count > 0) await uow.audit("PAYEE_FIRST_PAID", "Payee", payee.id, { firstPaidAt: null }, { firstPaidAt: uow.now });
}

// ---------------------------------------------------------------- held → final

const WEBHOOK_FOR: Record<string, WebhookEvent> = {
  APPROVED: "payment.approved",
  DECLINED: "payment.declined",
  EXPIRED: "payment.expired",
};

/** Move a locked HELD payment to its final state, with audit, webhook, alert and events. */
export async function finalizeHeld(
  uow: UnitOfWork,
  t: TxWithRelations,
  action: PaymentAction,
  extra: { method?: DecisionRequest["method"]; actorRef?: string; trustedPersonId?: string | null } = {},
): Promise<TxWithRelations> {
  const outcome = transition(t.status, action);
  const decidedBy = outcome.decidedBy ?? "SYSTEM";
  await uow.tx.transaction.update({
    where: { id: t.id },
    data: {
      status: outcome.status,
      decidedBy,
      decidedAt: uow.now,
      decisionMethod: extra.method ?? null,
      decidedByRef: extra.actorRef ?? null,
      trustedPersonId: extra.trustedPersonId ?? t.trustedPersonId,
      holdPausedAt: null,
      holdRemainingMs: null,
    },
  });
  if (outcome.setPayeeFirstPaid) await markFirstPaid(uow, t.payee);
  const after = await uow.tx.transaction.findUniqueOrThrow({ where: { id: t.id }, include });
  await uow.audit(`PAYMENT_${outcome.status}`, "Transaction", t.id, paymentDto(t), {
    ...paymentDto(after),
    action,
    method: extra.method ?? null,
    actorRef: extra.actorRef ?? null,
  });

  const event = WEBHOOK_FOR[outcome.status];
  if (event) await uow.webhook(event, webhookData(after));

  const tpId = extra.trustedPersonId ?? t.trustedPersonId;
  const notifyTp = tpId ? await uow.tx.trustedPerson.findUnique({ where: { id: tpId } }) : null;
  if (notifyTp && notifyTp.status === "ACTIVE") {
    await createAlert(uow, t.customerId, notifyTp.id, "DECISION_RESULT", toJson({ transactionId: t.id, status: outcome.status, decidedBy }));
  }

  const base = { bankId: t.bankId, customerId: t.customerId, transactionId: t.id };
  for (const e of outcome.events) {
    if (e === "PAYMENT_DECIDED") uow.emit("PAYMENT_DECIDED", { ...base, status: outcome.status, decidedBy });
    if (e === "STOP_RECOVER_REQUIRED" && (outcome.status === "DECLINED" || outcome.status === "EXPIRED")) {
      uow.emit("STOP_RECOVER_REQUIRED", { ...base, outcome: outcome.status });
    }
  }
  return after;
}

function holdIsDue(t: Transaction, now: Date): boolean {
  return t.status === "HELD" && t.holdPausedAt === null && t.holdExpiresAt !== null && t.holdExpiresAt.getTime() <= now.getTime();
}

async function lockAndLoad(uow: UnitOfWork, id: string): Promise<TxWithRelations> {
  await lockTransaction(uow.tx, id);
  const t = await uow.tx.transaction.findFirst({ where: { id, bankId: uow.bankId }, include });
  if (!t) throw notFound("Payment");
  return t;
}

// ---------------------------------------------------------------- decision

export async function decide(deps: Deps, bankId: string, id: string, req: DecisionRequest): Promise<PaymentDto> {
  const result = await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const t = await lockAndLoad(uow, id);
    if (t.status !== "HELD") {
      throw conflict("INVALID_TRANSITION", `Payment is ${t.status}; only HELD payments can be decided`);
    }
    if (holdIsDue(t, uow.now)) {
      await finalizeHeld(uow, t, "EXPIRE");
      return { expired: true as const };
    }
    const tp = await activeTrustedPerson(uow.tx, t.customerId);
    if (!tp) throw conflict("NO_ACTIVE_TRUSTED_PERSON", "Customer has no active trusted person to decide");
    const after = await finalizeHeld(uow, t, req.decision === "APPROVE" ? "APPROVE" : "REJECT", {
      method: req.method,
      actorRef: req.actorRef,
      trustedPersonId: tp.id,
    });
    return { expired: false as const, dto: paymentDto(after) };
  });
  if (result.expired) throw conflict("HOLD_EXPIRED", "The hold expired before the decision arrived; payment was declined");
  return result.dto;
}

// ---------------------------------------------------------------- hold timer

/** Job handler: expire a hold if (and only if) it is still due. Safe to run any number of times. */
export async function expireHold(deps: Deps, transactionId: string): Promise<void> {
  const row = await deps.prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!row || !holdIsDue(row, deps.clock.now())) return;
  await runInTx(deps, { bankId: row.bankId, actor: "system:hold-timer" }, async (uow) => {
    const t = await lockAndLoad(uow, transactionId);
    if (holdIsDue(t, uow.now)) await finalizeHeld(uow, t, "EXPIRE");
  });
}

/** Safety net used by the sweep job and dev clock: expire every due hold. */
export async function expireDueHolds(deps: Deps): Promise<number> {
  const due = await deps.prisma.transaction.findMany({
    where: { status: "HELD", holdPausedAt: null, holdExpiresAt: { lte: deps.clock.now() } },
    select: { id: true },
  });
  for (const { id } of due) await expireHold(deps, id);
  return due.length;
}

export async function pauseHold(deps: Deps, bankId: string, id: string): Promise<PaymentDto> {
  const result = await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const t = await lockAndLoad(uow, id);
    if (t.status !== "HELD") throw conflict("INVALID_TRANSITION", `Payment is ${t.status}; only HELD payments can be paused`);
    if (t.holdPausedAt !== null) throw conflict("HOLD_ALREADY_PAUSED", "Hold is already paused");
    if (holdIsDue(t, uow.now) || !t.holdExpiresAt) {
      await finalizeHeld(uow, t, "EXPIRE");
      return { expired: true as const };
    }
    const remaining = t.holdExpiresAt.getTime() - uow.now.getTime();
    await uow.tx.transaction.update({
      where: { id },
      data: { holdPausedAt: uow.now, holdRemainingMs: remaining, holdExpiresAt: null },
    });
    const after = await uow.tx.transaction.findUniqueOrThrow({ where: { id }, include });
    await uow.audit("HOLD_PAUSED", "Transaction", id, paymentDto(t), paymentDto(after));
    return { expired: false as const, dto: paymentDto(after) };
  });
  if (result.expired) throw conflict("HOLD_EXPIRED", "The hold had already expired; payment was declined");
  return result.dto;
}

export async function resumeHold(deps: Deps, bankId: string, id: string): Promise<PaymentDto> {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const t = await lockAndLoad(uow, id);
    if (t.status !== "HELD") throw conflict("INVALID_TRANSITION", `Payment is ${t.status}; only HELD payments can be resumed`);
    if (t.holdPausedAt === null || t.holdRemainingMs === null) throw conflict("HOLD_NOT_PAUSED", "Hold is not paused");
    const holdExpiresAt = new Date(uow.now.getTime() + t.holdRemainingMs);
    await uow.tx.transaction.update({
      where: { id },
      data: { holdPausedAt: null, holdRemainingMs: null, holdExpiresAt },
    });
    const after = await uow.tx.transaction.findUniqueOrThrow({ where: { id }, include });
    await uow.audit("HOLD_RESUMED", "Transaction", id, paymentDto(t), paymentDto(after));
    uow.schedule("hold-expiry", { transactionId: id }, t.holdRemainingMs);
    return paymentDto(after);
  });
}

/** Decline every HELD payment of a customer (used when the stop switch is turned on). */
export async function declineHeldForCustomer(uow: UnitOfWork, customerId: string): Promise<number> {
  const held = await uow.tx.transaction.findMany({ where: { customerId, status: "HELD" }, select: { id: true } });
  for (const { id } of held) {
    const t = await lockAndLoad(uow, id);
    if (t.status === "HELD") await finalizeHeld(uow, t, "SYSTEM_DECLINE", { actorRef: "stop-switch" });
  }
  return held.length;
}

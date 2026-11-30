import type { TrustedPerson } from "@prisma/client";
import { MS_PER_HOUR } from "@saavdhan/core";
import type { ConsentRequest } from "@saavdhan/shared";
import type { z } from "zod";
import type { assignTrustedPersonRequest, trustedPersonApprovalRequest } from "@saavdhan/shared";
import type { Deps } from "../deps.js";
import { conflict, notFound } from "../errors.js";
import { toJson } from "../serialize.js";
import { runInTx, type Tx, type UnitOfWork } from "../uow.js";
import { activeTrustedPerson, createAlert, getCustomer, lockCustomer, trustedPersonDto } from "./common.js";
import { loadSettings } from "./settings.js";

type AssignRequest = z.infer<typeof assignTrustedPersonRequest>;
type ApprovalRequest = z.infer<typeof trustedPersonApprovalRequest>;

async function loadTrustedPerson(tx: Tx, bankId: string, id: string) {
  const tp = await tx.trustedPerson.findFirst({ where: { id, customer: { bankId } } });
  if (!tp) throw notFound("Trusted person");
  return tp;
}

async function createFromContact(uow: UnitOfWork, customerId: string, req: AssignRequest, fallbackLanguage: TrustedPerson["preferredLanguage"]) {
  const contact = await uow.tx.contact.findFirst({ where: { id: req.contactId, customerId } });
  if (!contact) throw notFound("Contact");
  const tp = await uow.tx.trustedPerson.create({
    data: {
      customerId,
      contactId: contact.id,
      name: contact.name,
      relation: contact.relation,
      phoneEncrypted: contact.phoneEncrypted,
      preferredLanguage: req.preferredLanguage ?? fallbackLanguage,
      status: "PENDING_CONSENT",
      createdAt: uow.now,
    },
  });
  await uow.audit("TRUSTED_PERSON_NOMINATED", "TrustedPerson", tp.id, null, trustedPersonDto(tp));
  return tp;
}

async function hasAcceptedConsent(tx: Tx, tpId: string): Promise<boolean> {
  const c = await tx.consentRecord.findFirst({ where: { subjectType: "TRUSTED_PERSON", subjectId: tpId, accepted: true } });
  return c !== null;
}

/** Nominate the first trusted person. Changing an ACTIVE one must go through `requestChange`. */
export async function assignTrustedPerson(deps: Deps, bankId: string, customerId: string, req: AssignRequest) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await lockCustomer(uow.tx, customerId);
    const c = await getCustomer(uow.tx, bankId, customerId);
    if (await activeTrustedPerson(uow.tx, c.id)) {
      throw conflict("TRUSTED_PERSON_EXISTS", "Customer already has an active trusted person; use /trusted-person/change");
    }
    if (await uow.tx.trustedPersonChange.findFirst({ where: { customerId: c.id, status: "PENDING" } })) {
      throw conflict("CHANGE_PENDING", "A trusted-person change is pending");
    }
    // Replace any earlier nominee who never consented.
    const stale = await uow.tx.trustedPerson.findMany({ where: { customerId: c.id, status: "PENDING_CONSENT" } });
    for (const s of stale) {
      await uow.tx.trustedPerson.update({ where: { id: s.id }, data: { status: "REVOKED" } });
      await uow.audit("TRUSTED_PERSON_REVOKED", "TrustedPerson", s.id, { status: s.status }, { status: "REVOKED", reason: "replaced" });
    }
    const tp = await createFromContact(uow, c.id, req, c.preferredLanguage);
    uow.emit("TRUSTED_PERSON_CONSENT_REQUIRED", { bankId, customerId: c.id, trustedPersonId: tp.id });
    return trustedPersonDto(tp);
  });
}

export async function recordConsent(deps: Deps, bankId: string, tpId: string, req: ConsentRequest) {
  const result = await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const found = await loadTrustedPerson(uow.tx, bankId, tpId);
    await lockCustomer(uow.tx, found.customerId);
    const tp = await uow.tx.trustedPerson.findUniqueOrThrow({ where: { id: tpId } });
    if (tp.status !== "PENDING_CONSENT") throw conflict("CONSENT_NOT_PENDING", `Trusted person is ${tp.status}`);
    if (await hasAcceptedConsent(uow.tx, tp.id)) throw conflict("ALREADY_CONSENTED", "Consent was already given");

    const consent = await uow.tx.consentRecord.create({
      data: {
        subjectType: "TRUSTED_PERSON",
        subjectId: tp.id,
        purpose: "TRUSTED_PERSON",
        accepted: req.accepted,
        method: req.method,
        evidenceRef: req.evidenceRef ?? null,
        createdAt: uow.now,
      },
    });
    await uow.audit("CONSENT_RECORDED", "ConsentRecord", consent.id, null, consent);

    const change = await uow.tx.trustedPersonChange.findFirst({ where: { newTpId: tp.id, status: "PENDING" } });
    if (!req.accepted) {
      await uow.tx.trustedPerson.update({ where: { id: tp.id }, data: { status: "REVOKED" } });
      await uow.audit("TRUSTED_PERSON_REVOKED", "TrustedPerson", tp.id, { status: tp.status }, { status: "REVOKED", reason: "consent refused" });
      if (change) {
        await uow.tx.trustedPersonChange.update({ where: { id: change.id }, data: { status: "CANCELLED" } });
        await uow.audit("TRUSTED_PERSON_CHANGE_CANCELLED", "TrustedPersonChange", change.id, { status: "PENDING" }, { status: "CANCELLED" });
      }
    } else if (change) {
      // Becomes ACTIVE only once the cooling period is over.
      if (uow.now.getTime() >= change.effectiveAt.getTime()) await applyChangeInTx(uow, change.id);
    } else {
      await uow.tx.trustedPerson.update({ where: { id: tp.id }, data: { status: "ACTIVE", activeFrom: uow.now } });
      await uow.audit("TRUSTED_PERSON_ACTIVATED", "TrustedPerson", tp.id, { status: tp.status }, { status: "ACTIVE", activeFrom: uow.now });
    }
    return tp.id;
  });
  return trustedPersonDto(await deps.prisma.trustedPerson.findUniqueOrThrow({ where: { id: result } }));
}

/** Request a change of trusted person. Effective only after `tpChangeCoolingHours`; the old one is alerted. */
export async function requestChange(deps: Deps, bankId: string, customerId: string, req: AssignRequest) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await lockCustomer(uow.tx, customerId);
    const c = await getCustomer(uow.tx, bankId, customerId);
    const settings = await loadSettings(uow.tx, bankId);
    const oldTp = await activeTrustedPerson(uow.tx, c.id);
    if (!oldTp) throw conflict("NO_ACTIVE_TRUSTED_PERSON", "No active trusted person; use /trusted-person to nominate one");
    if (await uow.tx.trustedPersonChange.findFirst({ where: { customerId: c.id, status: "PENDING" } })) {
      throw conflict("CHANGE_PENDING", "A trusted-person change is already pending");
    }
    const newTp = await createFromContact(uow, c.id, req, c.preferredLanguage);
    const coolingMs = settings.tpChangeCoolingHours * MS_PER_HOUR;
    const change = await uow.tx.trustedPersonChange.create({
      data: {
        customerId: c.id,
        oldTpId: oldTp.id,
        newTpId: newTp.id,
        requestedAt: uow.now,
        effectiveAt: new Date(uow.now.getTime() + coolingMs),
        status: "PENDING",
      },
    });
    await uow.audit("TRUSTED_PERSON_CHANGE_REQUESTED", "TrustedPersonChange", change.id, null, change);
    await createAlert(
      uow,
      c.id,
      oldTp.id,
      "TRUSTED_PERSON_CHANGE",
      toJson({ changeId: change.id, newTrustedPersonName: newTp.name, effectiveAt: change.effectiveAt }),
    );
    uow.schedule("tp-change-apply", { changeId: change.id }, coolingMs);
    uow.emit("TRUSTED_PERSON_CHANGE_REQUESTED", {
      bankId,
      customerId: c.id,
      changeId: change.id,
      oldTrustedPersonId: oldTp.id,
      newTrustedPersonId: newTp.id,
      effectiveAt: change.effectiveAt,
    });
    uow.emit("TRUSTED_PERSON_CONSENT_REQUIRED", { bankId, customerId: c.id, trustedPersonId: newTp.id });
    return {
      changeId: change.id,
      status: change.status,
      requestedAt: change.requestedAt.toISOString(),
      effectiveAt: change.effectiveAt.toISOString(),
      oldTrustedPerson: trustedPersonDto(oldTp),
      newTrustedPerson: trustedPersonDto(newTp),
    };
  });
}

/** Apply a PENDING change if cooling is over and the new trusted person consented. Returns true if applied. */
async function applyChangeInTx(uow: UnitOfWork, changeId: string): Promise<boolean> {
  const change = await uow.tx.trustedPersonChange.findUnique({ where: { id: changeId } });
  if (!change || change.status !== "PENDING") return false;
  if (uow.now.getTime() < change.effectiveAt.getTime()) return false;
  const newTp = await uow.tx.trustedPerson.findUniqueOrThrow({ where: { id: change.newTpId } });
  if (newTp.status !== "PENDING_CONSENT" || !(await hasAcceptedConsent(uow.tx, newTp.id))) return false;

  const oldTp = await uow.tx.trustedPerson.findUniqueOrThrow({ where: { id: change.oldTpId } });
  if (oldTp.status === "ACTIVE") {
    await uow.tx.trustedPerson.update({ where: { id: oldTp.id }, data: { status: "REVOKED" } });
    await uow.audit("TRUSTED_PERSON_REVOKED", "TrustedPerson", oldTp.id, { status: "ACTIVE" }, { status: "REVOKED", reason: "changed" });
  }
  await uow.tx.trustedPerson.update({ where: { id: newTp.id }, data: { status: "ACTIVE", activeFrom: uow.now } });
  await uow.audit("TRUSTED_PERSON_ACTIVATED", "TrustedPerson", newTp.id, { status: newTp.status }, { status: "ACTIVE", activeFrom: uow.now });
  await uow.tx.trustedPersonChange.update({ where: { id: change.id }, data: { status: "APPLIED", appliedAt: uow.now } });
  await uow.audit("TRUSTED_PERSON_CHANGE_APPLIED", "TrustedPersonChange", change.id, { status: "PENDING" }, { status: "APPLIED", appliedAt: uow.now });
  const customer = await uow.tx.customer.findUniqueOrThrow({ where: { id: change.customerId } });
  uow.emit("TRUSTED_PERSON_CHANGED", {
    bankId: customer.bankId,
    customerId: change.customerId,
    changeId: change.id,
    oldTrustedPersonId: oldTp.id,
    newTrustedPersonId: newTp.id,
  });
  return true;
}

/** Job handler (idempotent). */
export async function applyChange(deps: Deps, changeId: string): Promise<boolean> {
  const change = await deps.prisma.trustedPersonChange.findUnique({ where: { id: changeId }, include: { customer: true } });
  if (!change || change.status !== "PENDING" || deps.clock.now() < change.effectiveAt) return false;
  return runInTx(deps, { bankId: change.customer.bankId, actor: "system:tp-change" }, async (uow) => {
    await lockCustomer(uow.tx, change.customerId);
    return applyChangeInTx(uow, changeId);
  });
}

export async function applyDueChanges(deps: Deps): Promise<number> {
  const due = await deps.prisma.trustedPersonChange.findMany({
    where: { status: "PENDING", effectiveAt: { lte: deps.clock.now() } },
    select: { id: true },
  });
  let applied = 0;
  for (const { id } of due) if (await applyChange(deps, id)) applied++;
  return applied;
}

/** A trusted person's APPROVE/REJECT for a non-payment purpose (e.g. turning the stop switch off). */
export async function createApproval(deps: Deps, bankId: string, tpId: string, req: ApprovalRequest) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const tp = await loadTrustedPerson(uow.tx, bankId, tpId);
    if (tp.status !== "ACTIVE") throw conflict("TRUSTED_PERSON_NOT_ACTIVE", "Only the active trusted person can give approvals");
    const approval = await uow.tx.trustedPersonApproval.create({
      data: {
        customerId: tp.customerId,
        trustedPersonId: tp.id,
        purpose: req.purpose,
        decision: req.decision,
        method: req.method,
        actorRef: req.actorRef,
        createdAt: uow.now,
      },
    });
    await uow.audit("TRUSTED_PERSON_APPROVAL_RECORDED", "TrustedPersonApproval", approval.id, null, approval);
    return {
      approvalId: approval.id,
      trustedPersonId: tp.id,
      customerId: tp.customerId,
      purpose: approval.purpose,
      decision: approval.decision,
      createdAt: approval.createdAt.toISOString(),
    };
  });
}

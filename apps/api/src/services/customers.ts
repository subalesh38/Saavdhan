import { Prisma, type Contact, type Customer } from "@prisma/client";
import { MS_PER_DAY, formatIst, isNewPayee, MONEY_MOVED_STATUSES } from "@saavdhan/core";
import { RECOVERY_GUIDANCE, type ConsentRequest, type CreateCustomerRequest } from "@saavdhan/shared";
import { maskPhone } from "../crypto.js";
import type { Deps } from "../deps.js";
import { conflict, unprocessable } from "../errors.js";
import { maskAccountRef } from "../serialize.js";
import { runInTx } from "../uow.js";
import { activeTrustedPerson, getCustomer, lockCustomer, trustedPersonDto } from "./common.js";
import { loadSettings } from "./settings.js";

export function customerDto(deps: Deps, c: Customer, contacts: Contact[] = []) {
  return {
    id: c.id,
    externalRef: c.externalRef,
    name: c.name,
    dateOfBirth: c.dateOfBirth.toISOString().slice(0, 10),
    phoneMasked: maskPhone(deps.cipher.decrypt(c.phoneEncrypted)),
    preferredLanguage: c.preferredLanguage,
    enrolmentStatus: c.enrolmentStatus,
    stopSwitchOn: c.stopSwitchOn,
    createdAt: c.createdAt.toISOString(),
    contacts: contacts.map((k) => ({
      id: k.id,
      name: k.name,
      relation: k.relation,
      phoneMasked: maskPhone(deps.cipher.decrypt(k.phoneEncrypted)),
    })),
  };
}

export async function createCustomer(deps: Deps, bankId: string, req: CreateCustomerRequest) {
  try {
    return await runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
      const settings = await loadSettings(uow.tx, bankId);
      if (!settings.enabledLanguages.includes(req.preferredLanguage)) {
        throw unprocessable("LANGUAGE_NOT_ENABLED", "preferredLanguage is not enabled for this bank");
      }
      const customer = await uow.tx.customer.create({
        data: {
          bankId,
          externalRef: req.externalRef,
          name: req.name,
          dateOfBirth: new Date(`${req.dateOfBirth}T00:00:00Z`),
          phoneEncrypted: deps.cipher.encrypt(req.phone),
          preferredLanguage: req.preferredLanguage,
          createdAt: uow.now,
          contacts: {
            create: req.contacts.map((k) => ({
              name: k.name,
              relation: k.relation,
              phoneEncrypted: deps.cipher.encrypt(k.phone),
              createdAt: uow.now,
            })),
          },
        },
        include: { contacts: true },
      });
      const dto = customerDto(deps, customer, customer.contacts);
      await uow.audit("CUSTOMER_CREATED", "Customer", customer.id, null, dto);
      return dto;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw conflict("CUSTOMER_EXISTS", "A customer with this externalRef already exists");
    }
    throw err;
  }
}

export async function getCustomerView(deps: Deps, bankId: string, customerId: string) {
  const c = await getCustomer(deps.prisma, bankId, customerId);
  const contacts = await deps.prisma.contact.findMany({ where: { customerId }, orderBy: { createdAt: "asc" } });
  const tp = await activeTrustedPerson(deps.prisma, customerId);
  return { ...customerDto(deps, c, contacts), trustedPerson: tp ? trustedPersonDto(tp) : null };
}

export async function startEnrolment(deps: Deps, bankId: string, customerId: string) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await lockCustomer(uow.tx, customerId);
    const c = await getCustomer(uow.tx, bankId, customerId);
    if (c.enrolmentStatus === "ENROLLED") throw conflict("ALREADY_ENROLLED", "Customer is already enrolled");
    const updated = await uow.tx.customer.update({ where: { id: c.id }, data: { enrolmentStatus: "PENDING" } });
    await uow.audit("ENROLMENT_STARTED", "Customer", c.id, { enrolmentStatus: c.enrolmentStatus }, { enrolmentStatus: "PENDING" });
    uow.emit("ENROLMENT_REQUESTED", { bankId, customerId: c.id });
    return { customerId: c.id, enrolmentStatus: updated.enrolmentStatus };
  });
}

/** Records the senior's consent (from the ENROL call) and completes enrolment. */
export async function completeEnrolment(deps: Deps, bankId: string, customerId: string, req: ConsentRequest) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await lockCustomer(uow.tx, customerId);
    const c = await getCustomer(uow.tx, bankId, customerId);
    if (c.enrolmentStatus !== "PENDING") {
      throw conflict("ENROLMENT_NOT_PENDING", `Enrolment is ${c.enrolmentStatus}; start enrolment first`);
    }
    const consent = await uow.tx.consentRecord.create({
      data: {
        subjectType: "CUSTOMER",
        subjectId: c.id,
        purpose: "ENROLMENT",
        accepted: req.accepted,
        method: req.method,
        evidenceRef: req.evidenceRef ?? null,
        createdAt: uow.now,
      },
    });
    await uow.audit("CONSENT_RECORDED", "ConsentRecord", consent.id, null, consent);
    const status = req.accepted ? "ENROLLED" : "DECLINED";
    await uow.tx.customer.update({ where: { id: c.id }, data: { enrolmentStatus: status } });
    await uow.audit(`ENROLMENT_${status}`, "Customer", c.id, { enrolmentStatus: c.enrolmentStatus }, { enrolmentStatus: status });
    return { customerId: c.id, enrolmentStatus: status };
  });
}

/** COMPLETED/APPROVED payments to NEW payees in the last `cumulativeWindowDays`, plus fixed guidance. */
export async function recoverySummary(deps: Deps, bankId: string, customerId: string) {
  const c = await getCustomer(deps.prisma, bankId, customerId);
  const settings = await loadSettings(deps.prisma, bankId);
  const now = deps.clock.now();
  const rows = await deps.prisma.transaction.findMany({
    where: {
      customerId: c.id,
      status: { in: [...MONEY_MOVED_STATUSES] },
      createdAt: { gte: new Date(now.getTime() - settings.cumulativeWindowDays * MS_PER_DAY) },
    },
    include: { payee: true },
    orderBy: { createdAt: "asc" },
  });
  const payments = rows
    .filter((t) => isNewPayee(t.payee.firstPaidAt, now, settings.newPayeeDefinitionDays))
    .map((t) => ({
      transactionId: t.id,
      payeeName: t.payee.name,
      accountRefMasked: maskAccountRef(t.payee.accountRef),
      amountPaise: Number(t.amountPaise),
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      createdAtIst: formatIst(t.createdAt),
    }));
  return {
    customerId: c.id,
    windowDays: settings.cumulativeWindowDays,
    totalPaise: payments.reduce((s, p) => s + p.amountPaise, 0),
    payments,
    guidance: { ...RECOVERY_GUIDANCE },
  };
}

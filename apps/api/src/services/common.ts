import type { AlertType, Customer, Prisma, TrustedPerson } from "@prisma/client";
import { notFound } from "../errors.js";
import type { Tx, UnitOfWork } from "../uow.js";

export async function getCustomer(tx: Tx, bankId: string, customerId: string): Promise<Customer> {
  const c = await tx.customer.findFirst({ where: { id: customerId, bankId } });
  if (!c) throw notFound("Customer");
  return c;
}

/** Serialise concurrent writes for one customer (risk history, stop switch, trusted person). */
export async function lockCustomer(tx: Tx, customerId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
}

export async function lockTransaction(tx: Tx, transactionId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${transactionId} FOR UPDATE`;
}

export function activeTrustedPerson(tx: Tx, customerId: string): Promise<TrustedPerson | null> {
  return tx.trustedPerson.findFirst({ where: { customerId, status: "ACTIVE" } });
}

export async function createAlert(
  uow: UnitOfWork,
  customerId: string,
  trustedPersonId: string,
  type: AlertType,
  payload: Prisma.InputJsonValue,
): Promise<void> {
  const alert = await uow.tx.alert.create({
    data: { customerId, trustedPersonId, type, payload, createdAt: uow.now },
  });
  await uow.audit("ALERT_CREATED", "Alert", alert.id, null, { type, customerId, trustedPersonId });
}

/** Public view of a trusted person (no phone). */
export function trustedPersonDto(tp: TrustedPerson) {
  return {
    id: tp.id,
    customerId: tp.customerId,
    name: tp.name,
    relation: tp.relation,
    preferredLanguage: tp.preferredLanguage,
    status: tp.status,
    activeFrom: tp.activeFrom?.toISOString() ?? null,
  };
}

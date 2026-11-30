import { MS_PER_SECOND } from "@saavdhan/core";
import type { StopSwitchRequest } from "@saavdhan/shared";
import type { Deps } from "../deps.js";
import { forbidden } from "../errors.js";
import { toJson } from "../serialize.js";
import { runInTx, type UnitOfWork } from "../uow.js";
import { activeTrustedPerson, createAlert, getCustomer, lockCustomer } from "./common.js";
import { declineHeldForCustomer } from "./payments.js";
import { loadSettings } from "./settings.js";

const denied = (why: string) => forbidden("TRUSTED_PERSON_APPROVAL_REQUIRED", `Turning the stop switch off needs a valid trusted-person approval (${why})`);

/** Validates and consumes the approval. Throws 403 unless every check passes. */
async function consumeApproval(uow: UnitOfWork, customerId: string, ref: string | undefined): Promise<string> {
  if (!ref) throw denied("missing trustedPersonApprovalRef");
  const settings = await loadSettings(uow.tx, uow.bankId);
  const tp = await activeTrustedPerson(uow.tx, customerId);
  if (!tp) throw denied("no active trusted person");
  const approval = await uow.tx.trustedPersonApproval.findUnique({ where: { id: ref } });
  if (!approval || approval.customerId !== customerId) throw denied("approval not found");
  if (approval.purpose !== "STOP_SWITCH_OFF") throw denied("approval is for a different purpose");
  if (approval.decision !== "APPROVE") throw denied("trusted person did not approve");
  if (approval.trustedPersonId !== tp.id) throw denied("approval is not from the active trusted person");
  if (approval.usedAt !== null) throw denied("approval already used");
  const ageMs = uow.now.getTime() - approval.createdAt.getTime();
  if (ageMs > settings.approvalValidityMinutes * 60 * MS_PER_SECOND) throw denied("approval expired");
  const used = await uow.tx.trustedPersonApproval.updateMany({ where: { id: ref, usedAt: null }, data: { usedAt: uow.now } });
  if (used.count !== 1) throw denied("approval already used");
  await uow.audit("TRUSTED_PERSON_APPROVAL_USED", "TrustedPersonApproval", ref, { usedAt: null }, { usedAt: uow.now });
  return tp.id;
}

export async function setStopSwitch(deps: Deps, bankId: string, customerId: string, req: StopSwitchRequest) {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    await lockCustomer(uow.tx, customerId);
    const c = await getCustomer(uow.tx, bankId, customerId);

    if (!req.on) {
      // Approval is required even if already off, so the rule is uniform and never silently bypassed.
      if (!c.stopSwitchOn) {
        if (!req.trustedPersonApprovalRef) throw denied("missing trustedPersonApprovalRef");
        return { customerId: c.id, stopSwitchOn: false, changed: false, declinedHeldPayments: 0 };
      }
      await consumeApproval(uow, c.id, req.trustedPersonApprovalRef);
    } else if (c.stopSwitchOn) {
      return { customerId: c.id, stopSwitchOn: true, changed: false, declinedHeldPayments: 0 };
    }

    await uow.tx.customer.update({ where: { id: c.id }, data: { stopSwitchOn: req.on } });
    await uow.audit(req.on ? "STOP_SWITCH_ON" : "STOP_SWITCH_OFF", "Customer", c.id, { stopSwitchOn: c.stopSwitchOn }, { stopSwitchOn: req.on });
    const declined = req.on ? await declineHeldForCustomer(uow, c.id) : 0;

    await uow.webhook("stopswitch.changed", { customerRef: c.externalRef, stopSwitchOn: req.on, declinedHeldPayments: declined });
    const tp = await activeTrustedPerson(uow.tx, c.id);
    if (tp) await createAlert(uow, c.id, tp.id, "STOP_SWITCH", toJson({ on: req.on }));
    uow.emit("STOP_SWITCH_CHANGED", { bankId, customerId: c.id, on: req.on });
    return { customerId: c.id, stopSwitchOn: req.on, changed: true, declinedHeldPayments: declined };
  });
}

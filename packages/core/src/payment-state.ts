import { MS_PER_SECOND } from "./clock.js";
import type { DomainEventName } from "./events.js";
import type { BankSettingsValues, DecidedBy, RiskLevel, TransactionStatus } from "./types.js";

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: TransactionStatus,
    readonly action: PaymentAction,
  ) {
    super(`Invalid payment transition: ${from} --${action}-->`);
    this.name = "InvalidTransitionError";
  }
}

export interface PaymentOutcome {
  status: TransactionStatus;
  decidedBy: DecidedBy | null;
  holdExpiresAt: Date | null;
  /** Money moved: caller must set payee.firstPaidAt if it is null. */
  setPayeeFirstPaid: boolean;
  events: DomainEventName[];
}

/** Status of a freshly evaluated payment. */
export function initialOutcome(level: RiskLevel, now: Date, settings: Pick<BankSettingsValues, "tpResponseSeconds">): PaymentOutcome {
  switch (level) {
    case "LOW":
      return { status: "COMPLETED", decidedBy: "SYSTEM", holdExpiresAt: null, setPayeeFirstPaid: true, events: [] };
    case "MEDIUM":
      return {
        status: "COMPLETED",
        decidedBy: "SYSTEM",
        holdExpiresAt: null,
        setPayeeFirstPaid: true,
        events: ["WARNING_REQUIRED"],
      };
    case "HIGH":
      return {
        status: "HELD",
        decidedBy: null,
        holdExpiresAt: new Date(now.getTime() + settings.tpResponseSeconds * MS_PER_SECOND),
        setPayeeFirstPaid: false,
        events: ["DECISION_REQUIRED"],
      };
    case "BLOCKED":
      return {
        status: "BLOCKED",
        decidedBy: "SYSTEM",
        holdExpiresAt: null,
        setPayeeFirstPaid: false,
        events: ["BLOCKED_BY_STOP_SWITCH"],
      };
  }
}

/**
 * Actions on a HELD payment.
 * - APPROVE / REJECT: trusted person's decision.
 * - EXPIRE: hold timer ended (treated as decline).
 * - SYSTEM_DECLINE: system declined it (e.g. stop switch turned on while held).
 */
export type PaymentAction = "APPROVE" | "REJECT" | "EXPIRE" | "SYSTEM_DECLINE";

export function transition(from: TransactionStatus, action: PaymentAction): PaymentOutcome {
  if (from !== "HELD") throw new InvalidTransitionError(from, action);
  switch (action) {
    case "APPROVE":
      return {
        status: "APPROVED",
        decidedBy: "TRUSTED_PERSON",
        holdExpiresAt: null,
        setPayeeFirstPaid: true,
        events: ["PAYMENT_DECIDED"],
      };
    case "REJECT":
      return {
        status: "DECLINED",
        decidedBy: "TRUSTED_PERSON",
        holdExpiresAt: null,
        setPayeeFirstPaid: false,
        events: ["PAYMENT_DECIDED", "STOP_RECOVER_REQUIRED"],
      };
    case "EXPIRE":
      return {
        status: "EXPIRED",
        decidedBy: "TIMEOUT",
        holdExpiresAt: null,
        setPayeeFirstPaid: false,
        events: ["PAYMENT_DECIDED", "STOP_RECOVER_REQUIRED"],
      };
    case "SYSTEM_DECLINE":
      return {
        status: "DECLINED",
        decidedBy: "SYSTEM",
        holdExpiresAt: null,
        setPayeeFirstPaid: false,
        events: ["PAYMENT_DECIDED", "STOP_RECOVER_REQUIRED"],
      };
  }
}

export function isTerminal(status: TransactionStatus): boolean {
  return status !== "HELD";
}

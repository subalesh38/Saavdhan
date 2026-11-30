import { MS_PER_DAY } from "./clock.js";
import { ageInYears } from "./time.js";
import type { BankSettingsValues, EnrolmentStatus, RiskLevel, TransactionStatus } from "./types.js";
import { MONEY_MOVED_STATUSES } from "./types.js";

export const engineVersion = "1.0.0";

export interface RiskCustomer {
  stopSwitchOn: boolean;
  enrolmentStatus: EnrolmentStatus;
  dateOfBirth: Date;
}

export interface RiskPayee {
  id: string;
  /** null when this payment would be the first one to this payee. */
  firstPaidAt: Date | null;
}

export interface RiskHistoryItem {
  payeeId: string;
  amountPaise: number;
  createdAt: Date;
  status: TransactionStatus;
  payeeFirstPaidAt: Date | null;
}

export interface RiskInput {
  customer: RiskCustomer;
  settings: BankSettingsValues;
  payee: RiskPayee;
  amountPaise: number;
  now: Date;
  /** Recent transactions of this customer (any status; filtered here). */
  history: readonly RiskHistoryItem[];
}

export type RiskReason =
  | { code: "STOP_SWITCH_ON" }
  | {
      code: "NOT_PROTECTED";
      enrolmentStatus: EnrolmentStatus;
      ageYears: number;
      eligibleMinAge: number;
    }
  | { code: "AMOUNT_OVER_THRESHOLD"; amountPaise: number; thresholdPaise: number }
  | {
      code: "CUMULATIVE_NEW_PAYEE_LIMIT";
      totalPaise: number;
      limitPaise: number;
      windowDays: number;
    }
  | {
      code: "MULTIPLE_NEW_PAYEES";
      count: number;
      warnCount: number;
      windowDays: number;
    }
  | { code: "NORMAL"; amountPaise: number; payeeIsNew: boolean };

export type RiskReasonCode = RiskReason["code"];

export interface RiskResult {
  level: RiskLevel;
  reasons: RiskReason[];
}

/** A payee is NEW if never paid, or first paid within `newPayeeDefinitionDays` before `now`. */
export function isNewPayee(firstPaidAt: Date | null, now: Date, newPayeeDefinitionDays: number): boolean {
  if (firstPaidAt === null) return true;
  return firstPaidAt.getTime() >= now.getTime() - newPayeeDefinitionDays * MS_PER_DAY;
}

function withinDays(at: Date, now: Date, days: number): boolean {
  const t = at.getTime();
  return t >= now.getTime() - days * MS_PER_DAY && t <= now.getTime();
}

/**
 * Pure risk evaluation. Rules are checked in a fixed order; the first matching level wins.
 * All thresholds come from `settings`.
 */
export function evaluatePayment(input: RiskInput): RiskResult {
  const { customer, settings, payee, amountPaise, now } = input;

  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new Error("amountPaise must be a positive integer");
  }

  // 1. Stop switch.
  if (customer.stopSwitchOn) {
    return { level: "BLOCKED", reasons: [{ code: "STOP_SWITCH_ON" }] };
  }

  // 2. Not protected.
  const ageYears = ageInYears(customer.dateOfBirth, now);
  if (customer.enrolmentStatus !== "ENROLLED" || ageYears < settings.eligibleMinAge) {
    return {
      level: "LOW",
      reasons: [
        {
          code: "NOT_PROTECTED",
          enrolmentStatus: customer.enrolmentStatus,
          ageYears,
          eligibleMinAge: settings.eligibleMinAge,
        },
      ],
    };
  }

  const payeeIsNew = isNewPayee(payee.firstPaidAt, now, settings.newPayeeDefinitionDays);
  const moved = input.history.filter(
    (h) => MONEY_MOVED_STATUSES.includes(h.status) && h.createdAt.getTime() <= now.getTime(),
  );
  const toNewPayee = moved.filter((h) => isNewPayee(h.payeeFirstPaidAt, now, settings.newPayeeDefinitionDays));

  // 3. HIGH.
  const high: RiskReason[] = [];
  if (amountPaise >= settings.tpThresholdPaise) {
    high.push({ code: "AMOUNT_OVER_THRESHOLD", amountPaise, thresholdPaise: settings.tpThresholdPaise });
  }
  if (payeeIsNew) {
    const totalPaise =
      toNewPayee
        .filter((h) => withinDays(h.createdAt, now, settings.cumulativeWindowDays))
        .reduce((sum, h) => sum + h.amountPaise, 0) + amountPaise;
    if (totalPaise >= settings.cumulativeLimitPaise) {
      high.push({
        code: "CUMULATIVE_NEW_PAYEE_LIMIT",
        totalPaise,
        limitPaise: settings.cumulativeLimitPaise,
        windowDays: settings.cumulativeWindowDays,
      });
    }
  }
  if (high.length > 0) return { level: "HIGH", reasons: high };

  // 4. MEDIUM.
  const distinctNew = new Set(
    toNewPayee.filter((h) => withinDays(h.createdAt, now, settings.newPayeeWindowDays)).map((h) => h.payeeId),
  );
  if (payeeIsNew) distinctNew.add(payee.id);
  if (distinctNew.size >= settings.warnNewPayeeCount) {
    return {
      level: "MEDIUM",
      reasons: [
        {
          code: "MULTIPLE_NEW_PAYEES",
          count: distinctNew.size,
          warnCount: settings.warnNewPayeeCount,
          windowDays: settings.newPayeeWindowDays,
        },
      ],
    };
  }

  // 5. Normal.
  return { level: "LOW", reasons: [{ code: "NORMAL", amountPaise, payeeIsNew }] };
}

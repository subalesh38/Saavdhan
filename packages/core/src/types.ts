export const LANGUAGES = ["hi", "ta", "te", "mr", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export const ENROLMENT_STATUSES = ["NOT_ENROLLED", "PENDING", "ENROLLED", "DECLINED"] as const;
export type EnrolmentStatus = (typeof ENROLMENT_STATUSES)[number];

export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "BLOCKED"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const TRANSACTION_STATUSES = ["COMPLETED", "HELD", "APPROVED", "DECLINED", "EXPIRED", "BLOCKED"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export const DECIDED_BY = ["SYSTEM", "TRUSTED_PERSON", "TIMEOUT"] as const;
export type DecidedBy = (typeof DECIDED_BY)[number];

export const DECISION_METHODS = ["VOICE", "KEYPAD", "API"] as const;
export type DecisionMethod = (typeof DECISION_METHODS)[number];

export const TRUSTED_PERSON_STATUSES = ["PENDING_CONSENT", "ACTIVE", "REVOKED"] as const;
export type TrustedPersonStatus = (typeof TRUSTED_PERSON_STATUSES)[number];

export const CALL_FLOWS = ["ENROL", "WARNING", "DECISION", "STOP_RECOVER", "STOP_LINE", "TP_REACTIVATE"] as const;
export type CallFlow = (typeof CALL_FLOWS)[number];

export const PERSON_TYPES = ["SENIOR", "TRUSTED_PERSON"] as const;
export type PersonType = (typeof PERSON_TYPES)[number];

/** Statuses whose money actually moved. Only these count toward risk history. */
export const MONEY_MOVED_STATUSES: readonly TransactionStatus[] = ["COMPLETED", "APPROVED"];

/** Per-bank business rules. Logic must read these, never constants. */
export interface BankSettingsValues {
  tpThresholdPaise: number;
  newPayeeWindowDays: number;
  warnNewPayeeCount: number;
  cumulativeWindowDays: number;
  cumulativeLimitPaise: number;
  newPayeeDefinitionDays: number;
  tpResponseSeconds: number;
  eligibleMinAge: number;
  tpChangeCoolingHours: number;
  approvalValidityMinutes: number;
  enabledLanguages: Language[];
}

/** Defaults used when a bank is created (seed / DB defaults). Not read by logic. */
export const DEFAULT_BANK_SETTINGS: Readonly<BankSettingsValues> = Object.freeze({
  tpThresholdPaise: 5_000_000, // Rs 50,000
  newPayeeWindowDays: 7,
  warnNewPayeeCount: 2,
  cumulativeWindowDays: 30,
  cumulativeLimitPaise: 10_000_000, // Rs 1,00,000
  newPayeeDefinitionDays: 30,
  tpResponseSeconds: 60,
  eligibleMinAge: 60,
  tpChangeCoolingHours: 24,
  approvalValidityMinutes: 15,
  enabledLanguages: [...LANGUAGES],
});

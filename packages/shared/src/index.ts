import { z } from "zod";
import { DECISION_METHODS, LANGUAGES } from "@saavdhan/core";

// ---------- primitives ----------
export const languageSchema = z.enum(LANGUAGES);
export const decisionMethodSchema = z.enum(DECISION_METHODS);
export const paiseSchema = z.number().int().positive().max(1_000_000_000_000);
/** Indian mobile in E.164: +91 followed by 10 digits starting 6-9. */
export const phoneSchema = z.string().regex(/^\+91[6-9]\d{9}$/, "phone must be E.164 Indian mobile, e.g. +919876543210");
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "invalid date");
const idSchema = z.string().min(1).max(64);
const refSchema = z.string().trim().min(1).max(128);
const nameSchema = z.string().trim().min(1).max(120);

export const idParamSchema = z.object({ id: idSchema });

// ---------- payments ----------
export const evaluatePaymentRequest = z
  .object({
    customerRef: refSchema,
    payee: z.object({ name: nameSchema, accountRef: refSchema }).strict(),
    amountPaise: paiseSchema,
  })
  .strict();
export type EvaluatePaymentRequest = z.infer<typeof evaluatePaymentRequest>;

export const decisionRequest = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    method: decisionMethodSchema,
    actorRef: refSchema,
  })
  .strict();
export type DecisionRequest = z.infer<typeof decisionRequest>;

// ---------- customers ----------
export const contactInput = z
  .object({ name: nameSchema, relation: z.string().trim().min(1).max(40), phone: phoneSchema })
  .strict();

export const createCustomerRequest = z
  .object({
    externalRef: refSchema,
    name: nameSchema,
    dateOfBirth: dateOnlySchema,
    phone: phoneSchema,
    preferredLanguage: languageSchema,
    contacts: z.array(contactInput).max(20).default([]),
  })
  .strict();
export type CreateCustomerRequest = z.infer<typeof createCustomerRequest>;

export const consentRequest = z
  .object({
    accepted: z.boolean(),
    method: decisionMethodSchema,
    evidenceRef: refSchema.optional(),
  })
  .strict();
export type ConsentRequest = z.infer<typeof consentRequest>;

export const assignTrustedPersonRequest = z
  .object({ contactId: idSchema, preferredLanguage: languageSchema.optional() })
  .strict();

export const trustedPersonApprovalRequest = z
  .object({
    purpose: z.enum(["STOP_SWITCH_OFF"]),
    decision: z.enum(["APPROVE", "REJECT"]),
    method: decisionMethodSchema,
    actorRef: refSchema,
  })
  .strict();

export const stopSwitchRequest = z.discriminatedUnion("on", [
  z.object({ on: z.literal(true) }).strict(),
  z.object({ on: z.literal(false), trustedPersonApprovalRef: idSchema.optional() }).strict(),
]);
export type StopSwitchRequest = z.infer<typeof stopSwitchRequest>;

// ---------- settings ----------
export const settingsSchema = z
  .object({
    tpThresholdPaise: z.number().int().min(100).max(1_000_000_000),
    newPayeeWindowDays: z.number().int().min(1).max(90),
    warnNewPayeeCount: z.number().int().min(1).max(50),
    cumulativeWindowDays: z.number().int().min(1).max(365),
    cumulativeLimitPaise: z.number().int().min(100).max(10_000_000_000),
    newPayeeDefinitionDays: z.number().int().min(1).max(365),
    tpResponseSeconds: z.number().int().min(30).max(300),
    eligibleMinAge: z.number().int().min(18).max(120),
    tpChangeCoolingHours: z.number().int().min(1).max(24 * 14),
    approvalValidityMinutes: z.number().int().min(1).max(120),
    enabledLanguages: z
      .array(languageSchema)
      .min(1)
      .refine((a) => new Set(a).size === a.length, "languages must be unique"),
  })
  .strict();
export type SettingsDto = z.infer<typeof settingsSchema>;
export const updateSettingsRequest = settingsSchema.partial().strict();

// ---------- voice settings (per bank, overrides the VOICE_* defaults) ----------
export const voiceSettingsSchema = z
  .object({
    silenceTimeoutMs: z.number().int().min(3_000).max(30_000),
    keypadTimeoutMs: z.number().int().min(5_000).max(60_000),
    failuresBeforeKeypad: z.number().int().min(1).max(5),
    sttFailuresBeforeKeypad: z.number().int().min(1).max(5),
    noiseNoSpeechProb: z.number().min(0.1).max(0.95),
    noiseMinDurationSec: z.number().min(0.1).max(3),
    lowAvgLogprob: z.number().min(-3).max(-0.1),
    fuzzyMinGraphemes: z.number().int().min(3).max(8),
    fuzzyMaxDistance: z.number().int().min(0).max(2),
    langSwitchConsecutive: z.number().int().min(1).max(5),
    seniorRate: z.number().min(0.5).max(1.5),
    trustedPersonRate: z.number().min(0.5).max(1.5),
    sttTimeoutMs: z.number().int().min(2_000).max(30_000),
    sttRetries: z.number().int().min(0).max(3),
    sttMaxBytes: z.number().int().min(10_000).max(2 * 1024 * 1024),
    ringTimeoutMs: z.number().int().min(10_000).max(120_000),
    scamMinSignals: z.number().int().min(1).max(5),
    saidLineDays: z.number().int().min(1).max(30),
    enrolRetryHours: z.number().int().min(1).max(168),
    maxRecoverRepeats: z.number().int().min(0).max(5),
  })
  .strict();
export type VoiceSettingsDto = z.infer<typeof voiceSettingsSchema>;
export const updateVoiceSettingsRequest = voiceSettingsSchema.partial().strict();

// ---------- web app ----------
/** Officer sign-in for the dashboard. The secret is compared with OFFICER_PASSPHRASE from the environment. */
export const officerLoginRequest = z.object({ email: z.string().trim().email().max(200), passphrase: z.string().min(1).max(200) }).strict();
export const languageUpdateRequest = z.object({ preferredLanguage: languageSchema }).strict();
export const listQuery = z
  .object({
    customerId: z.string().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

/** Plain-English text for a risk-engine reason (shown in the bank simulator and dashboard). */
export function describeReason(r: { code: string } & Record<string, unknown>): string {
  const rupees = (p: unknown) => `₹${new Intl.NumberFormat("en-IN").format(Math.floor(Number(p) / 100))}`;
  switch (r.code) {
    case "STOP_SWITCH_ON":
      return "All online payments are stopped for this customer (stop switch is on).";
    case "NOT_PROTECTED":
      return r.enrolmentStatus !== "ENROLLED"
        ? `Not protected: customer is not enrolled (${String(r.enrolmentStatus)}).`
        : `Not protected: customer is ${String(r.ageYears)}, below the minimum age of ${String(r.eligibleMinAge)}.`;
    case "AMOUNT_OVER_THRESHOLD":
      return `Amount ${rupees(r.amountPaise)} is at or above the trusted-person limit of ${rupees(r.thresholdPaise)}.`;
    case "CUMULATIVE_NEW_PAYEE_LIMIT":
      return `Payments to new accounts in the last ${String(r.windowDays)} days add up to ${rupees(r.totalPaise)} (limit ${rupees(r.limitPaise)}).`;
    case "MULTIPLE_NEW_PAYEES":
      return `${String(r.count)} new accounts paid in the last ${String(r.windowDays)} days (warning from ${String(r.warnCount)}).`;
    case "NORMAL":
      return r.payeeIsNew ? "Normal payment to a new account; no pattern of concern." : "Normal payment to a known account.";
    default:
      return r.code;
  }
}

// ---------- dev ----------
export const clockAdvanceRequest = z
  .object({
    seconds: z.number().nonnegative().max(31_536_000).optional(),
    hours: z.number().nonnegative().max(8_760).optional(),
    days: z.number().nonnegative().max(365).optional(),
  })
  .strict()
  .refine((v) => v.seconds !== undefined || v.hours !== undefined || v.days !== undefined, "give seconds, hours or days");

// ---------- webhooks ----------
export const WEBHOOK_EVENTS = [
  "payment.held",
  "payment.approved",
  "payment.declined",
  "payment.expired",
  "stopswitch.changed",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

// ---------- errors ----------
export interface ApiError {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

/** Fixed guidance for scam recovery (India). */
export const RECOVERY_GUIDANCE = Object.freeze({
  helpline: "1930",
  portal: "https://cybercrime.gov.in",
});

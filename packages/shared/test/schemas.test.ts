import { describe, expect, it } from "vitest";
import { evaluatePaymentRequest, settingsSchema, stopSwitchRequest, updateSettingsRequest } from "../src/index.js";
import { DEFAULT_BANK_SETTINGS } from "@saavdhan/core";

describe("shared schemas", () => {
  it("accepts integer paise only", () => {
    const base = { customerRef: "C1", payee: { name: "A", accountRef: "123" } };
    expect(evaluatePaymentRequest.safeParse({ ...base, amountPaise: 4_000_000 }).success).toBe(true);
    expect(evaluatePaymentRequest.safeParse({ ...base, amountPaise: 40.5 }).success).toBe(false);
    expect(evaluatePaymentRequest.safeParse({ ...base, amountPaise: -1 }).success).toBe(false);
  });

  it("defaults are valid settings", () => {
    expect(settingsSchema.safeParse({ ...DEFAULT_BANK_SETTINGS }).success).toBe(true);
  });

  it("tpResponseSeconds must be 30-300", () => {
    expect(updateSettingsRequest.safeParse({ tpResponseSeconds: 29 }).success).toBe(false);
    expect(updateSettingsRequest.safeParse({ tpResponseSeconds: 301 }).success).toBe(false);
    expect(updateSettingsRequest.safeParse({ tpResponseSeconds: 300 }).success).toBe(true);
  });

  it("stop switch request shapes", () => {
    expect(stopSwitchRequest.safeParse({ on: true }).success).toBe(true);
    expect(stopSwitchRequest.safeParse({ on: false, trustedPersonApprovalRef: "x" }).success).toBe(true);
    expect(stopSwitchRequest.safeParse({ on: "yes" }).success).toBe(false);
  });
});

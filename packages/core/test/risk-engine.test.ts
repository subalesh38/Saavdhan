import { describe, expect, it } from "vitest";
import {
  DEFAULT_BANK_SETTINGS,
  MS_PER_DAY,
  evaluatePayment,
  initialOutcome,
  type BankSettingsValues,
  type RiskCustomer,
  type RiskHistoryItem,
  type RiskResult,
  type TransactionStatus,
} from "../src/index.js";

const settings: BankSettingsValues = { ...DEFAULT_BANK_SETTINGS, enabledLanguages: [...DEFAULT_BANK_SETTINGS.enabledLanguages] };
const START = new Date(Date.UTC(2026, 10, 2, 5, 0, 0));
const rs = (rupees: number) => rupees * 100;

const suresh: RiskCustomer = {
  stopSwitchOn: false,
  enrolmentStatus: "ENROLLED",
  dateOfBirth: new Date(Date.UTC(1955, 5, 15)),
};

/** Small simulator that applies outcomes the way the API does. */
class Simulator {
  readonly payees = new Map<string, Date | null>();
  readonly history: (RiskHistoryItem & { payeeId: string })[] = [];
  now = START;

  constructor(
    private customer: RiskCustomer = suresh,
    private cfg: BankSettingsValues = settings,
  ) {}

  addOldPayee(id: string, daysAgo: number) {
    this.payees.set(id, new Date(this.now.getTime() - daysAgo * MS_PER_DAY));
  }

  advanceDays(days: number) {
    this.now = new Date(this.now.getTime() + days * MS_PER_DAY);
  }

  pay(payeeId: string, amountPaise: number): RiskResult {
    const firstPaidAt = this.payees.get(payeeId) ?? null;
    const history = this.history.map((h) => ({ ...h, payeeFirstPaidAt: this.payees.get(h.payeeId) ?? null }));
    const result = evaluatePayment({
      customer: this.customer,
      settings: this.cfg,
      payee: { id: payeeId, firstPaidAt },
      amountPaise,
      now: this.now,
      history,
    });
    const outcome = initialOutcome(result.level, this.now, this.cfg);
    const status: TransactionStatus = outcome.status;
    this.history.push({ payeeId, amountPaise, createdAt: this.now, status, payeeFirstPaidAt: null });
    if (outcome.setPayeeFirstPaid && firstPaidAt === null) this.payees.set(payeeId, this.now);
    return result;
  }
}

const codes = (r: RiskResult) => r.reasons.map((x) => x.code);

describe("risk engine", () => {
  it("exports engine version 1.0.0", async () => {
    const { engineVersion } = await import("../src/index.js");
    expect(engineVersion).toBe("1.0.0");
  });

  it("1. new payee A LOW, new payee B two days later MEDIUM, Rs 2,00,000 to A three days later HIGH", () => {
    const sim = new Simulator();
    const r1 = sim.pay("A", rs(40_000));
    expect(r1.level).toBe("LOW");
    expect(codes(r1)).toEqual(["NORMAL"]);

    sim.advanceDays(2);
    const r2 = sim.pay("B", rs(45_000));
    expect(r2.level).toBe("MEDIUM");
    expect(r2.reasons[0]).toEqual({ code: "MULTIPLE_NEW_PAYEES", count: 2, warnCount: 2, windowDays: 7 });

    sim.advanceDays(3);
    const r3 = sim.pay("A", rs(200_000));
    expect(r3.level).toBe("HIGH");
    expect(r3.reasons).toContainEqual({
      code: "AMOUNT_OVER_THRESHOLD",
      amountPaise: rs(200_000),
      thresholdPaise: rs(50_000),
    });
  });

  it("2. same day P1 LOW, P2 MEDIUM, P3 HIGH on cumulative new-payee limit (Rs 1,35,000)", () => {
    const sim = new Simulator();
    expect(sim.pay("P1", rs(45_000)).level).toBe("LOW");
    expect(sim.pay("P2", rs(45_000)).level).toBe("MEDIUM");
    const r3 = sim.pay("P3", rs(45_000));
    expect(r3.level).toBe("HIGH");
    expect(r3.reasons).toEqual([
      { code: "CUMULATIVE_NEW_PAYEE_LIMIT", totalPaise: rs(135_000), limitPaise: rs(100_000), windowDays: 30 },
    ]);
  });

  it("3. Rs 60,000 to new payee Ruby Hall Clinic is HIGH", () => {
    const sim = new Simulator();
    const r = sim.pay("ruby-hall-clinic", rs(60_000));
    expect(r.level).toBe("HIGH");
    expect(codes(r)).toContain("AMOUNT_OVER_THRESHOLD");
  });

  it("4. Rs 5,000 to an old payee (MSEDCL) is LOW", () => {
    const sim = new Simulator();
    sim.addOldPayee("MSEDCL", 300);
    const r = sim.pay("MSEDCL", rs(5_000));
    expect(r).toEqual({ level: "LOW", reasons: [{ code: "NORMAL", amountPaise: rs(5_000), payeeIsNew: false }] });
  });

  it("5. stop switch on blocks any amount", () => {
    const sim = new Simulator({ ...suresh, stopSwitchOn: true });
    sim.addOldPayee("MSEDCL", 300);
    for (const amount of [1, rs(5_000), rs(200_000)]) {
      const r = sim.pay("MSEDCL", amount);
      expect(r).toEqual({ level: "BLOCKED", reasons: [{ code: "STOP_SWITCH_ON" }] });
    }
    // Stop switch wins even over NOT_PROTECTED.
    const young = new Simulator({ ...suresh, stopSwitchOn: true, enrolmentStatus: "NOT_ENROLLED" });
    expect(young.pay("X", rs(10)).level).toBe("BLOCKED");
  });

  it("6. not enrolled, or aged 45, is LOW with NOT_PROTECTED", () => {
    const notEnrolled = new Simulator({ ...suresh, enrolmentStatus: "NOT_ENROLLED" });
    const r1 = notEnrolled.pay("X", rs(500_000));
    expect(r1.level).toBe("LOW");
    expect(r1.reasons[0]).toMatchObject({ code: "NOT_PROTECTED", enrolmentStatus: "NOT_ENROLLED" });

    const fortyFive = new Simulator({ ...suresh, dateOfBirth: new Date(Date.UTC(1981, 0, 10)) });
    const r2 = fortyFive.pay("Y", rs(500_000));
    expect(r2.level).toBe("LOW");
    expect(r2.reasons[0]).toEqual({ code: "NOT_PROTECTED", enrolmentStatus: "ENROLLED", ageYears: 45, eligibleMinAge: 60 });

    for (const status of ["PENDING", "DECLINED"] as const) {
      expect(new Simulator({ ...suresh, enrolmentStatus: status }).pay("Z", rs(500_000)).level).toBe("LOW");
    }
  });

  it("6b. age boundary uses the IST calendar date", () => {
    // Born 2 Nov 1966: turns 60 on 2 Nov 2026 (IST).
    const customer = { ...suresh, dateOfBirth: new Date(Date.UTC(1966, 10, 2)) };
    const base = { customer, settings, payee: { id: "X", firstPaidAt: null }, amountPaise: rs(60_000), history: [] };
    // 1 Nov 2026 18:00 UTC = 1 Nov 23:30 IST → still 59.
    expect(evaluatePayment({ ...base, now: new Date(Date.UTC(2026, 10, 1, 18, 0)) }).level).toBe("LOW");
    // 1 Nov 2026 18:31 UTC = 2 Nov 00:01 IST → 60.
    expect(evaluatePayment({ ...base, now: new Date(Date.UTC(2026, 10, 1, 18, 31)) }).level).toBe("HIGH");
  });

  it("7. payments older than the windows are ignored", () => {
    const sim = new Simulator();
    // 40 days ago: P1 (no longer a new payee by now).
    sim.advanceDays(-40);
    sim.pay("P1", rs(45_000));
    // 10 days ago: P2 (still new, outside 7-day window, inside 30-day cumulative window).
    sim.advanceDays(30);
    sim.pay("P2", rs(45_000));
    sim.advanceDays(10);
    const r = sim.pay("P3", rs(45_000));
    // Cumulative counts only P2 + P3 = Rs 90,000; 7-day new payees = {P3}.
    expect(r.level).toBe("LOW");

    // 31 days ago is outside the 30-day cumulative window even if payee were still new.
    const cfg = { ...settings, newPayeeDefinitionDays: 60 };
    const sim2 = new Simulator(suresh, cfg);
    sim2.advanceDays(-31);
    sim2.pay("Q1", rs(49_000));
    sim2.advanceDays(31);
    expect(sim2.pay("Q2", rs(49_000)).level).toBe("LOW");
  });

  it("7b. declined/expired/held payments do not count toward history", () => {
    const now = START;
    const history: RiskHistoryItem[] = (["DECLINED", "EXPIRED", "HELD", "BLOCKED"] as const).map((status, i) => ({
      payeeId: `P${i}`,
      amountPaise: rs(45_000),
      createdAt: now,
      status,
      payeeFirstPaidAt: null,
    }));
    const r = evaluatePayment({ customer: suresh, settings, payee: { id: "N", firstPaidAt: null }, amountPaise: rs(45_000), now, history });
    expect(r.level).toBe("LOW");
  });

  it("thresholds come from settings, not constants", () => {
    const strict = { ...settings, tpThresholdPaise: rs(1_000) };
    const r = evaluatePayment({ customer: suresh, settings: strict, payee: { id: "X", firstPaidAt: null }, amountPaise: rs(1_000), now: START, history: [] });
    expect(r.level).toBe("HIGH");
  });

  it("rejects non-integer or non-positive amounts", () => {
    const base = { customer: suresh, settings, payee: { id: "X", firstPaidAt: null }, now: START, history: [] };
    expect(() => evaluatePayment({ ...base, amountPaise: 10.5 })).toThrow();
    expect(() => evaluatePayment({ ...base, amountPaise: 0 })).toThrow();
  });
});

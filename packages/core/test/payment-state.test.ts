import { describe, expect, it, vi } from "vitest";
import {
  InvalidTransitionError,
  TestClock,
  OffsetClock,
  createEventBus,
  formatIst,
  formatPaise,
  initialOutcome,
  transition,
  type TransactionStatus,
} from "../src/index.js";

const now = new Date(Date.UTC(2026, 10, 2, 5, 0, 0));

describe("payment state machine", () => {
  it("LOW completes immediately", () => {
    expect(initialOutcome("LOW", now, { tpResponseSeconds: 60 })).toMatchObject({
      status: "COMPLETED",
      setPayeeFirstPaid: true,
      events: [],
    });
  });

  it("MEDIUM completes and requires a warning", () => {
    expect(initialOutcome("MEDIUM", now, { tpResponseSeconds: 60 })).toMatchObject({
      status: "COMPLETED",
      events: ["WARNING_REQUIRED"],
    });
  });

  it("HIGH is held for tpResponseSeconds", () => {
    const o = initialOutcome("HIGH", now, { tpResponseSeconds: 90 });
    expect(o.status).toBe("HELD");
    expect(o.holdExpiresAt?.getTime()).toBe(now.getTime() + 90_000);
    expect(o.events).toEqual(["DECISION_REQUIRED"]);
    expect(o.setPayeeFirstPaid).toBe(false);
  });

  it("BLOCKED stays blocked", () => {
    expect(initialOutcome("BLOCKED", now, { tpResponseSeconds: 60 })).toMatchObject({
      status: "BLOCKED",
      events: ["BLOCKED_BY_STOP_SWITCH"],
    });
  });

  it("HELD transitions", () => {
    expect(transition("HELD", "APPROVE")).toMatchObject({ status: "APPROVED", decidedBy: "TRUSTED_PERSON", setPayeeFirstPaid: true });
    expect(transition("HELD", "REJECT")).toMatchObject({
      status: "DECLINED",
      decidedBy: "TRUSTED_PERSON",
      events: ["PAYMENT_DECIDED", "STOP_RECOVER_REQUIRED"],
    });
    expect(transition("HELD", "EXPIRE")).toMatchObject({ status: "EXPIRED", decidedBy: "TIMEOUT" });
    expect(transition("HELD", "SYSTEM_DECLINE")).toMatchObject({ status: "DECLINED", decidedBy: "SYSTEM" });
  });

  it("any other transition throws", () => {
    const others: TransactionStatus[] = ["COMPLETED", "APPROVED", "DECLINED", "EXPIRED", "BLOCKED"];
    for (const from of others) {
      for (const action of ["APPROVE", "REJECT", "EXPIRE", "SYSTEM_DECLINE"] as const) {
        expect(() => transition(from, action)).toThrow(InvalidTransitionError);
      }
    }
  });
});

describe("clock", () => {
  it("TestClock advances", () => {
    const c = new TestClock(now);
    c.advance(61_000);
    expect(c.now().getTime()).toBe(now.getTime() + 61_000);
    expect(() => c.advance(-1)).toThrow();
  });

  it("OffsetClock adds offset to real time", () => {
    const c = new OffsetClock();
    const before = Date.now();
    c.advance(3_600_000);
    expect(c.now().getTime()).toBeGreaterThanOrEqual(before + 3_600_000);
    c.reset();
    expect(c.offset).toBe(0);
  });
});

describe("event bus", () => {
  it("delivers typed events and isolates failing handlers", async () => {
    const onError = vi.fn();
    const bus = createEventBus(onError);
    const seen: string[] = [];
    bus.on("STOP_SWITCH_CHANGED", () => {
      throw new Error("boom");
    });
    const off = bus.on("STOP_SWITCH_CHANGED", (p) => {
      seen.push(`${p.customerId}:${p.on}`);
    });
    await bus.emit("STOP_SWITCH_CHANGED", { bankId: "b", customerId: "c", on: true });
    off();
    await bus.emit("STOP_SWITCH_CHANGED", { bankId: "b", customerId: "c", on: false });
    expect(seen).toEqual(["c:true"]);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

describe("formatting", () => {
  it("formats paise with Indian grouping", () => {
    expect(formatPaise(13_500_000)).toBe("Rs 1,35,000");
    expect(formatPaise(4_000_050)).toBe("Rs 40,000.50");
  });

  it("formats times in IST", () => {
    expect(formatIst(new Date(Date.UTC(2026, 10, 2, 5, 0)))).toMatch(/02 Nov 2026.*10:30.*IST/i);
  });
});

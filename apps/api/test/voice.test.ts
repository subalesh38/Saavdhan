import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { SttFixture } from "@saavdhan/voice";
import {
  answer,
  createTestContext,
  disconnectShared,
  fx,
  neha,
  notes,
  pay,
  phoneEvents,
  phoneSend,
  press,
  ringing,
  rs,
  said,
  saidKeys,
  senior,
  speak,
  typeText,
  type TestContext,
} from "./helpers.js";

const DAY = 86_400_000;
const RUBY = { name: "Ruby Hall Clinic", accountRef: "RUBY-HALL-778899" };

const FIXTURES: Record<string, SttFixture> = {
  "warn-mr": fx("ग्रुप मध्ये trading tips मिळतात", "mr"),
  "warn-te": fx("WhatsApp group lo trading tips vastunnayi", "te"),
  "talk-hi": fx("baat karao", "hi"),
  "roko-hi": fx("roko", "hi"),
  "roko-low": fx("roko", "hi", { lp: -1.5 }),
  "manjoor-low": fx("manjoor", "hi", { lp: -1.5 }),
  "bandkara-mr": fx("band kara", "mr"),
  manjoor: fx("manjoor", "hi"),
  "haan-manjoor": fx("haan manjoor", "hi"),
  "ta-mixed": fx("approve pannunga… illa, venaam", "ta"),
  "hi-haan-roko": fx("haan haan, isko roko", "hi"),
  noise: fx("haan", "hi", { nsp: 0.9 }),
  watching: fx("Thank you for watching", "en"),
  "stt-error": { error: "timeout" },
  "ta-1": fx("enna solreenga", "ta"),
  "ta-2": fx("enna aachu", "ta"),
  "ta-yes": fx("aama", "ta"),
  nena: fx("Nena", "hi"),
  "no-hi": fx("nahi", "hi"),
  "haan-low": fx("haan", "hi", { lp: -1.4 }),
};

let ctx: TestContext;
afterEach(async () => {
  expect(ctx.queue.failures).toEqual([]);
  expect(ctx.timers.failures).toEqual([]);
  await ctx.close();
});
afterAll(disconnectShared);

const setup = () => createTestContext({ fixtures: FIXTURES, envOverrides: { LOG_LEVEL: process.env.WS_DEBUG ? "info" : "silent" } }).then((c) => (ctx = c));
const payment = async (id: string) => (await ctx.api("GET", `/v1/payments/${id}`)).body;

/** HIGH payment → DECISION call to Neha, answered. */
async function decisionCall(amount = rs(60_000)) {
  const p = await pay(ctx, RUBY, amount);
  expect(p.body.status).toBe("HELD");
  const callId = await answer(ctx, neha(ctx));
  expect(saidKeys(ctx, neha(ctx), callId)).toEqual(["SAFETY", "DECISION_ASK"]);
  return { txId: p.body.transactionId as string, callId };
}

async function turnsOf(callId: string) {
  return ctx.prisma.callTurn.findMany({ where: { callId }, orderBy: { index: "asc" } });
}

describe("voice flows", () => {
  it("1. full scam story: WARNING (scam likely) → DECISION talk/bridge → roko → STOP_RECOVER band kara", async () => {
    await setup();
    const A = { name: "Payee A", accountRef: "A-0001" };
    const B = { name: "Payee B", accountRef: "B-0002" };
    expect((await pay(ctx, A, rs(40_000))).body.riskLevel).toBe("LOW");
    await ctx.advance(2 * DAY);

    // WARNING
    expect((await pay(ctx, B, rs(45_000))).body.riskLevel).toBe("MEDIUM");
    const warnCall = await answer(ctx, senior(ctx));
    expect(saidKeys(ctx, senior(ctx), warnCall)).toEqual(["SAFETY", "WARN_ASK"]);
    expect(said(ctx, senior(ctx), warnCall)[1]).toMatchObject({ lang: "mr-IN", rate: 0.9 });
    await speak(ctx, warnCall, "warn-mr");
    expect(saidKeys(ctx, senior(ctx), warnCall).at(-1)).toBe("WARN_SCAM");
    const note = await ctx.prisma.alert.findFirstOrThrow({ where: { type: "WARNING_NOTE", payload: { path: ["source"], equals: "voice" } } });
    expect(note.payload).toMatchObject({ scamLikely: true, transcript: "ग्रुप मध्ये trading tips मिळतात" });
    expect((note.payload as { signals: string[] }).signals).toEqual(expect.arrayContaining(["ग्रुप", "trading", "tips"]));
    expect(phoneEvents(ctx, neha(ctx)).some((e) => e.type === "alert" && e.alertType === "WARNING_NOTE")).toBe(true);

    // DECISION
    await ctx.advance(3 * DAY);
    const high = await pay(ctx, A, rs(200_000));
    expect(high.body).toMatchObject({ riskLevel: "HIGH", status: "HELD" });
    const tpCall = await answer(ctx, neha(ctx));
    const ask = said(ctx, neha(ctx), tpCall)[1]!;
    expect(ask.key).toBe("DECISION_ASK");
    expect(ask.display).toContain("₹2,00,000");
    expect(ask.text).toContain("2 लाख रुपये");
    expect(ask.display).toContain("ग्रुप मध्ये trading tips मिळतात");
    expect(ask.rate).toBe(1);

    await speak(ctx, tpCall, "talk-hi");
    expect(saidKeys(ctx, neha(ctx), tpCall).at(-1)).toBe("BRIDGE_START");
    expect(await payment(high.body.transactionId)).toMatchObject({ status: "HELD", holdPaused: true });
    const leg = ringing(ctx, senior(ctx));
    await answer(ctx, senior(ctx), leg.callId);
    expect(saidKeys(ctx, senior(ctx), leg.callId)).toEqual(["SAFETY", "SENIOR_BRIDGE_JOIN"]);
    expect(phoneEvents(ctx, neha(ctx), tpCall).some((e) => e.type === "bridge_started")).toBe(true);
    expect(phoneEvents(ctx, senior(ctx), leg.callId).some((e) => e.type === "bridge_started")).toBe(true);

    await phoneSend(ctx, senior(ctx), "end_bridge", leg.callId);
    expect(phoneEvents(ctx, neha(ctx), tpCall).some((e) => e.type === "bridge_ended")).toBe(true);
    expect(saidKeys(ctx, neha(ctx), tpCall).at(-1)).toBe("AFTER_BRIDGE");
    expect(await payment(high.body.transactionId)).toMatchObject({ status: "HELD", holdPaused: false });

    await speak(ctx, tpCall, "roko-hi");
    expect(await payment(high.body.transactionId)).toMatchObject({ status: "DECLINED", decidedBy: "TRUSTED_PERSON" });
    expect(saidKeys(ctx, neha(ctx), tpCall).at(-1)).toBe("REJECTED_DONE");

    // STOP_RECOVER
    const stopCall = await answer(ctx, senior(ctx));
    expect(saidKeys(ctx, senior(ctx), stopCall)).toEqual(["SAFETY", "STOP_INFORM"]);
    await speak(ctx, stopCall, "bandkara-mr");
    expect(saidKeys(ctx, senior(ctx), stopCall)).toEqual(["SAFETY", "STOP_INFORM", "STOP_DONE", "RECOVER"]);
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: ctx.seed.customers.suresh } })).stopSwitchOn).toBe(true);
    const recover = said(ctx, senior(ctx), stopCall).at(-1)!;
    expect(recover.display).toContain("₹40,000");
    expect(recover.display).toContain("₹45,000");
    expect(recover.display).not.toContain("₹2,00,000");

    // 15. every call opens with SAFETY
    const calls = await ctx.prisma.call.findMany({ include: { turns: { orderBy: { index: "asc" } } } });
    const answered = calls.filter((c) => c.turns.length > 0);
    expect(answered.length).toBeGreaterThanOrEqual(4);
    for (const c of answered) expect(c.turns.find((t) => t.speaker === "SYSTEM")?.key, c.flow).toBe("SAFETY");
  });

  it("2. hospital ₹60,000: manjoor → read-back → haan manjoor → APPROVED", async () => {
    await setup();
    const { txId, callId } = await decisionCall();
    await speak(ctx, callId, "manjoor");
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("APPROVE_READBACK");
    expect((await payment(txId)).status).toBe("HELD");
    await speak(ctx, callId, "haan-manjoor");
    expect(await payment(txId)).toMatchObject({ status: "APPROVED", decidedBy: "TRUSTED_PERSON" });
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("APPROVED_DONE");
    const audit = await ctx.prisma.auditLog.findMany({ where: { entityId: callId, action: "VOICE_DECISION" } });
    expect(audit.map((a) => (a.after as { action: string }).action)).toEqual(["approve"]);
  });

  it("3. Tamil 'approve pannunga… illa, venaam' → REJECT", async () => {
    await setup();
    const { txId, callId } = await decisionCall();
    await speak(ctx, callId, "ta-mixed");
    expect((await payment(txId)).status).toBe("DECLINED");
  });

  it("4. Hindi 'haan haan, isko roko' → REJECT", async () => {
    await setup();
    const { txId, callId } = await decisionCall();
    await speak(ctx, callId, "hi-haan-roko");
    expect((await payment(txId)).status).toBe("DECLINED");
  });

  it("5. Telugu senior completes WARNING → scam likely", async () => {
    await setup();
    await ctx.prisma.customer.update({ where: { id: ctx.seed.customers.suresh }, data: { preferredLanguage: "te" } });
    await pay(ctx, { name: "P1", accountRef: "P1-1" }, rs(30_000));
    await pay(ctx, { name: "P2", accountRef: "P2-2" }, rs(30_000));
    const callId = await answer(ctx, senior(ctx));
    expect(said(ctx, senior(ctx), callId)[1]).toMatchObject({ key: "WARN_ASK", lang: "te-IN" });
    await speak(ctx, callId, "warn-te");
    expect(saidKeys(ctx, senior(ctx), callId).at(-1)).toBe("WARN_SCAM");
    const note = await ctx.prisma.alert.findFirstOrThrow({ where: { type: "WARNING_NOTE", payload: { path: ["source"], equals: "voice" } } });
    expect(note.payload).toMatchObject({ scamLikely: true, categories: ["INVESTMENT"] });
  });

  it("6. NOISE twice → keypad mode → 2 → DECLINED", async () => {
    await setup();
    const { txId, callId } = await decisionCall();
    await speak(ctx, callId, "noise");
    const r = await speak(ctx, callId, "noise");
    expect(r).toMatchObject({ mode: "keypad", turn: { quality: "NOISE" } });
    expect(notes(ctx, neha(ctx), callId)).toEqual(["[noise – asked again]", "[noise – asked again]", "[switched to keypad]"]);
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("DECISION_KEYPAD");
    await press(ctx, callId, "2");
    expect(await payment(txId)).toMatchObject({ status: "DECLINED", decidedBy: "TRUSTED_PERSON" });
  });

  it("7. keypad mode, 15 s without input → safe default; payment never approved", async () => {
    await setup();
    const { txId, callId } = await decisionCall();
    await speak(ctx, callId, "noise");
    await speak(ctx, callId, "noise");
    await ctx.advance(14_000);
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("DECISION_KEYPAD");
    await ctx.advance(1_000);
    expect(notes(ctx, neha(ctx), callId)).toContain("[timeout – declined for safety]");
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("TIMEOUT_TP");
    expect((await ctx.prisma.call.findUniqueOrThrow({ where: { id: callId } })).status).toBe("COMPLETED");
    expect((await payment(txId)).status).toBe("HELD");
    await ctx.advance(60_000);
    expect(await payment(txId)).toMatchObject({ status: "EXPIRED", decidedBy: "TIMEOUT" });
    expect(await ctx.prisma.auditLog.count({ where: { action: "PAYMENT_APPROVED" } })).toBe(0);
  });

  it("8. LOW quality: 'roko' accepted at once; 'manjoor' only read back", async () => {
    await setup();
    const first = await decisionCall();
    await speak(ctx, first.callId, "roko-low");
    expect((await payment(first.txId)).status).toBe("DECLINED");
    await ctx.close();

    await setup();
    const second = await decisionCall();
    const r = await speak(ctx, second.callId, "manjoor-low");
    expect(r.turn).toMatchObject({ quality: "LOW", intent: "APPROVE" });
    expect(saidKeys(ctx, neha(ctx), second.callId).at(-1)).toBe("APPROVE_READBACK");
    expect((await payment(second.txId)).status).toBe("HELD");
  });

  it("9. 'Thank you for watching' is NOISE", async () => {
    await setup();
    const { callId } = await decisionCall();
    await speak(ctx, callId, "watching");
    const person = (await turnsOf(callId)).filter((t) => t.speaker === "PERSON");
    expect(person[0]).toMatchObject({ text: "Thank you for watching", quality: "NOISE", fallbackNote: "[noise – asked again]" });
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("REPROMPT");
  });

  it("10. speech service fails twice → keypad mode with a note", async () => {
    await setup();
    const { callId } = await decisionCall();
    await speak(ctx, callId, "stt-error");
    const r = await speak(ctx, callId, "stt-error");
    expect(r.mode).toBe("keypad");
    expect(notes(ctx, neha(ctx), callId)).toContain("[speech service unavailable – keypad]");
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("DECISION_KEYPAD");
  });

  it("11. trusted person never answers → EXPIRED → STOP_INFORM_TIMEOUT", async () => {
    await setup();
    const p = await pay(ctx, RUBY, rs(60_000));
    const tpCall = ringing(ctx, neha(ctx)).callId;
    await ctx.advance(61_000);
    expect(await ctx.prisma.call.findUniqueOrThrow({ where: { id: tpCall } })).toMatchObject({ status: "FAILED", outcome: "NO_ANSWER" });
    expect(await payment(p.body.transactionId)).toMatchObject({ status: "EXPIRED", decidedBy: "TIMEOUT" });
    const stopCall = await answer(ctx, senior(ctx));
    expect(saidKeys(ctx, senior(ctx), stopCall)).toEqual(["SAFETY", "STOP_INFORM_TIMEOUT"]);
    expect(said(ctx, senior(ctx), stopCall)[1]!.display).toContain("Neha");
  });

  it("12. Neha (hi) speaks Tamil twice → LANG_SWITCH once → yes → Tamil from then on", async () => {
    await setup();
    const { callId } = await decisionCall();
    await speak(ctx, callId, "ta-1");
    await speak(ctx, callId, "ta-2");
    const switchLine = said(ctx, neha(ctx), callId).at(-1)!;
    expect(switchLine).toMatchObject({ key: "LANG_SWITCH", lang: "ta-IN" });
    expect(switchLine.text).toContain("தமிழ்");
    await speak(ctx, callId, "ta-yes");
    expect(said(ctx, neha(ctx), callId).at(-1)).toMatchObject({ key: "DECISION_ASK", lang: "ta-IN" });
    expect((await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: ctx.seed.trustedPersons.neha } })).preferredLanguage).toBe("ta");
    expect(saidKeys(ctx, neha(ctx), callId).filter((k) => k === "LANG_SWITCH")).toHaveLength(1);
    expect(await ctx.prisma.auditLog.count({ where: { action: "VOICE_LANGUAGE_CHANGED" } })).toBe(1);
  });

  it("13. ENROL: misheard 'Nena' → Neha read back; 'no' → keypad choice; trusted person consents", async () => {
    await setup();
    const created = await ctx.api("POST", "/v1/customers", {
      externalRef: "SAH-CUST-0200",
      name: "Kamala Iyer",
      dateOfBirth: "1950-06-01",
      phone: "+919812300001",
      preferredLanguage: "hi",
      contacts: [
        { name: "Neha Iyer", relation: "daughter", phone: "+919812300002" },
        { name: "Ravi Iyer", relation: "son", phone: "+919812300003" },
      ],
    });
    const kamala = { type: "senior" as const, id: created.body.id as string };
    await ctx.api("POST", `/v1/customers/${kamala.id}/enrolment/start`);
    const call = await answer(ctx, kamala);
    expect(saidKeys(ctx, kamala, call)).toEqual(["SAFETY", "ENROL_ASK"]);
    await speak(ctx, call, "nena");
    expect(said(ctx, kamala, call).at(-1)).toMatchObject({ key: "ENROL_READBACK" });
    expect(said(ctx, kamala, call).at(-1)!.display).toContain("Neha");
    await speak(ctx, call, "no-hi");
    expect(saidKeys(ctx, kamala, call).at(-1)).toBe("ENROL_KEYPAD");
    await press(ctx, call, "1");
    expect(said(ctx, kamala, call).at(-1)!.display).toContain("Neha");
    await press(ctx, call, "1");
    expect(saidKeys(ctx, kamala, call).at(-1)).toBe("ENROL_DONE_SENIOR");

    const tp = await ctx.prisma.trustedPerson.findFirstOrThrow({ where: { customerId: kamala.id } });
    expect(tp).toMatchObject({ name: "Neha Iyer", status: "PENDING_CONSENT" });
    const tpPhone = { type: "trusted" as const, id: tp.id };
    const consentCall = await answer(ctx, tpPhone);
    expect(saidKeys(ctx, tpPhone, consentCall)).toEqual(["SAFETY", "TP_CONSENT"]);
    await press(ctx, consentCall, "1");
    expect(saidKeys(ctx, tpPhone, consentCall).at(-1)).toBe("TP_CONSENT_DONE");
    expect((await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: tp.id } })).status).toBe("ACTIVE");
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: kamala.id } })).enrolmentStatus).toBe("ENROLLED");
  });

  it("13b. ENROL: no answer schedules a retry the next day", async () => {
    await setup();
    await ctx.api("POST", `/v1/customers/${ctx.seed.customers.lakshmi}/enrolment/start`);
    await ctx.advance(31_000);
    expect(ctx.queue.pending("enrol-retry")).toHaveLength(1);
    await ctx.advance(24 * 3_600_000);
    const calls = await ctx.prisma.call.count({ where: { customerId: ctx.seed.customers.lakshmi, flow: "ENROL" } });
    expect(calls).toBe(2);
  });

  it("14. TP_REACTIVATE: LOW quality 'haan' → read back; '1' → stop switch OFF", async () => {
    await setup();
    await ctx.api("POST", `/v1/customers/${ctx.seed.customers.suresh}/stop-switch`, { on: true });
    const req = await ctx.api("POST", `/v1/customers/${ctx.seed.customers.suresh}/stop-switch/reactivate-request`);
    expect(req.status).toBe(201);
    const callId = await answer(ctx, neha(ctx), req.body.callId);
    expect(saidKeys(ctx, neha(ctx), callId)).toEqual(["SAFETY", "REACTIVATE_ASK"]);
    await speak(ctx, callId, "haan-low");
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("LOW_READBACK");
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: ctx.seed.customers.suresh } })).stopSwitchOn).toBe(true);
    await press(ctx, callId, "1");
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: ctx.seed.customers.suresh } })).stopSwitchOn).toBe(false);
    expect(saidKeys(ctx, neha(ctx), callId).at(-1)).toBe("REACTIVATE_DONE");
    expect(await ctx.prisma.trustedPersonApproval.count({ where: { usedAt: { not: null } } })).toBe(1);
  });

  it("STOP_LINE: senior says 'stop all payments' → stop switch ON → RECOVER; blocked payment alerts the trusted person", async () => {
    await setup();
    const res = await ctx.api("POST", `/v1/customers/${ctx.seed.customers.suresh}/stop-line`);
    expect(res.status).toBe(201);
    const callId = res.body.callId as string;
    expect(saidKeys(ctx, senior(ctx), callId)).toEqual(["SAFETY", "STOPLINE_ASK"]);
    await typeText(ctx, callId, "stop all payments");
    expect(saidKeys(ctx, senior(ctx), callId)).toEqual(["SAFETY", "STOPLINE_ASK", "STOP_DONE", "RECOVER"]);
    await pay(ctx, { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" }, rs(500));
    const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { type: "PAYMENT_BLOCKED" } });
    expect((alert.payload as { text: string }).text).toContain("₹500");
  });

  it("16. the same fixtures give identical turns and outcomes", async () => {
    const run = async () => {
      await setup();
      const { txId, callId } = await decisionCall();
      await speak(ctx, callId, "noise");
      await speak(ctx, callId, "manjoor");
      await speak(ctx, callId, "haan-manjoor");
      const turns = (await turnsOf(callId)).map((t) => ({
        speaker: t.speaker,
        key: t.key,
        stepKey: t.stepKey,
        text: t.text,
        language: t.language,
        intent: t.intent,
        quality: t.quality,
        fallbackNote: t.fallbackNote,
      }));
      const call = await ctx.prisma.call.findUniqueOrThrow({ where: { id: callId } });
      const status = (await payment(txId)).status;
      await ctx.close();
      return { turns, outcome: call.outcome, status };
    };
    const a = await run();
    expect(a.status).toBe("APPROVED");
    const b = await run();
    expect(b).toEqual(a);
    await setup(); // for afterEach
  });
});

describe("phone WebSocket contract", () => {
  it("delivers incoming_call / say / listen and accepts answer over the socket", async () => {
    await setup();
    const tok = await ctx.api("GET", `/v1/phones/trusted/${ctx.seed.trustedPersons.neha}/token`);
    expect(tok.body.wsPath).toBe(`/ws/phone/trusted/${ctx.seed.trustedPersons.neha}`);
    // A real socket, the way the browser phone connects (Node's built-in WebSocket client).
    const address = await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    const base = address.replace(/^http/, "ws");
    const waitFor = async (cond: () => boolean) => {
      for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    };

    const bad = new WebSocket(`${base}${tok.body.wsPath}?token=wrong`);
    const closed = await new Promise<number>((r) => bad.addEventListener("close", (e) => r(e.code)));
    expect(closed).toBe(4401);

    const ws = new WebSocket(`${base}${tok.body.wsPath}?token=${tok.body.token}`);
    const received: { type: string; callId?: string }[] = [];
    ws.addEventListener("message", (e) => received.push(JSON.parse(String(e.data))));
    await waitFor(() => received.some((m) => m.type === "connected"));
    await pay(ctx, RUBY, rs(60_000));
    await waitFor(() => received.some((m) => m.type === "incoming_call"));
    const incoming = received.find((m) => m.type === "incoming_call")!;
    expect(incoming).toBeDefined();
    ws.send(JSON.stringify({ type: "answer", callId: incoming.callId }));
    await waitFor(() => received.some((m) => m.type === "listen"));
    await ctx.settle();
    const types = received.map((m) => m.type);
    expect(types).toEqual(expect.arrayContaining(["connected", "incoming_call", "call_answered", "say", "listen"]));
    // Someone else's phone cannot act on this call.
    expect(ctx.phones.handleClientMessage("senior", ctx.seed.customers.suresh, { type: "hangup", callId: incoming.callId })).toEqual({ ok: false, error: "unknown call" });
    ws.close();
  });
});

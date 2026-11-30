import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "../src/crypto.js";
import { auditActions, createTestContext, disconnectShared, pay, rs, type TestContext } from "./helpers.js";

const RUBY = { name: "Ruby Hall Clinic", accountRef: "RUBY-HALL-778899" };

let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  expect(ctx.queue.failures).toEqual([]);
  await ctx.close();
});
afterAll(disconnectShared);

async function holdHigh() {
  const res = await pay(ctx, RUBY, rs(60_000));
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ riskLevel: "HIGH", status: "HELD" });
  return res.body.transactionId as string;
}

describe("payment evaluation over the API", () => {
  it("scenario 1 end to end: LOW, MEDIUM (+warning call), HIGH (held)", async () => {
    const A = { name: "Payee A", accountRef: "A-0001" };
    const B = { name: "Payee B", accountRef: "B-0002" };
    const r1 = await pay(ctx, A, rs(40_000));
    expect(r1.body).toMatchObject({ riskLevel: "LOW", status: "COMPLETED" });

    await ctx.advance(2 * 86_400_000);
    const r2 = await pay(ctx, B, rs(45_000));
    expect(r2.body).toMatchObject({ riskLevel: "MEDIUM", status: "COMPLETED" });
    expect(r2.body.reasons).toEqual([{ code: "MULTIPLE_NEW_PAYEES", count: 2, warnCount: 2, windowDays: 7 }]);
    const warningCall = await ctx.prisma.call.findFirst({ where: { transactionId: r2.body.transactionId } });
    expect(warningCall).toMatchObject({ flow: "WARNING", personType: "SENIOR", status: "QUEUED", language: "mr" });
    expect(await ctx.prisma.alert.count({ where: { type: "WARNING_NOTE" } })).toBe(1);

    await ctx.advance(3 * 86_400_000);
    const r3 = await pay(ctx, A, rs(200_000));
    expect(r3.body).toMatchObject({ riskLevel: "HIGH", status: "HELD" });
    expect(r3.body.reasons.map((r: { code: string }) => r.code)).toContain("AMOUNT_OVER_THRESHOLD");
    const decisionCall = await ctx.prisma.call.findFirst({ where: { transactionId: r3.body.transactionId } });
    expect(decisionCall).toMatchObject({ flow: "DECISION", personType: "TRUSTED_PERSON", language: "hi" });
  });

  it("old payee MSEDCL stays LOW; not-enrolled and 45-year-old customers are not checked", async () => {
    const msedcl = await pay(ctx, { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" }, rs(5_000));
    expect(msedcl.body).toMatchObject({ riskLevel: "LOW", status: "COMPLETED" });
    for (const customerRef of ["SAH-CUST-0002", "SAH-CUST-0003"]) {
      const r = await ctx.api("POST", "/v1/payments/evaluate", { customerRef, payee: RUBY, amountPaise: rs(500_000) });
      expect(r.body).toMatchObject({ riskLevel: "LOW", status: "COMPLETED" });
      expect(r.body.reasons[0].code).toBe("NOT_PROTECTED");
    }
  });

  it("stores a risk evaluation with engine version and inputs", async () => {
    const id = await holdHigh();
    const ev = await ctx.prisma.riskEvaluation.findUniqueOrThrow({ where: { transactionId: id } });
    expect(ev.engineVersion).toBe("1.0.0");
    expect(ev.level).toBe("HIGH");
    expect(ev.inputsSnapshot).toMatchObject({ amountPaise: rs(60_000), payee: { isNew: true } });
  });

  it("8. HIGH → HELD; REJECT → DECLINED, webhook sent, STOP_RECOVER_REQUIRED emitted", async () => {
    const id = await holdHigh();
    expect(ctx.webhooks.events()).toEqual(["payment.held"]);
    expect(ctx.events.map((e) => e.name)).toContain("DECISION_REQUIRED");

    const res = await ctx.api("POST", `/v1/payments/${id}/decision`, { decision: "REJECT", method: "VOICE", actorRef: "call-123" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "DECLINED", decidedBy: "TRUSTED_PERSON" });
    expect(ctx.webhooks.events()).toEqual(["payment.held", "payment.declined"]);
    expect(ctx.events).toContainEqual({
      name: "STOP_RECOVER_REQUIRED",
      payload: expect.objectContaining({ transactionId: id, outcome: "DECLINED" }),
    });
    const recoverCall = await ctx.prisma.call.findFirst({ where: { transactionId: id, flow: "STOP_RECOVER" } });
    expect(recoverCall).toMatchObject({ personType: "SENIOR", status: "QUEUED" });
    const payee = await ctx.prisma.payee.findFirstOrThrow({ where: { accountRef: RUBY.accountRef } });
    expect(payee.firstPaidAt).toBeNull();
    expect(await ctx.prisma.alert.count({ where: { type: "DECISION_RESULT" } })).toBe(1);
  });

  it("APPROVE → APPROVED and sets payee.firstPaidAt", async () => {
    const id = await holdHigh();
    const res = await ctx.api("POST", `/v1/payments/${id}/decision`, { decision: "APPROVE", method: "KEYPAD", actorRef: "call-9" });
    expect(res.body).toMatchObject({ status: "APPROVED", decidedBy: "TRUSTED_PERSON" });
    expect(ctx.webhooks.events()).toEqual(["payment.held", "payment.approved"]);
    const payee = await ctx.prisma.payee.findFirstOrThrow({ where: { accountRef: RUBY.accountRef } });
    expect(payee.firstPaidAt?.toISOString()).toBe(ctx.clock.now().toISOString());
    expect(ctx.events.map((e) => e.name)).not.toContain("STOP_RECOVER_REQUIRED");
  });

  it("9. HIGH, clock advanced past 60 s → EXPIRED by TIMEOUT", async () => {
    const id = await holdHigh();
    await ctx.advance(59_000);
    expect((await ctx.api("GET", `/v1/payments/${id}`)).body.status).toBe("HELD");
    await ctx.advance(2_000);
    const res = await ctx.api("GET", `/v1/payments/${id}`);
    expect(res.body).toMatchObject({ status: "EXPIRED", decidedBy: "TIMEOUT" });
    expect(ctx.webhooks.events()).toEqual(["payment.held", "payment.expired"]);
    expect(ctx.events).toContainEqual({ name: "STOP_RECOVER_REQUIRED", payload: expect.objectContaining({ outcome: "EXPIRED" }) });

    // Running the job again is a no-op (idempotent).
    await ctx.deps.queue.send("hold-expiry", { transactionId: id });
    await ctx.settle();
    expect(await auditActions(ctx, id)).toEqual(["PAYMENT_EVALUATED", "PAYMENT_EXPIRED"]);
  });

  it("a decision arriving after the hold ran out is refused and the payment expires", async () => {
    const id = await holdHigh();
    ctx.clock.advance(61_000); // no job run yet
    const res = await ctx.api("POST", `/v1/payments/${id}/decision`, { decision: "APPROVE", method: "VOICE", actorRef: "late" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("HOLD_EXPIRED");
    expect((await ctx.api("GET", `/v1/payments/${id}`)).body.status).toBe("EXPIRED");
  });

  it("10. pause, advance 120 s, resume → still HELD with the original remaining time", async () => {
    const id = await holdHigh();
    await ctx.advance(10_000);
    const paused = await ctx.api("POST", `/v1/payments/${id}/hold/pause`);
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ status: "HELD", holdPaused: true, holdRemainingSeconds: 50, holdExpiresAt: null });

    await ctx.advance(120_000);
    expect((await ctx.api("GET", `/v1/payments/${id}`)).body.status).toBe("HELD");

    const resumed = await ctx.api("POST", `/v1/payments/${id}/hold/resume`);
    expect(resumed.body).toMatchObject({ status: "HELD", holdPaused: false });
    expect(new Date(resumed.body.holdExpiresAt).getTime()).toBe(ctx.clock.now().getTime() + 50_000);

    await ctx.advance(49_000);
    expect((await ctx.api("GET", `/v1/payments/${id}`)).body.status).toBe("HELD");
    await ctx.advance(2_000);
    expect((await ctx.api("GET", `/v1/payments/${id}`)).body).toMatchObject({ status: "EXPIRED", decidedBy: "TIMEOUT" });
    expect(await auditActions(ctx, id)).toEqual(["PAYMENT_EVALUATED", "HOLD_PAUSED", "HOLD_RESUMED", "PAYMENT_EXPIRED"]);
  });

  it("pause twice / resume when not paused → 409", async () => {
    const id = await holdHigh();
    expect((await ctx.api("POST", `/v1/payments/${id}/hold/resume`)).status).toBe(409);
    expect((await ctx.api("POST", `/v1/payments/${id}/hold/pause`)).status).toBe(200);
    expect((await ctx.api("POST", `/v1/payments/${id}/hold/pause`)).body.error.code).toBe("HOLD_ALREADY_PAUSED");
  });

  it("11. approve then approve again → 409, no duplicate state change", async () => {
    const id = await holdHigh();
    const decision = { decision: "APPROVE", method: "VOICE", actorRef: "call-1" };
    expect((await ctx.api("POST", `/v1/payments/${id}/decision`, decision)).status).toBe(200);
    const second = await ctx.api("POST", `/v1/payments/${id}/decision`, decision);
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: { code: "INVALID_TRANSITION", message: expect.any(String) } });
    expect(await auditActions(ctx, id)).toEqual(["PAYMENT_EVALUATED", "PAYMENT_APPROVED"]);
    expect(ctx.webhooks.events()).toEqual(["payment.held", "payment.approved"]);
  });

  it("12. same Idempotency-Key twice → one transaction, replayed response", async () => {
    const first = await pay(ctx, RUBY, rs(60_000), "idem-key-1");
    const second = await pay(ctx, RUBY, rs(60_000), "idem-key-1");
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(await ctx.prisma.transaction.count()).toBe(1);
    expect(ctx.webhooks.events()).toEqual(["payment.held"]);

    const different = await pay(ctx, RUBY, rs(70_000), "idem-key-1");
    expect(different.status).toBe(422);
    expect(different.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("writes without Idempotency-Key are rejected", async () => {
    const res = await ctx.api("POST", "/v1/payments/evaluate", { customerRef: "SAH-CUST-0001", payee: RUBY, amountPaise: 100 }, { idempotencyKey: null });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("15. audit rows exist for every state change; webhook signatures verify", async () => {
    const id = await holdHigh();
    await ctx.api("POST", `/v1/payments/${id}/decision`, { decision: "REJECT", method: "API", actorRef: "ops" });
    const entries = (await ctx.api("GET", `/v1/audit?entityId=${id}`)).body.entries;
    expect(entries.map((e: { action: string }) => e.action)).toEqual(["PAYMENT_EVALUATED", "PAYMENT_DECLINED"]);
    expect(entries[1]).toMatchObject({ before: { status: "HELD" }, after: { status: "DECLINED", method: "API", actorRef: "ops" } });

    const secret = ctx.seed.webhookSecret;
    expect(ctx.webhooks.received).toHaveLength(2);
    for (const w of ctx.webhooks.received) {
      const sig = w.headers["x-saavdhan-signature"] ?? "";
      expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
      expect(verifyWebhookSignature(w.body, secret, sig)).toBe(true);
      expect(verifyWebhookSignature(`${w.body} `, secret, sig)).toBe(false);
      expect(w.body).not.toMatch(/\+91\d{10}/);
    }
    expect(ctx.webhooks.received[1]?.payload).toMatchObject({
      type: "payment.declined",
      data: { transactionId: id, customerRef: "SAH-CUST-0001", status: "DECLINED", amountPaise: rs(60_000) },
    });
  });

  it("webhooks retry with exponential backoff, up to 5 attempts", async () => {
    ctx.webhooks.failNext = 3;
    const id = await holdHigh(); // attempt 1 fails
    const delivery = await ctx.prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(ctx.queue.pending("webhook-delivery")[0]?.runAt.getTime()).toBe(ctx.clock.now().getTime() + 1_000);
    await ctx.advance(1_000); // attempt 2 fails, next in 2 s
    await ctx.advance(2_000); // attempt 3 fails, next in 4 s
    await ctx.advance(4_000); // attempt 4 succeeds
    expect(await ctx.prisma.webhookDelivery.findFirstOrThrow()).toMatchObject({ status: "DELIVERED", attempts: 4 });
    expect(ctx.webhooks.received.map((w) => w.payload.data.transactionId)).toEqual([id]);

    ctx.webhooks.failNext = 100;
    await ctx.api("POST", `/v1/payments/${id}/decision`, { decision: "REJECT", method: "VOICE", actorRef: "x" });
    for (const ms of [1_000, 2_000, 4_000, 8_000, 16_000]) await ctx.advance(ms);
    const failed = await ctx.prisma.webhookDelivery.findFirstOrThrow({ where: { event: "payment.declined" } });
    expect(failed).toMatchObject({ status: "FAILED", attempts: 5 });
    expect(ctx.queue.pending("webhook-delivery")).toEqual([]);
  });

  it("errors have a consistent shape and never leak internals", async () => {
    const bad = await ctx.api("POST", "/v1/payments/evaluate", { customerRef: "SAH-CUST-0001", payee: RUBY, amountPaise: 12.5 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(bad.body)).not.toMatch(/stack|prisma|12\.5/i);

    const unknown = await ctx.api("GET", "/v1/payments/does-not-exist");
    expect(unknown).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND" } } });

    const noKey = await ctx.api("GET", "/v1/settings", undefined, { apiKey: null });
    expect(noKey).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
    const wrongKey = await ctx.api("GET", "/v1/settings", undefined, { apiKey: "sk_wrong" });
    expect(wrongKey.status).toBe(401);

    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/payments/evaluate",
      headers: { "x-api-key": ctx.seed.apiKey, "idempotency-key": "k", "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: { code: "BAD_REQUEST", message: "Malformed request" } });
  });
});

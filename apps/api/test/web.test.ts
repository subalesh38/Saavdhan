import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { TestClock } from "@saavdhan/core";
import { buildApp } from "../src/app.js";
import { loadEnv } from "../src/config.js";
import { signSession } from "../src/http/session.js";
import { InMemoryJobQueue } from "../src/jobs/queue.js";
import { seed, truncateAll } from "../src/seed-data.js";
import {
  answer,
  createTestContext,
  disconnectShared,
  neha,
  pay,
  phoneEvents,
  ringing,
  rs,
  said,
  saidKeys,
  senior,
  typeText,
  type TestContext,
} from "./helpers.js";

const RUBY = { name: "Ruby Hall Clinic", accountRef: "RUBY-1" };
let ctx: TestContext;
afterEach(async () => {
  await ctx?.close();
});
afterAll(disconnectShared);

async function login(c: TestContext, passphrase = "test-passphrase") {
  return c.app.inject({ method: "POST", url: "/auth/login", payload: { email: "officer@sahyadri.test", passphrase } });
}

describe("officer sign-in", () => {
  it("issues a session that works on the bank API, and rejects bad or expired sessions", async () => {
    ctx = await createTestContext();
    expect((await login(ctx, "wrong")).statusCode).toBe(401);
    const res = await login(ctx);
    expect(res.statusCode).toBe(200);
    const { token, bank } = res.json();
    expect(bank.callerId).toBe("Sahyadri Bank (Official) 1600-000-111");
    const ok = await ctx.api("GET", "/v1/customers", undefined, { apiKey: null, headers: { authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
    expect(ok.body.customers.map((c: { name: string }) => c.name)).toEqual(["Suresh Kulkarni", "Lakshmi Iyer", "Arjun Reddy"]);
    const tampered = await ctx.api("GET", "/v1/customers", undefined, { apiKey: null, headers: { authorization: `Bearer ${token}x` } });
    expect(tampered.status).toBe(401);
    // Advancing the simulated bank clock does not sign the officer out…
    ctx.clock.advance(30 * 86_400_000);
    expect((await ctx.api("GET", "/v1/customers", undefined, { apiKey: null, headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    // …but an expired session (real time) is rejected.
    const old = signSession({ email: "officer@sahyadri.test", exp: Date.now() - 1_000 }, ctx.env.ENCRYPTION_KEY);
    const expired = await ctx.api("GET", "/v1/customers", undefined, { apiKey: null, headers: { authorization: `Bearer ${old}` } });
    expect(expired.status).toBe(401);
    // A session for an unknown officer is rejected too.
    const stranger = signSession({ email: "nobody@example.test", exp: Date.now() + 60_000 }, ctx.env.ENCRYPTION_KEY);
    expect((await ctx.api("GET", "/v1/customers", undefined, { apiKey: null, headers: { authorization: `Bearer ${stranger}` } })).status).toBe(401);
  });
});

describe("officer sign-in rate limit", () => {
  it("allows 10 attempts a minute, then answers 429", async () => {
    ctx = await createTestContext();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await login(ctx, "wrong")).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("web app endpoints", () => {
  it("customers, payees, payments with plain-English reasons, calls and dashboard metrics", async () => {
    ctx = await createTestContext();
    const customers = (await ctx.api("GET", "/v1/customers")).body.customers;
    expect(customers[0]).toMatchObject({ name: "Suresh Kulkarni", ageYears: 71, enrolmentStatus: "ENROLLED", trustedPerson: { name: "Neha Kulkarni" } });
    expect(customers[2]).toMatchObject({ name: "Arjun Reddy", ageYears: 45 });
    const payees = (await ctx.api("GET", `/v1/customers/${ctx.seed.customers.suresh}/payees`)).body.payees;
    expect(payees.map((p: { name: string }) => p.name)).toEqual(["MSEDCL Electricity", "City Pharmacy"]);

    const held = await pay(ctx, RUBY, rs(60_000));
    await answer(ctx, neha(ctx));
    await typeText(ctx, ringing(ctx, neha(ctx)).callId, "roko");
    await pay(ctx, { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" }, rs(1_000));

    const payments = (await ctx.api("GET", "/v1/payments")).body.payments;
    expect(payments[1]).toMatchObject({ transactionId: held.body.transactionId, status: "DECLINED", riskLevel: "HIGH" });
    expect(payments[1].reasonTexts[0]).toContain("₹60,000 is at or above the trusted-person limit of ₹50,000");
    const calls = (await ctx.api("GET", "/v1/calls")).body.calls;
    expect(calls.find((c: { flow: string }) => c.flow === "DECISION")).toMatchObject({ personName: "Neha Kulkarni", status: "COMPLETED", outcome: "REJECTED" });

    const m = (await ctx.api("GET", "/v1/dashboard/metrics")).body;
    expect(m).toMatchObject({
      enrolledSeniors: 1,
      enrolmentConversionPct: 100,
      trustedPersonCalls: 1,
      paymentsStoppedCount: 1,
      paymentsStoppedPaise: rs(60_000),
      heldApproved: 0,
      expiredHolds: 0,
    });
    expect(m.avgTrustedPersonResponseSec).toBe(0);
  });

  it("M7: every call shows the official caller ID", async () => {
    ctx = await createTestContext();
    await pay(ctx, RUBY, rs(60_000));
    expect(ringing(ctx, neha(ctx))).toMatchObject({ flow: "DECISION" });
    const incoming = phoneEvents(ctx, neha(ctx)).find((e) => e.type === "incoming_call") as { from: string };
    expect(incoming.from).toBe("Sahyadri Bank (Official) 1600-000-111");
  });

  it("changes a person's language (audited) and the next call uses it", async () => {
    ctx = await createTestContext();
    const r = await ctx.api("PUT", `/v1/trusted-persons/${ctx.seed.trustedPersons.neha}/language`, { preferredLanguage: "te" });
    expect(r.status).toBe(200);
    expect((await ctx.api("PUT", `/v1/customers/${ctx.seed.customers.suresh}/language`, { preferredLanguage: "xx" })).status).toBe(400);
    await pay(ctx, RUBY, rs(60_000));
    const callId = await answer(ctx, neha(ctx));
    expect(said(ctx, neha(ctx), callId)[1]).toMatchObject({ key: "DECISION_ASK", lang: "te-IN" });
    expect(await ctx.prisma.auditLog.count({ where: { action: "LANGUAGE_CHANGED" } })).toBe(1);
  });

  it("voice settings are per bank, validated, audited and used by the next call", async () => {
    ctx = await createTestContext();
    expect((await ctx.api("GET", "/v1/voice-settings")).body).toMatchObject({ ringTimeoutMs: 30_000, keypadTimeoutMs: 15_000 });
    expect((await ctx.api("PUT", "/v1/voice-settings", { ringTimeoutMs: 1_000 })).status).toBe(400);
    expect((await ctx.api("PUT", "/v1/voice-settings", { sttMaxBytes: 25 * 1024 * 1024 })).status).toBe(400);
    expect((await ctx.api("PUT", "/v1/voice-settings", { ringTimeoutMs: 20_000 })).body.ringTimeoutMs).toBe(20_000);
    await pay(ctx, RUBY, rs(60_000));
    const callId = ringing(ctx, neha(ctx)).callId;
    await ctx.advance(20_000);
    expect(await ctx.prisma.call.findUniqueOrThrow({ where: { id: callId } })).toMatchObject({ status: "FAILED", outcome: "NO_ANSWER" });
    expect(await ctx.prisma.auditLog.count({ where: { action: "VOICE_SETTINGS_UPDATED" } })).toBe(1);
  });

  it("M6: senior sends the recovery list to the trusted person by saying her name", async () => {
    ctx = await createTestContext();
    await pay(ctx, { name: "Payee A", accountRef: "A-1" }, rs(40_000));
    const held = await pay(ctx, RUBY, rs(60_000));
    await answer(ctx, neha(ctx));
    await typeText(ctx, ringing(ctx, neha(ctx)).callId, "roko");
    expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body.status).toBe("DECLINED");
    const stop = await answer(ctx, senior(ctx));
    await typeText(ctx, stop, "nako");
    expect(saidKeys(ctx, senior(ctx), stop).slice(-2)).toEqual(["STOP_NOT_NOW", "RECOVER"]);
    await typeText(ctx, stop, "Neha");
    expect(saidKeys(ctx, senior(ctx), stop).at(-1)).toBe("RECOVER_SENT");
    const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { type: "RECOVERY_LIST" } });
    expect(alert.payload).toMatchObject({ items: [{ amountPaise: rs(40_000), payee: "Payee A" }] });
    expect((alert.payload as { text: string }).text).toContain("₹40,000");
    expect(phoneEvents(ctx, neha(ctx)).some((e) => e.type === "alert" && e.alertType === "RECOVERY_LIST")).toBe(true);
  });
});

describe("resilience", () => {
  it("a phone that reconnects gets the live call replayed", async () => {
    ctx = await createTestContext();
    await pay(ctx, RUBY, rs(60_000));
    const callId = await answer(ctx, neha(ctx));
    const got: { type: string; replay?: boolean }[] = [];
    ctx.phones.connect("trusted", ctx.seed.trustedPersons.neha, { send: (d) => got.push(JSON.parse(d)) });
    expect(got.map((e) => e.type)).toEqual(["incoming_call", "call_answered", "listen"]);
    expect(got.every((e) => e.replay === true)).toBe(true);
    expect((got[0] as unknown as { callId: string }).callId).toBe(callId);
  });

  it("after a restart, orphaned calls are closed and paused holds resume (then expire = decline)", async () => {
    ctx = await createTestContext();
    const held = await pay(ctx, RUBY, rs(60_000));
    const callId = await answer(ctx, neha(ctx));
    await typeText(ctx, callId, "baat karao");
    expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body.holdPaused).toBe(true);
    // Simulate a new process: same database, fresh voice service.
    const r = await ctx.voice.recoverAfterRestart();
    expect(r.resumedHolds).toBe(1);
    expect(r.orphanedCalls).toBeGreaterThanOrEqual(2);
    expect((await ctx.prisma.call.findUniqueOrThrow({ where: { id: callId } })).outcome).toBe("SERVER_RESTART");
    expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body.holdPaused).toBe(false);
    await ctx.voice.resetAll();
    await ctx.advance(61_000);
    expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body.status).toBe("EXPIRED");
  });
});

describe("hardening", () => {
  it("security headers and CORS limited to the web origin", async () => {
    ctx = await createTestContext();
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeDefined();
    const ok = await ctx.app.inject({ method: "OPTIONS", url: "/v1/customers", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const bad = await ctx.app.inject({ method: "OPTIONS", url: "/v1/customers", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
    expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("audio uploads: audio/webm only, max 2 MB", async () => {
    ctx = await createTestContext();
    await pay(ctx, RUBY, rs(60_000));
    const callId = await answer(ctx, neha(ctx));
    const upload = (type: string, size: number) => {
      const b = "----x";
      const body = Buffer.concat([
        Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="a"\r\nContent-Type: ${type}\r\n\r\n`),
        Buffer.alloc(size, 1),
        Buffer.from(`\r\n--${b}--\r\n`),
      ]);
      return ctx.app.inject({ method: "POST", url: `/v1/calls/${callId}/turns/audio`, headers: { "content-type": `multipart/form-data; boundary=${b}`, "x-api-key": ctx.seed.apiKey }, payload: body });
    };
    expect((await upload("audio/wav", 100)).statusCode).toBe(415);
    expect((await upload("audio/webm", 2 * 1024 * 1024 + 10)).statusCode).toBe(413);
    expect((await upload("audio/webm;codecs=opus", 100)).statusCode).toBe(200);
  });

  it("production mode: dev endpoints are 404 and the noise header is ignored", async () => {
    const base = loadEnv();
    const env = loadEnv({ NODE_ENV: "production", LOG_LEVEL: "silent", DATABASE_URL: base.TEST_DATABASE_URL!, OPENAI_API_KEY: "" });
    const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
    const clock = new TestClock();
    const { app, deps, phones } = await buildApp({ env, prisma, clock, queue: new InMemoryJobQueue(clock) });
    try {
      await app.ready();
      await truncateAll(prisma);
      const s = await seed(prisma, deps.cipher, clock, { apiKey: "sk_prod_test" });
      for (const [method, url] of [["POST", "/dev/reset"], ["GET", "/dev/scenarios"], ["POST", "/dev/scenarios/S1/load"], ["POST", "/dev/clock/advance"]] as const) {
        expect((await app.inject({ method, url, payload: method === "POST" ? {} : undefined })).statusCode, url).toBe(404);
      }
      const headers = { "x-api-key": "sk_prod_test", "idempotency-key": "p1" };
      await app.inject({ method: "POST", url: "/v1/payments/evaluate", headers, payload: { customerRef: "SAH-CUST-0001", payee: RUBY, amountPaise: rs(60_000) } });
      await app.voice.idle();
      const incoming = phones.history.find((h) => h.event.type === "incoming_call")!.event as { callId: string };
      phones.handleClientMessage("trusted", s.trustedPersons.neha, { type: "answer", callId: incoming.callId });
      await app.voice.idle();
      const res = await app.inject({ method: "POST", url: `/v1/calls/${incoming.callId}/turns/text`, headers: { "x-api-key": "sk_prod_test", "x-simulate-noise": "1" }, payload: { text: "roko" } });
      expect(res.json().turn).toMatchObject({ quality: "OK", intent: "REJECT" });
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });
});

describe("scenarios S1–S10 (autoplay through the real voice layer)", () => {
  async function autoplay(id: string) {
    ctx = await createTestContext({ devRoutes: true });
    const r = await ctx.api("POST", `/dev/scenarios/${id}/autoplay?pauseMs=0`);
    expect(r.status).toBe(200);
    for (let i = 0; i < 400; i++) {
      const st = (await ctx.api("GET", "/dev/scenarios/status")).body;
      if (!st.running) {
        expect(st.error).toBeNull();
        expect(st.steps.every((s: { state: string }) => s.state === "done")).toBe(true);
        return r.body as { focusCustomerId: string };
      }
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error("autoplay did not finish");
  }
  const payments = async () => ((await ctx.api("GET", "/v1/payments")).body.payments as { status: string; riskLevel: string; amountPaise: number; reasons: { code: string }[] }[]).reverse();
  const customer = (ref: string) => ctx.prisma.customer.findFirstOrThrow({ where: { externalRef: ref } });
  const voiceAlert = () => ctx.prisma.alert.findFirst({ where: { type: "WARNING_NOTE", payload: { path: ["source"], equals: "voice" } } });

  it("S1 full scam story", async () => {
    await autoplay("S1");
    const p = await payments();
    expect(p.map((x) => [x.amountPaise, x.riskLevel, x.status])).toEqual([
      [rs(40_000), "LOW", "COMPLETED"],
      [rs(45_000), "MEDIUM", "COMPLETED"],
      [rs(200_000), "HIGH", "DECLINED"],
    ]);
    expect((await customer("SAH-CUST-0001")).stopSwitchOn).toBe(true);
    expect((await customer("SAH-CUST-0001")).enrolmentStatus).toBe("ENROLLED");
    expect((await voiceAlert())?.payload).toMatchObject({ scamLikely: true });
    const recover = (await ctx.prisma.callTurn.findMany({ where: { key: "RECOVER" } }))[0]!;
    expect(recover.text).toContain("₹40,000");
    expect(recover.text).toContain("₹45,000");
  });

  it("S2 hospital approved", async () => {
    await autoplay("S2");
    expect((await payments()).map((x) => x.status)).toEqual(["APPROVED"]);
  });

  it("S3 split payments LOW, MEDIUM, HIGH", async () => {
    await autoplay("S3");
    expect((await payments()).map((x) => x.riskLevel)).toEqual(["LOW", "MEDIUM", "HIGH"]);
  });

  it("S4 noise → keypad 2 → declined", async () => {
    await autoplay("S4");
    expect((await payments()).map((x) => x.status)).toEqual(["DECLINED"]);
    expect(await ctx.prisma.callTurn.count({ where: { text: "[switched to keypad]" } })).toBe(1);
  });

  it("S5 no answer → expired → timeout version", async () => {
    await autoplay("S5");
    expect((await payments()).map((x) => x.status)).toEqual(["EXPIRED"]);
    expect(await ctx.prisma.callTurn.count({ where: { key: "STOP_INFORM_TIMEOUT" } })).toBe(1);
  });

  it("S6 Tamil reject", async () => {
    await autoplay("S6");
    expect((await payments()).map((x) => x.status)).toEqual(["DECLINED"]);
    expect(await ctx.prisma.callTurn.count({ where: { key: "DECISION_ASK", language: "ta" } })).toBe(1);
  });

  it("S7 Telugu scam alert", async () => {
    await autoplay("S7");
    expect((await voiceAlert())?.payload).toMatchObject({ scamLikely: true });
    expect(await ctx.prisma.callTurn.count({ where: { key: "WARN_ASK", language: "te" } })).toBe(1);
  });

  it("S8 stop line, blocked, turn-on, completed", async () => {
    await autoplay("S8");
    expect((await payments()).map((x) => x.status)).toEqual(["BLOCKED", "COMPLETED"]);
    expect((await customer("SAH-CUST-0001")).stopSwitchOn).toBe(false);
  });

  it("S9 not protected", async () => {
    await autoplay("S9");
    const p = await payments();
    expect(p.map((x) => [x.riskLevel, x.status, x.reasons[0]?.code])).toEqual([["LOW", "COMPLETED", "NOT_PROTECTED"]]);
  });

  it("S10 trusted-person change after 24 h", async () => {
    await autoplay("S10");
    const tps = await ctx.prisma.trustedPerson.findMany({ orderBy: { createdAt: "asc" } });
    expect(tps.map((t) => [t.name, t.status])).toEqual([
      ["Neha Kulkarni", "REVOKED"],
      ["Rahul Kulkarni", "ACTIVE"],
    ]);
  });

  it("load sets the start state without playing (S1: Suresh not enrolled)", async () => {
    ctx = await createTestContext({ devRoutes: true });
    const r = await ctx.api("POST", "/dev/scenarios/S1/load");
    expect(r.body.steps.length).toBeGreaterThan(10);
    expect((await customer("SAH-CUST-0001")).enrolmentStatus).toBe("NOT_ENROLLED");
    expect(await ctx.prisma.transaction.count()).toBe(0);
  });
});

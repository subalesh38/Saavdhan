import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditActions, createTestContext, disconnectShared, pay, rs, type TestContext } from "./helpers.js";

const HOUR = 3_600_000;
let ctx: TestContext;
beforeEach(async () => {
  ctx = await createTestContext();
});
afterEach(async () => {
  expect(ctx.queue.failures).toEqual([]);
  await ctx.close();
});
afterAll(disconnectShared);

const suresh = () => ctx.seed.customers.suresh;
const neha = () => ctx.seed.trustedPersons.neha;

async function approval(tpId: string, decision: "APPROVE" | "REJECT" = "APPROVE") {
  const res = await ctx.api("POST", `/v1/trusted-persons/${tpId}/approvals`, {
    purpose: "STOP_SWITCH_OFF",
    decision,
    method: "VOICE",
    actorRef: "call-abc",
  });
  expect(res.status).toBe(201);
  return res.body.approvalId as string;
}

describe("customers and enrolment", () => {
  it("creates a customer with encrypted phones and enrols via start + complete", async () => {
    const created = await ctx.api("POST", "/v1/customers", {
      externalRef: "SAH-CUST-0100",
      name: "Kamala Devi",
      dateOfBirth: "1952-04-10",
      phone: "+919812345678",
      preferredLanguage: "hi",
      contacts: [{ name: "Ravi", relation: "son", phone: "+919812340000" }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ phoneMasked: "+91******5678", enrolmentStatus: "NOT_ENROLLED" });
    expect(JSON.stringify(created.body)).not.toContain("9812345678");

    const row = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.phoneEncrypted).not.toContain("9812345678");
    expect(ctx.deps.cipher.decrypt(row.phoneEncrypted)).toBe("+919812345678");

    const dup = await ctx.api("POST", "/v1/customers", { ...{ externalRef: "SAH-CUST-0100", name: "X", dateOfBirth: "1950-01-01", phone: "+919800000099", preferredLanguage: "en" } });
    expect(dup.status).toBe(409);

    const start = await ctx.api("POST", `/v1/customers/${created.body.id}/enrolment/start`);
    expect(start.body).toEqual({ customerId: created.body.id, enrolmentStatus: "PENDING" });
    expect(await ctx.prisma.call.findFirst({ where: { customerId: created.body.id, flow: "ENROL" } })).toMatchObject({ status: "QUEUED", language: "hi" });

    const done = await ctx.api("POST", `/v1/customers/${created.body.id}/enrolment/complete`, { accepted: true, method: "VOICE" });
    expect(done.body.enrolmentStatus).toBe("ENROLLED");
    expect(await ctx.prisma.consentRecord.count({ where: { subjectId: created.body.id, accepted: true } })).toBe(1);
    expect(await auditActions(ctx, created.body.id)).toEqual(["CUSTOMER_CREATED", "ENROLMENT_STARTED", "ENROLMENT_ENROLLED"]);
  });

  it("nominates a first trusted person who becomes ACTIVE on consent", async () => {
    const created = await ctx.api("POST", "/v1/customers", {
      externalRef: "SAH-CUST-0101",
      name: "Gopal Rao",
      dateOfBirth: "1949-12-01",
      phone: "+919812345600",
      preferredLanguage: "te",
      contacts: [{ name: "Sita", relation: "daughter", phone: "+919812345601" }],
    });
    const contactId = created.body.contacts[0].id;
    const tp = await ctx.api("POST", `/v1/customers/${created.body.id}/trusted-person`, { contactId });
    expect(tp.status).toBe(201);
    expect(tp.body).toMatchObject({ status: "PENDING_CONSENT", preferredLanguage: "te" });
    const consent = await ctx.api("POST", `/v1/trusted-persons/${tp.body.id}/consent`, { accepted: true, method: "KEYPAD" });
    expect(consent.body).toMatchObject({ status: "ACTIVE" });
    const again = await ctx.api("POST", `/v1/customers/${created.body.id}/trusted-person`, { contactId });
    expect(again.body.error.code).toBe("TRUSTED_PERSON_EXISTS");
  });

  it("recovery summary lists payments to new payees and fixed guidance", async () => {
    await pay(ctx, { name: "Payee A", accountRef: "A-000111" }, rs(40_000));
    await pay(ctx, { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" }, rs(5_000));
    const res = await ctx.api("GET", `/v1/customers/${suresh()}/recovery-summary`);
    expect(res.body).toMatchObject({
      windowDays: 30,
      totalPaise: rs(40_000),
      guidance: { helpline: "1930", portal: "https://cybercrime.gov.in" },
    });
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({ payeeName: "Payee A", accountRefMasked: "****0111", status: "COMPLETED" });
    expect(res.body.payments[0].createdAtIst).toMatch(/IST$/);
  });

  it("settings are validated and audited", async () => {
    expect((await ctx.api("GET", "/v1/settings")).body).toMatchObject({ tpThresholdPaise: 5_000_000, tpResponseSeconds: 60 });
    expect((await ctx.api("PUT", "/v1/settings", { tpResponseSeconds: 20 })).status).toBe(400);
    const ok = await ctx.api("PUT", "/v1/settings", { tpResponseSeconds: 120, tpThresholdPaise: rs(25_000) });
    expect(ok.body).toMatchObject({ tpResponseSeconds: 120, tpThresholdPaise: rs(25_000) });
    // New threshold is used by the engine.
    const r = await pay(ctx, { name: "N", accountRef: "N-1" }, rs(30_000));
    expect(r.body).toMatchObject({ riskLevel: "HIGH" });
    expect(new Date(r.body.holdExpiresAt).getTime() - ctx.clock.now().getTime()).toBe(120_000);
  });
});

describe("stop switch", () => {
  it("ON blocks every payment and declines held ones", async () => {
    const held = await pay(ctx, { name: "Ruby Hall Clinic", accountRef: "RUBY-1" }, rs(60_000));
    const on = await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: true });
    expect(on.body).toMatchObject({ stopSwitchOn: true, changed: true, declinedHeldPayments: 1 });
    expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body).toMatchObject({ status: "DECLINED", decidedBy: "SYSTEM" });

    const blocked = await pay(ctx, { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" }, 100);
    expect(blocked.body).toMatchObject({ riskLevel: "BLOCKED", status: "BLOCKED", reasons: [{ code: "STOP_SWITCH_ON" }] });
    expect(ctx.webhooks.events()).toContain("stopswitch.changed");
    expect(ctx.events.map((e) => e.name)).toContain("BLOCKED_BY_STOP_SWITCH");
  });

  it("13. turning OFF without trusted-person approval → 403", async () => {
    await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: true });
    const res = await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("TRUSTED_PERSON_APPROVAL_REQUIRED");

    const rejected = await approval(neha(), "REJECT");
    expect((await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false, trustedPersonApprovalRef: rejected })).status).toBe(403);
    expect((await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false, trustedPersonApprovalRef: "made-up" })).status).toBe(403);

    const stale = await approval(neha());
    ctx.clock.advance(16 * 60_000);
    expect((await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false, trustedPersonApprovalRef: stale })).status).toBe(403);

    const good = await approval(neha());
    const off = await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false, trustedPersonApprovalRef: good });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ stopSwitchOn: false, changed: true });

    // Single use.
    await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: true });
    expect((await ctx.api("POST", `/v1/customers/${suresh()}/stop-switch`, { on: false, trustedPersonApprovalRef: good })).status).toBe(403);
    expect(await auditActions(ctx, suresh())).toEqual(["STOP_SWITCH_ON", "STOP_SWITCH_OFF", "STOP_SWITCH_ON"]);
  });
});

describe("trusted-person change", () => {
  it("14. change takes effect only after the 24 h cooling period; old TP stays active and is alerted", async () => {
    const res = await ctx.api("POST", `/v1/customers/${suresh()}/trusted-person/change`, { contactId: ctx.seed.contacts.rahul });
    expect(res.status).toBe(202);
    const { changeId, newTrustedPerson } = res.body;
    expect(new Date(res.body.effectiveAt).getTime() - ctx.clock.now().getTime()).toBe(24 * HOUR);

    const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { trustedPersonId: neha(), type: "TRUSTED_PERSON_CHANGE" } });
    expect(alert.payload).toMatchObject({ changeId });
    expect((await ctx.api("POST", `/v1/customers/${suresh()}/trusted-person/change`, { contactId: ctx.seed.contacts.rahul })).body.error.code).toBe("CHANGE_PENDING");

    const consent = await ctx.api("POST", `/v1/trusted-persons/${newTrustedPerson.id}/consent`, { accepted: true, method: "VOICE" });
    expect(consent.body.status).toBe("PENDING_CONSENT");

    await ctx.advance(23 * HOUR);
    let tps = await ctx.prisma.trustedPerson.findMany({ where: { customerId: suresh() } });
    expect(tps.find((t) => t.id === neha())?.status).toBe("ACTIVE");
    expect(tps.find((t) => t.id === newTrustedPerson.id)?.status).toBe("PENDING_CONSENT");

    // While cooling, Neha is still the one who decides.
    const held = await pay(ctx, { name: "Ruby Hall Clinic", accountRef: "RUBY-2" }, rs(60_000));
    const call = await ctx.prisma.call.findFirstOrThrow({ where: { transactionId: held.body.transactionId, flow: "DECISION" } });
    expect(call.trustedPersonId).toBe(neha());

    await ctx.advance(1 * HOUR);
    tps = await ctx.prisma.trustedPerson.findMany({ where: { customerId: suresh() } });
    expect(tps.find((t) => t.id === neha())?.status).toBe("REVOKED");
    expect(tps.find((t) => t.id === newTrustedPerson.id)).toMatchObject({ status: "ACTIVE", relation: "son" });
    expect(await ctx.prisma.trustedPersonChange.findUniqueOrThrow({ where: { id: changeId } })).toMatchObject({ status: "APPLIED" });
    expect(ctx.events.map((e) => e.name)).toContain("TRUSTED_PERSON_CHANGED");
    expect(await auditActions(ctx, changeId)).toEqual(["TRUSTED_PERSON_CHANGE_REQUESTED", "TRUSTED_PERSON_CHANGE_APPLIED"]);
  });

  it("change waits for the new trusted person's consent even after cooling; refusal cancels it", async () => {
    const res = await ctx.api("POST", `/v1/customers/${suresh()}/trusted-person/change`, { contactId: ctx.seed.contacts.rahul });
    await ctx.advance(25 * HOUR);
    expect((await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: neha() } })).status).toBe("ACTIVE");

    await ctx.api("POST", `/v1/trusted-persons/${res.body.newTrustedPerson.id}/consent`, { accepted: false, method: "VOICE" });
    expect(await ctx.prisma.trustedPersonChange.findUniqueOrThrow({ where: { id: res.body.changeId } })).toMatchObject({ status: "CANCELLED" });
    expect((await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: neha() } })).status).toBe("ACTIVE");
  });

  it("consent arriving after the cooling period applies the change immediately", async () => {
    const res = await ctx.api("POST", `/v1/customers/${suresh()}/trusted-person/change`, { contactId: ctx.seed.contacts.rahul });
    await ctx.advance(30 * HOUR);
    const consent = await ctx.api("POST", `/v1/trusted-persons/${res.body.newTrustedPerson.id}/consent`, { accepted: true, method: "VOICE" });
    expect(consent.body.status).toBe("ACTIVE");
    expect((await ctx.prisma.trustedPerson.findUniqueOrThrow({ where: { id: neha() } })).status).toBe("REVOKED");
  });
});

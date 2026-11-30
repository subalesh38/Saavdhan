import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  assignTrustedPersonRequest,
  consentRequest,
  createCustomerRequest,
  decisionRequest,
  evaluatePaymentRequest,
  idParamSchema,
  languageUpdateRequest,
  listQuery,
  updateVoiceSettingsRequest,
  stopSwitchRequest,
  trustedPersonApprovalRequest,
  updateSettingsRequest,
} from "@saavdhan/shared";
import { formatIst } from "@saavdhan/core";
import { notFound } from "../errors.js";
import { authenticateBank, requireBank } from "../http/auth.js";
import { bankConnection, listTraffic, listWebhookDeliveries, recordTraffic, rotateApiKey, rotateWebhookSecret, setWebhook } from "../services/bank.js";
import { getCallView } from "../services/calls.js";
import {
  dashboardMetrics,
  listAlerts,
  listCalls,
  listCustomers,
  listPayees,
  listPayments,
  setCustomerLanguage,
  setTrustedPersonLanguage,
  updateVoiceSettings,
  voiceDto,
  voiceSettingsFor,
} from "../services/web.js";
import { idempotencyKeyOf, idempotencyOnSend, idempotencyPreHandler } from "../http/idempotency.js";
import { listAudit } from "../services/audit.js";
import {
  completeEnrolment,
  createCustomer,
  getCustomerView,
  recoverySummary,
  startEnrolment,
} from "../services/customers.js";
import { decide, evaluate, getPayment, pauseHold, resumeHold } from "../services/payments.js";
import { getSettings, updateSettings } from "../services/settings.js";
import { setStopSwitch } from "../services/stop-switch.js";
import { assignTrustedPerson, createApproval, recordConsent, requestChange } from "../services/trusted-persons.js";

/** Webhook URL: https (or http://localhost for local testing), or null to switch webhooks off. */
const webhookRequest = z
  .object({
    url: z
      .string()
      .url()
      .max(500)
      .refine((u) => u.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(u), "Webhook URL must use https (http only for localhost)")
      .nullable(),
  })
  .strict();

const phoneParams = z.object({ personType: z.enum(["senior", "trusted"]), personId: z.string().min(1).max(64) });

const auditQuery = z
  .object({
    entityId: z.string().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

/** Bank-facing API v1. Every route requires X-Api-Key; every write requires Idempotency-Key. */
export async function v1Routes(app: FastifyInstance): Promise<void> {
  app.decorateRequest("bank", null);
  app.decorateRequest("idempotency", null);
  app.addHook("onRequest", authenticateBank);
  app.addHook("preHandler", idempotencyPreHandler);
  app.addHook("onSend", idempotencyOnSend);
  // Live API traffic for the bank connection console: method, path, status, auth kind, time. No bodies or query strings.
  app.addHook("onResponse", async (req, reply) => {
    if (!req.bank) return;
    const path = req.url.split("?")[0] ?? req.url;
    if (path.startsWith("/v1/api-traffic")) return;
    recordTraffic(req.bank.id, {
      at: new Date().toISOString(),
      method: req.method,
      path,
      status: reply.statusCode,
      auth: req.headers["x-api-key"] ? "api-key" : "officer",
      ms: Math.round(reply.elapsedTime),
    });
  });

  const deps = app.deps;

  // ---------- payments ----------
  app.post("/payments/evaluate", async (req, reply) => {
    const bank = requireBank(req);
    const body = evaluatePaymentRequest.parse(req.body);
    const result = await evaluate(deps, bank.id, idempotencyKeyOf(req), body);
    return reply.code(201).send(result);
  });

  app.get("/payments/:id", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return getPayment(deps, requireBank(req).id, id);
  });

  app.post("/payments/:id/decision", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return decide(deps, requireBank(req).id, id, decisionRequest.parse(req.body));
  });

  app.post("/payments/:id/hold/pause", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return pauseHold(deps, requireBank(req).id, id);
  });

  app.post("/payments/:id/hold/resume", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return resumeHold(deps, requireBank(req).id, id);
  });

  // ---------- customers ----------
  app.post("/customers", async (req, reply) => {
    const result = await createCustomer(deps, requireBank(req).id, createCustomerRequest.parse(req.body));
    return reply.code(201).send(result);
  });

  app.get("/customers/:id", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return getCustomerView(deps, requireBank(req).id, id);
  });

  app.post("/customers/:id/enrolment/start", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return startEnrolment(deps, requireBank(req).id, id);
  });

  app.post("/customers/:id/enrolment/complete", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return completeEnrolment(deps, requireBank(req).id, id, consentRequest.parse(req.body));
  });

  app.get("/customers/:id/recovery-summary", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return recoverySummary(deps, requireBank(req).id, id);
  });

  app.post("/customers/:id/stop-switch", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return setStopSwitch(deps, requireBank(req).id, id, stopSwitchRequest.parse(req.body));
  });

  // ---------- trusted persons ----------
  app.post("/customers/:id/trusted-person", async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const result = await assignTrustedPerson(deps, requireBank(req).id, id, assignTrustedPersonRequest.parse(req.body));
    return reply.code(201).send(result);
  });

  app.post("/customers/:id/trusted-person/change", async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const result = await requestChange(deps, requireBank(req).id, id, assignTrustedPersonRequest.parse(req.body));
    return reply.code(202).send(result);
  });

  app.post("/trusted-persons/:id/consent", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return recordConsent(deps, requireBank(req).id, id, consentRequest.parse(req.body));
  });

  app.post("/trusted-persons/:id/approvals", async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const result = await createApproval(deps, requireBank(req).id, id, trustedPersonApprovalRequest.parse(req.body));
    return reply.code(201).send(result);
  });

  // ---------- voice ----------
  app.post("/customers/:id/stop-line", async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    return reply.code(201).send(await app.voice.startStopLine(requireBank(req).id, id));
  });

  app.post("/customers/:id/stop-switch/reactivate-request", async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    return reply.code(201).send(await app.voice.requestReactivation(requireBank(req).id, id));
  });

  /** Token for a simulated phone's WebSocket. Only for people of the calling bank. */
  app.get("/phones/:personType/:personId/token", async (req) => {
    const p = phoneParams.parse(req.params);
    const bankId = requireBank(req).id;
    const exists =
      p.personType === "senior"
        ? await deps.prisma.customer.findFirst({ where: { id: p.personId, bankId } })
        : await deps.prisma.trustedPerson.findFirst({ where: { id: p.personId, customer: { bankId } } });
    if (!exists) throw notFound("Person");
    return {
      personType: p.personType,
      personId: p.personId,
      token: app.voice.phoneToken(p.personType, p.personId),
      wsPath: `/ws/phone/${p.personType}/${p.personId}`,
    };
  });

  app.get("/calls/:id", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return getCallView(deps, requireBank(req).id, id);
  });

  // ---------- bank connection console ----------
  app.get("/bank", async (req) => bankConnection(deps, requireBank(req).id));

  app.post("/bank/api-key", async (req, reply) => reply.code(201).send(await rotateApiKey(deps, requireBank(req).id)));

  app.put("/bank/webhook", async (req) => setWebhook(deps, requireBank(req).id, webhookRequest.parse(req.body).url));

  app.post("/bank/webhook/secret", async (req, reply) => reply.code(201).send(await rotateWebhookSecret(deps, requireBank(req).id)));

  app.get("/webhooks", async (req) => listWebhookDeliveries(deps, requireBank(req).id, listQuery.parse(req.query).limit));

  app.get("/api-traffic", async (req) => listTraffic(requireBank(req).id, listQuery.parse(req.query).limit));

  // ---------- web app reads ----------
  app.get("/time", async () => {
    const now = deps.clock.now();
    return { now: now.toISOString(), nowIst: formatIst(now) };
  });

  app.get("/me", async (req) => {
    const bank = requireBank(req);
    return { bankId: bank.id, bankName: bank.name, callerId: bank.callerId, stt: app.voice.opts.stt.name, devRoutes: app.hasRoute({ method: "POST", url: "/dev/reset" }) };
  });

  app.get("/customers", async (req) => listCustomers(deps, requireBank(req).id));

  app.get("/customers/:id/payees", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return listPayees(deps, requireBank(req).id, id);
  });

  app.put("/customers/:id/language", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return setCustomerLanguage(deps, requireBank(req).id, id, languageUpdateRequest.parse(req.body).preferredLanguage);
  });

  app.put("/trusted-persons/:id/language", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return setTrustedPersonLanguage(deps, requireBank(req).id, id, languageUpdateRequest.parse(req.body).preferredLanguage);
  });

  app.get("/trusted-persons/:id/alerts", async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return listAlerts(deps, requireBank(req).id, id, listQuery.parse(req.query).limit);
  });

  app.get("/payments", async (req) => {
    const q = listQuery.parse(req.query);
    return listPayments(deps, requireBank(req).id, q.customerId, q.limit);
  });

  app.get("/calls", async (req) => {
    const q = listQuery.parse(req.query);
    return listCalls(deps, requireBank(req).id, q.customerId, q.limit);
  });

  app.get("/dashboard/metrics", async (req) => dashboardMetrics(deps, requireBank(req).id));

  app.get("/voice-settings", async (req) => voiceDto(await voiceSettingsFor(deps, requireBank(req).id, app.voice.settings)));

  app.put("/voice-settings", async (req) =>
    updateVoiceSettings(deps, requireBank(req).id, app.voice.settings, updateVoiceSettingsRequest.parse(req.body)),
  );

  // ---------- settings & audit ----------
  app.get("/settings", async (req) => getSettings(deps, requireBank(req).id));

  app.put("/settings", async (req) => updateSettings(deps, requireBank(req).id, updateSettingsRequest.parse(req.body)));

  app.get("/audit", async (req) => {
    const q = auditQuery.parse(req.query);
    return listAudit(deps, requireBank(req).id, q.entityId, q.limit);
  });
}

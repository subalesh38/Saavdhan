import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { formatIst } from "@saavdhan/core";
import { languageUpdateRequest } from "@saavdhan/shared";
import { AppError } from "../errors.js";
import { getCallView } from "../services/calls.js";
import { getPayment } from "../services/payments.js";
import { listAlerts, setCustomerLanguage, setTrustedPersonLanguage } from "../services/web.js";
import type { VoiceService } from "../voice/voice-service.js";

const idParam = z.object({ id: z.string().min(1).max(64) }).strict();

interface PhoneIdentity {
  personType: "senior" | "trusted";
  personId: string;
  customerId: string;
  bankId: string;
}

/**
 * The real phone apps (opened from a personal device link) use these routes. Auth: the person's signed phone token
 * (X-Phone-Type, X-Phone-Id, X-Phone-Token) – no officer session. Every route is limited to that person's own data.
 */
export async function phoneDeviceRoutes(app: FastifyInstance, opts: { voice: VoiceService }): Promise<void> {
  const { voice } = opts;
  const deps = app.deps;

  async function identify(req: FastifyRequest): Promise<PhoneIdentity> {
    const h = (n: string) => {
      const v = req.headers[n];
      return Array.isArray(v) ? v[0] : v;
    };
    const personType = h("x-phone-type");
    const personId = h("x-phone-id");
    const token = h("x-phone-token");
    if ((personType !== "senior" && personType !== "trusted") || !personId || !token || !voice.verifyPhoneToken(personType, personId, token)) {
      throw new AppError(401, "UNAUTHENTICATED", "This phone link is not valid. Ask the bank for a new one.");
    }
    if (personType === "senior") {
      const c = await deps.prisma.customer.findUnique({ where: { id: personId } });
      if (!c) throw new AppError(401, "UNAUTHENTICATED", "This phone link is no longer valid.");
      return { personType, personId, customerId: c.id, bankId: c.bankId };
    }
    const tp = await deps.prisma.trustedPerson.findUnique({ where: { id: personId }, include: { customer: true } });
    if (!tp || tp.status === "REVOKED") throw new AppError(401, "UNAUTHENTICATED", "This phone link is no longer valid.");
    return { personType, personId, customerId: tp.customerId, bankId: tp.customer.bankId };
  }

  app.get("/profile", async (req) => {
    const me = await identify(req);
    const customer = await deps.prisma.customer.findUniqueOrThrow({ where: { id: me.customerId }, include: { bank: true } });
    const activeTp = await deps.prisma.trustedPerson.findFirst({ where: { customerId: customer.id, status: "ACTIVE" } });
    const health = { mode: deps.env.APP_MODE, stt: voice.opts.stt.name };
    if (me.personType === "senior") {
      return {
        personType: "senior",
        personId: customer.id,
        name: customer.name,
        preferredLanguage: customer.preferredLanguage,
        enrolmentStatus: customer.enrolmentStatus,
        stopSwitchOn: customer.stopSwitchOn,
        trustedPersonName: activeTp ? `${activeTp.name} (${activeTp.relation})` : null,
        bank: { name: customer.bank.name, callerId: customer.bank.callerId },
        ...health,
      };
    }
    const tp = await deps.prisma.trustedPerson.findUniqueOrThrow({ where: { id: me.personId } });
    return {
      personType: "trusted",
      personId: tp.id,
      name: tp.name,
      relation: tp.relation,
      status: tp.status,
      preferredLanguage: tp.preferredLanguage,
      customerName: customer.name,
      bank: { name: customer.bank.name, callerId: customer.bank.callerId },
      ...health,
    };
  });

  app.put("/language", async (req) => {
    const me = await identify(req);
    const { preferredLanguage } = languageUpdateRequest.parse(req.body);
    return me.personType === "senior"
      ? setCustomerLanguage(deps, me.bankId, me.personId, preferredLanguage)
      : setTrustedPersonLanguage(deps, me.bankId, me.personId, preferredLanguage);
  });

  app.get("/alerts", async (req) => {
    const me = await identify(req);
    if (me.personType !== "trusted") return { alerts: [] };
    return listAlerts(deps, me.bankId, me.personId, 30);
  });

  app.post("/stop-line", async (req, reply) => {
    const me = await identify(req);
    if (me.personType !== "senior") throw new AppError(403, "FORBIDDEN", "The Stop Line is for the senior's own phone");
    return reply.code(201).send(await voice.startStopLine(me.bankId, me.customerId));
  });

  app.get("/calls/:id", async (req) => {
    const me = await identify(req);
    const { id } = idParam.parse(req.params);
    const call = await deps.prisma.call.findUnique({ where: { id } });
    const mine =
      call &&
      (me.personType === "senior"
        ? call.customerId === me.customerId && call.personType === "SENIOR"
        : call.trustedPersonId === me.personId);
    if (!mine) throw new AppError(404, "NOT_FOUND", "Call not found");
    return getCallView(deps, me.bankId, id);
  });

  app.get("/payments/:id", async (req) => {
    const me = await identify(req);
    const { id } = idParam.parse(req.params);
    const p = await getPayment(deps, me.bankId, id);
    if (p.customerId !== me.customerId) throw new AppError(404, "NOT_FOUND", "Payment not found");
    return p;
  });

  app.get("/time", async (req) => {
    await identify(req);
    const now = deps.clock.now();
    return { now: now.toISOString(), nowIst: formatIst(now) };
  });
}

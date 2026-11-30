import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MS_PER_DAY, MS_PER_HOUR, formatIst } from "@saavdhan/core";
import { clockAdvanceRequest } from "@saavdhan/shared";
import { AppError, notFound } from "../errors.js";
import { SCENARIOS } from "../scenarios/scenarios.js";
import type { AdjustableClock, ScenarioRunner } from "../scenarios/runner.js";
import { runSweep } from "../services/sweep.js";

export type { AdjustableClock };

const scenarioParams = z.object({ id: z.string().regex(/^S\d{1,2}$/i) }).strict();
const autoplayQuery = z.object({ pauseMs: z.coerce.number().int().min(0).max(10_000).default(1_500) }).strict();

function isAdjustable(c: unknown): c is AdjustableClock {
  return typeof (c as AdjustableClock).advance === "function";
}

/** Development-only helpers. Registered only when NODE_ENV=development. */
export async function devRoutes(app: FastifyInstance, opts: { runner: ScenarioRunner }): Promise<void> {
  const deps = app.deps;
  const { runner } = opts;

  app.get("/clock", async () => {
    const now = deps.clock.now();
    return { now: now.toISOString(), nowIst: formatIst(now) };
  });

  app.post("/clock/advance", async (req) => {
    const body = clockAdvanceRequest.parse(req.body ?? {});
    if (!isAdjustable(deps.clock)) throw new AppError(409, "CLOCK_NOT_ADJUSTABLE", "Clock cannot be advanced");
    const ms = (body.seconds ?? 0) * 1000 + (body.hours ?? 0) * MS_PER_HOUR + (body.days ?? 0) * MS_PER_DAY;
    deps.clock.advance(ms);
    const sweep = await runSweep(deps);
    await app.voice.idle();
    const now = deps.clock.now();
    return { now: now.toISOString(), nowIst: formatIst(now), sweep };
  });

  app.post("/reset", async () => {
    await runner.reset();
    const bank = await deps.prisma.bank.findFirstOrThrow();
    app.log.info({ bankId: bank.id }, "dev reset: database reseeded");
    return { ok: true, bankId: bank.id };
  });

  app.get("/scenarios", async () => ({
    scenarios: SCENARIOS.map((s) => ({ id: s.id, title: s.title, summary: s.summary, steps: s.steps.map((st) => st.label), expected: s.expected })),
  }));

  app.get("/scenarios/status", async () => runner.status);

  app.post("/scenarios/:id/load", async (req) => {
    const { id } = scenarioParams.parse(req.params);
    const r = await runner.load(id);
    if (!r) throw notFound("Scenario");
    return r;
  });

  app.post("/scenarios/:id/autoplay", async (req) => {
    const { id } = scenarioParams.parse(req.params);
    const { pauseMs } = autoplayQuery.parse(req.query);
    const r = await runner.autoplay(id, pauseMs);
    if (!r) throw notFound("Scenario");
    return { ...r, autoplay: true };
  });
}

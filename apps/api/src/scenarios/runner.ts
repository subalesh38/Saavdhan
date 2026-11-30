import { randomUUID } from "node:crypto";
import type { Clock } from "@saavdhan/core";
import type { Deps } from "../deps.js";
import { SEED_BANK_NAME, resetAndSeed } from "../seed-data.js";
import { startEnrolment } from "../services/customers.js";
import { evaluate } from "../services/payments.js";
import { runSweep } from "../services/sweep.js";
import { requestChange } from "../services/trusted-persons.js";
import type { VoiceService } from "../voice/voice-service.js";
import type { WebPhoneProvider } from "../voice/web-phone.js";
import { findScenario, type Scenario, type Step, type Who } from "./scenarios.js";

export interface AdjustableClock extends Clock {
  advance(ms: number): void;
  reset?(): void;
}

type StepState = "pending" | "running" | "done" | "failed";

export interface ScenarioStatus {
  scenarioId: string | null;
  title: string | null;
  running: boolean;
  steps: { label: string; state: StepState }[];
  error: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Loads scenario start states and autoplays their scripts (dev only). */
export class ScenarioRunner {
  private runId = 0;
  private _status: ScenarioStatus = { scenarioId: null, title: null, running: false, steps: [], error: null };

  constructor(
    private readonly deps: Deps,
    private readonly voice: VoiceService,
    private readonly phones: WebPhoneProvider,
    private readonly clock: AdjustableClock,
    private readonly apiKey: string | undefined,
  ) {}

  get status(): ScenarioStatus {
    return this._status;
  }

  /** Wipe everything, reseed, reset the clock and apply the scenario's start state. */
  async reset(opts: { enrolSuresh?: boolean } = {}): Promise<void> {
    this.runId++;
    this._status = { scenarioId: null, title: null, running: false, steps: [], error: null };
    await this.voice.resetAll();
    this.clock.reset?.();
    await resetAndSeed(this.deps.prisma, this.deps.cipher, this.clock, { apiKey: this.apiKey, enrolSuresh: opts.enrolSuresh });
  }

  async load(id: string) {
    const s = findScenario(id);
    if (!s) return null;
    await this.reset({ enrolSuresh: s.enrolSuresh ?? true });
    const { prisma } = this.deps;
    const customer = await prisma.customer.findFirstOrThrow({ where: { externalRef: s.customerRef } });
    if (s.setup?.sureshLanguage) {
      await prisma.customer.updateMany({ where: { externalRef: "SAH-CUST-0001" }, data: { preferredLanguage: s.setup.sureshLanguage } });
    }
    if (s.setup?.nehaLanguage) {
      await prisma.trustedPerson.updateMany({ where: { name: "Neha Kulkarni", status: "ACTIVE" }, data: { preferredLanguage: s.setup.nehaLanguage } });
    }
    this._status = { scenarioId: s.id, title: s.title, running: false, steps: s.steps.map((st) => ({ label: st.label, state: "pending" })), error: null };
    return { id: s.id, title: s.title, summary: s.summary, focusCustomerId: customer.id, steps: s.steps.map((st) => st.label), expected: s.expected };
  }

  /** Load, then play the script in the background with short pauses so a viewer can follow in the UI. */
  async autoplay(id: string, pauseMs: number) {
    const loaded = await this.load(id);
    if (!loaded) return null;
    const s = findScenario(id)!;
    const run = this.runId;
    this._status.running = true;
    void this.play(s, run, pauseMs).catch((err: unknown) => {
      if (run !== this.runId) return;
      this._status.running = false;
      this._status.error = err instanceof Error ? err.message : String(err);
      this.deps.logger.warn({ scenario: s.id, error: this._status.error }, "scenario autoplay failed");
    });
    return loaded;
  }

  private async play(s: Scenario, run: number, pauseMs: number): Promise<void> {
    await sleep(pauseMs);
    for (let i = 0; i < s.steps.length; i++) {
      if (run !== this.runId) return;
      const st = this._status.steps[i]!;
      st.state = "running";
      try {
        await this.runStep(s, s.steps[i]!, run);
        await this.voice.idle();
        st.state = "done";
      } catch (err) {
        st.state = "failed";
        throw err;
      }
      await sleep(pauseMs);
    }
    if (run === this.runId) this._status.running = false;
  }

  private async bankId(): Promise<string> {
    return (await this.deps.prisma.bank.findFirstOrThrow({ where: { name: SEED_BANK_NAME } })).id;
  }

  private async customerId(ref: string): Promise<string> {
    return (await this.deps.prisma.customer.findFirstOrThrow({ where: { externalRef: ref } })).id;
  }

  private async person(s: Scenario, who: Who): Promise<{ kind: "SENIOR" | "TRUSTED_PERSON"; phone: "senior" | "trusted"; id: string }> {
    const customerId = await this.customerId(s.customerRef);
    if (who === "senior") return { kind: "SENIOR", phone: "senior", id: customerId };
    const where = typeof who === "string" ? { customerId, status: { not: "REVOKED" as const } } : { customerId, name: who.trustedName, status: { not: "REVOKED" as const } };
    const tps = await this.deps.prisma.trustedPerson.findMany({ where, orderBy: { createdAt: "desc" } });
    const tp = (typeof who === "string" ? tps.find((t) => t.status === "ACTIVE") : undefined) ?? tps[0];
    if (!tp) throw new Error("no trusted person for this step");
    return { kind: "TRUSTED_PERSON", phone: "trusted", id: tp.id };
  }

  private async waitFor<T>(what: string, run: number, fn: () => Promise<T | null> | T | null, timeoutMs = 20_000): Promise<T> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (run !== this.runId) throw new Error("scenario cancelled");
      const v = await fn();
      if (v) return v;
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  }

  private async liveCall(s: Scenario, who: Who, run: number, want: "ringing" | "listening" | "active") {
    return this.waitFor(`${typeof who === "string" ? who : who.trustedName} call (${want})`, run, async () => {
      const p = await this.person(s, who).catch(() => null);
      if (!p) return null;
      const call = this.voice.currentCallFor(p.kind, p.id);
      if (!call) return null;
      if (want === "ringing" && call.state !== "ringing") return null;
      if (want === "active" && call.state !== "active") return null;
      if (want === "listening" && !(call.state === "active" && this.voice.isListening(call.callId))) return null;
      return { ...call, person: p };
    });
  }

  private async runStep(s: Scenario, step: Step, run: number): Promise<void> {
    const deps = this.deps;
    switch (step.kind) {
      case "pay": {
        await evaluate(deps, await this.bankId(), randomUUID(), {
          customerRef: step.customerRef ?? s.customerRef,
          payee: step.payee,
          amountPaise: step.rupees * 100,
        });
        return;
      }
      case "advance":
        this.clock.advance(step.ms);
        await runSweep(deps);
        return;
      case "wait":
        await sleep(step.ms);
        return;
      case "answer": {
        const c = await this.liveCall(s, step.who, run, "ringing");
        this.phones.handleClientMessage(c.person.phone, c.person.id, { type: "answer", callId: c.callId });
        return;
      }
      case "say": {
        const c = await this.liveCall(s, step.who, run, "listening");
        await this.voice.submitTurn(c.callId, { kind: "text", text: step.text }, { simulateNoise: step.noise === true });
        return;
      }
      case "press": {
        const c = await this.liveCall(s, step.who, run, "listening");
        await this.voice.submitTurn(c.callId, { kind: "dtmf", digit: step.digit });
        return;
      }
      case "endBridge": {
        const c = await this.liveCall(s, step.who, run, "active");
        this.phones.handleClientMessage(c.person.phone, c.person.id, { type: "end_bridge", callId: c.callId });
        return;
      }
      case "startEnrolment":
        await startEnrolment(deps, await this.bankId(), await this.customerId(s.customerRef));
        return;
      case "stopLine":
        await this.voice.startStopLine(await this.bankId(), await this.customerId(s.customerRef));
        return;
      case "reactivateRequest":
        await this.voice.requestReactivation(await this.bankId(), await this.customerId(s.customerRef));
        return;
      case "changeTrustedPerson": {
        const customerId = await this.customerId(s.customerRef);
        const contact = await deps.prisma.contact.findFirstOrThrow({ where: { customerId, name: step.contactName } });
        await requestChange(deps, await this.bankId(), customerId, { contactId: contact.id });
        return;
      }
    }
  }
}

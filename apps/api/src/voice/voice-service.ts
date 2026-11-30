import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { CallFlow, Language as DbLanguage, Prisma } from "@prisma/client";
import { MS_PER_DAY, MS_PER_HOUR, type Language } from "@saavdhan/core";
import {
  BrowserTtsProvider,
  DialogSession,
  Lexicon,
  SttError,
  buildFlows,
  firstName,
  renderLine,
  type ActionResult,
  type DialogIO,
  type FlowData,
  type FlowDef,
  type FlowId,
  type LineRef,
  type PersonTurn,
  type PhonePersonType,
  type SttProvider,
  type SttResult,
  type RenderedLine,
  type TelephonyProvider,
  type TtsProvider,
  type TurnInfo,
  type VoiceSettings,
} from "@saavdhan/voice";
import type { Deps } from "../deps.js";
import { AppError, conflict, notFound } from "../errors.js";
import { toJson } from "../serialize.js";
import { createAlert } from "../services/common.js";
import { completeEnrolment, recoverySummary } from "../services/customers.js";
import { decide, pauseHold, resumeHold } from "../services/payments.js";
import { setStopSwitch } from "../services/stop-switch.js";
import { assignTrustedPerson, createApproval, recordConsent } from "../services/trusted-persons.js";
import { voiceSettingsFor } from "../services/web.js";
import { runInTx } from "../uow.js";
import type { Timers } from "./timers.js";

type PersonKind = "SENIOR" | "TRUSTED_PERSON";
type RuntimeFlow = FlowId | "BRIDGE_LEG";

interface CallRuntime {
  callId: string;
  bankId: string;
  customerId: string;
  personType: PersonKind;
  personId: string;
  flowId: RuntimeFlow;
  transactionId: string | null;
  token: string;
  language: Language;
  rate: number;
  data: FlowData;
  session: DialogSession<FlowData> | null;
  turnIndex: number;
  state: "ringing" | "active" | "ended";
  /** On a DECISION call: the senior's bridge leg. */
  bridge: { legCallId: string; connected: boolean; ended: boolean } | null;
  /** On a bridge leg: the trusted person's call. */
  bridgeOf: string | null;
  holdPaused: boolean;
  lastPersonTurn: PersonTurn | null;
  /** This bank's voice settings for the call (env defaults + bank overrides). */
  settings: VoiceSettings;
  lexicon: Lexicon;
}

interface CallSpec {
  bankId: string;
  customerId: string;
  personType: PersonKind;
  personId: string;
  flowId: RuntimeFlow;
  callFlow: CallFlow;
  transactionId?: string | null;
  preAnswered?: boolean;
  seed?: Partial<FlowData>;
  bridgeOf?: string;
}

export interface VoiceOptions {
  telephony: TelephonyProvider;
  stt: SttProvider;
  timers: Timers;
  settings: VoiceSettings;
  /** Server-side voice (OpenRouter in live mode). Default: the phone's browser voice. */
  tts?: TtsProvider;
}

export type TurnInput = { kind: "audio"; bytes: Uint8Array } | { kind: "text"; text: string } | { kind: "dtmf"; digit: string };

const phoneType = (p: PersonKind): PhonePersonType => (p === "SENIOR" ? "senior" : "trusted");

/**
 * Hosts the voice layer inside the API: subscribes to domain events, places calls, runs one
 * DialogSession per call, records CallTurns, and carries out flow actions through the same
 * services the bank API uses. It never moves money on its own: only `approve` (after a clear
 * read-back confirmation) calls decide(APPROVE).
 */
export class VoiceService {
  readonly lexicon: Lexicon;
  readonly flows: Record<FlowId, FlowDef<FlowData>>;
  private readonly runtimes = new Map<string, CallRuntime>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly tokenKey: Buffer;

  constructor(
    private readonly deps: Deps,
    readonly opts: VoiceOptions,
  ) {
    this.lexicon = new Lexicon(opts.settings);
    this.flows = buildFlows(opts.settings);
    this.tokenKey = Buffer.from(deps.env.ENCRYPTION_KEY, "base64");
  }

  get settings(): VoiceSettings {
    return this.opts.settings;
  }

  // ------------------------------------------------------------------ wiring

  register(): void {
    const { bus, logger } = this.deps;
    this.opts.telephony.setHandlers({
      onAnswer: (id) => this.track(this.answer(id)),
      onDecline: (id) => this.track(this.onHangupOrDecline(id, "DECLINED")),
      onHangup: (id) => this.track(this.onHangupOrDecline(id, "HANGUP")),
      onEndBridge: (id) => this.track(this.onEndBridge(id)),
    });

    bus.on("WARNING_REQUIRED", (e) => {
      const reason = e.reasons.find((r) => r.code === "MULTIPLE_NEW_PAYEES");
      const count = reason && reason.code === "MULTIPLE_NEW_PAYEES" ? reason.count : 0;
      this.track(
        this.startCall({ ...e, personType: "SENIOR", personId: e.customerId, flowId: "WARNING", callFlow: "WARNING", seed: { count } }),
      );
    });
    bus.on("DECISION_REQUIRED", (e) => {
      if (!e.trustedPersonId) {
        logger.warn({ transactionId: e.transactionId }, "voice: no trusted person to call; hold will expire");
        return;
      }
      const tpId = e.trustedPersonId;
      this.track(
        (async () => {
          const seed = await this.decisionSeed(e.transactionId, e.customerId);
          await this.startCall({ ...e, personType: "TRUSTED_PERSON", personId: tpId, flowId: "DECISION", callFlow: "DECISION", seed });
        })(),
      );
    });
    bus.on("STOP_RECOVER_REQUIRED", (e) => {
      this.track(
        (async () => {
          const tx = await this.deps.prisma.transaction.findUniqueOrThrow({ where: { id: e.transactionId }, include: { payee: true } });
          const seed: Partial<FlowData> = {
            amountPaise: Number(tx.amountPaise),
            payee: tx.payee.name,
            outcome: e.outcome,
            recoverList: await this.recoverList(e.bankId, e.customerId),
          };
          await this.startCall({ ...e, personType: "SENIOR", personId: e.customerId, flowId: "STOP_RECOVER", callFlow: "STOP_RECOVER", seed });
        })(),
      );
    });
    bus.on("ENROLMENT_REQUESTED", (e) =>
      this.track(this.startCall({ ...e, personType: "SENIOR", personId: e.customerId, flowId: "ENROL_SENIOR", callFlow: "ENROL" })),
    );
    bus.on("TRUSTED_PERSON_CONSENT_REQUIRED", (e) =>
      this.track(this.startCall({ ...e, personType: "TRUSTED_PERSON", personId: e.trustedPersonId, flowId: "TP_CONSENT", callFlow: "ENROL" })),
    );
    bus.on("BLOCKED_BY_STOP_SWITCH", (e) => this.track(this.blockedAlert(e.bankId, e.customerId, e.transactionId)));
    bus.on("PAYMENT_DECIDED", (e) => {
      if (e.status === "EXPIRED" || (e.status === "DECLINED" && e.decidedBy === "SYSTEM")) {
        this.track(this.holdEnded(e.transactionId));
      }
    });
    for (const name of ["TRUSTED_PERSON_CHANGE_REQUESTED", "TRUSTED_PERSON_CHANGED", "STOP_SWITCH_CHANGED"] as const) {
      bus.on(name, (e) => logger.info({ event: name, customerId: e.customerId }, "voice: domain event"));
    }
  }

  private track(p: Promise<unknown>): void {
    const q = p.catch((err: unknown) =>
      this.deps.logger.error({ err: err instanceof Error ? err.message : String(err) }, "voice: background task failed"),
    );
    this.pending.add(q);
    void q.finally(() => this.pending.delete(q));
  }

  /** Resolves when no voice work is in flight (used by tests and the demo). */
  async idle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const sessions = [...this.runtimes.values()].map((r) => r.session?.idle());
      if (this.pending.size === 0) {
        await Promise.all(sessions);
        if (this.pending.size === 0) return;
      }
      await Promise.all([...this.pending, ...sessions]);
    }
  }

  // ------------------------------------------------------------------ phone tokens

  phoneToken(personType: PhonePersonType, personId: string): string {
    return this.hmac(`phone:${personType}:${personId}`);
  }

  verifyPhoneToken(personType: PhonePersonType, personId: string, token: string): boolean {
    return safeEqual(this.phoneToken(personType, personId), token);
  }

  private hmac(msg: string): string {
    // HMAC-SHA256 keyed by the encryption key; tokens are not stored.
    return createHmac("sha256", this.tokenKey).update(msg).digest("base64url");
  }

  /** May this caller submit turns for the call? Bank API key of the owning bank, or the call's token. */
  canAccessCall(callId: string, auth: { bankId?: string; callToken?: string }): boolean {
    const rt = this.runtimes.get(callId);
    if (!rt) return false;
    if (auth.bankId && auth.bankId === rt.bankId) return true;
    return !!auth.callToken && safeEqual(rt.token, auth.callToken);
  }

  // ------------------------------------------------------------------ public entry points

  /** Senior-initiated stop line (E). The call is already "answered". */
  async startStopLine(bankId: string, customerId: string): Promise<{ callId: string }> {
    const c = await this.deps.prisma.customer.findFirst({ where: { id: customerId, bankId } });
    if (!c) throw notFound("Customer");
    const callId = await this.startCall({
      bankId,
      customerId,
      personType: "SENIOR",
      personId: customerId,
      flowId: "STOP_LINE",
      callFlow: "STOP_LINE",
      preAnswered: true,
      seed: { recoverList: await this.recoverList(bankId, customerId) },
    });
    if (!callId) throw conflict("PERSON_BUSY", "The customer is already on a call");
    return { callId };
  }

  /** Ask the trusted person whether to turn the stop switch off (F). */
  async requestReactivation(bankId: string, customerId: string): Promise<{ callId: string }> {
    const c = await this.deps.prisma.customer.findFirst({ where: { id: customerId, bankId } });
    if (!c) throw notFound("Customer");
    if (!c.stopSwitchOn) throw conflict("STOP_SWITCH_NOT_ON", "Payments are not stopped");
    const tp = await this.deps.prisma.trustedPerson.findFirst({ where: { customerId, status: "ACTIVE" } });
    if (!tp) throw conflict("NO_ACTIVE_TRUSTED_PERSON", "Customer has no active trusted person");
    const callId = await this.startCall({
      bankId,
      customerId,
      personType: "TRUSTED_PERSON",
      personId: tp.id,
      flowId: "TP_REACTIVATE",
      callFlow: "TP_REACTIVATE",
    });
    if (!callId) throw conflict("PERSON_BUSY", "The trusted person is already on a call");
    return { callId };
  }

  /** A turn from the phone: recorded audio, typed text ("Type instead"), or a key press. */
  async submitTurn(callId: string, input: TurnInput, opts: { simulateNoise?: boolean } = {}) {
    const rt = this.runtimes.get(callId);
    if (!rt || rt.state !== "active" || !rt.session) throw conflict("CALL_NOT_ACTIVE", "This call is not active");
    if (rt.session.state !== "listening") throw conflict("NOT_LISTENING", "The call is not waiting for input right now");
    rt.lastPersonTurn = null;
    if (input.kind === "dtmf") {
      await rt.session.onDigit(input.digit);
    } else if (input.kind === "text") {
      const text = input.text.trim();
      const result: SttResult = {
        text,
        language: rt.lexicon.detectLanguage(text),
        durationSec: Math.max(1, text.split(/\s+/).length * 0.4),
        segments: [{ noSpeechProb: 0, avgLogprob: 0 }],
      };
      await rt.session.onSpeech({ kind: "stt", result: opts.simulateNoise ? withNoise(result) : result });
    } else {
      try {
        const result = await this.opts.stt.transcribe(input.bytes, { promptHint: this.promptHint(rt) });
        // Some speech services do not report the language: detect it from the words (script + keywords).
        if (result.language === "other" && result.text.trim()) result.language = rt.lexicon.detectLanguage(result.text);
        await rt.session.onSpeech({ kind: "stt", result: opts.simulateNoise ? withNoise(result) : result });
      } catch (err) {
        const kind = err instanceof SttError ? err.kind : "api";
        await rt.session.onSpeech({ kind: "stt_error", error: kind });
      }
    }
    await this.idle();
    return {
      callId,
      turn: rt.lastPersonTurn,
      step: rt.session.currentStep,
      mode: rt.session.inputMode,
      callState: rt.state,
      language: rt.language,
    };
  }

  private promptHint(rt: CallRuntime): string {
    const names = [rt.data.name, rt.data.tpName, ...rt.data.contacts.map((c) => firstName(c.name))].filter(Boolean);
    return rt.lexicon.promptHint(rt.language, [...new Set(names)]);
  }

  // ------------------------------------------------------------------ call lifecycle

  private personKey(t: PersonKind, id: string) {
    return `${t}:${id}`;
  }

  async startCall(spec: CallSpec): Promise<string | null> {
    const { prisma, clock } = this.deps;
    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: spec.customerId },
      include: { bank: true, contacts: { orderBy: { createdAt: "asc" } } },
    });
    const tp =
      spec.personType === "TRUSTED_PERSON"
        ? await prisma.trustedPerson.findUniqueOrThrow({ where: { id: spec.personId } })
        : await prisma.trustedPerson.findFirst({ where: { customerId: customer.id, status: "ACTIVE" } });
    const language = (spec.personType === "SENIOR" ? customer.preferredLanguage : tp!.preferredLanguage) as Language;
    const data: FlowData = {
      bankName: customer.bank.name,
      name: firstName(customer.name),
      tpName: tp ? firstName(tp.name) : "",
      contacts: customer.contacts.map((c) => ({ id: c.id, name: c.name })),
      ...spec.seed,
    };
    const settings = await voiceSettingsFor(this.deps, spec.bankId, this.opts.settings);
    const now = clock.now();
    const call = await prisma.call.create({
      data: {
        customerId: customer.id,
        transactionId: spec.transactionId ?? null,
        trustedPersonId: spec.personType === "TRUSTED_PERSON" ? spec.personId : null,
        personType: spec.personType,
        flow: spec.callFlow,
        status: "QUEUED",
        language: language as DbLanguage,
        createdAt: now,
      },
    });
    await this.audit(spec.bankId, call.id, "VOICE_CALL_PLACED", { flow: spec.flowId, personType: spec.personType, transactionId: spec.transactionId ?? null });

    const key = this.personKey(spec.personType, spec.personId);
    const busy = [...this.runtimes.values()].some((r) => r.state !== "ended" && this.personKey(r.personType, r.personId) === key);
    const rt: CallRuntime = {
      callId: call.id,
      bankId: spec.bankId,
      customerId: customer.id,
      personType: spec.personType,
      personId: spec.personId,
      flowId: spec.flowId,
      transactionId: spec.transactionId ?? null,
      token: randomBytes(24).toString("base64url"),
      language,
      rate: spec.personType === "SENIOR" ? settings.seniorRate : settings.trustedPersonRate,
      data,
      session: null,
      turnIndex: 0,
      state: "ringing",
      bridge: null,
      bridgeOf: spec.bridgeOf ?? null,
      holdPaused: false,
      lastPersonTurn: null,
      settings,
      lexicon: this.lexiconFor(settings),
    };
    if (busy) {
      // One call per person at a time; treat as not answered (safe defaults apply).
      await this.markUnanswered(rt, "BUSY");
      return null;
    }
    this.runtimes.set(call.id, rt);
    await this.opts.telephony.placeCall({
      callId: call.id,
      personType: phoneType(spec.personType),
      personId: spec.personId,
      flow: spec.flowId,
      from: customer.bank.callerId,
      callToken: rt.token,
      transactionId: rt.transactionId,
    });
    if (spec.preAnswered) await this.answer(call.id);
    else this.opts.timers.set(`ring:${call.id}`, settings.ringTimeoutMs, () => this.noAnswer(call.id, "NO_ANSWER"));
    return call.id;
  }

  private async answer(callId: string): Promise<void> {
    const rt = this.runtimes.get(callId);
    if (!rt || rt.state !== "ringing") return;
    this.opts.timers.clear(`ring:${callId}`);
    rt.state = "active";
    await this.deps.prisma.call.update({ where: { id: callId }, data: { status: "IN_PROGRESS", startedAt: this.deps.clock.now() } });
    await this.opts.telephony.notify(callId, { type: "call_answered", callId });
    if (rt.flowId === "BRIDGE_LEG") {
      await this.connectBridgeLeg(rt);
      return;
    }
    rt.session = new DialogSession(buildFlows(rt.settings)[rt.flowId], {
      language: rt.language,
      rate: rt.rate,
      bankName: rt.data.bankName,
      settings: rt.settings,
      lexicon: rt.lexicon,
      io: this.io(rt),
      data: rt.data,
    });
    await rt.session.start();
  }

  private async noAnswer(callId: string, reason: "NO_ANSWER" | "DECLINED" | "HOLD_ENDED"): Promise<void> {
    const rt = this.runtimes.get(callId);
    if (!rt || rt.state !== "ringing") return;
    this.opts.timers.clear(`ring:${callId}`);
    rt.state = "ended";
    await this.opts.telephony.hangup(callId, reason);
    await this.markUnanswered(rt, reason);
  }

  /** Call not answered (or busy): record it and apply the flow's safe default. */
  private async markUnanswered(rt: CallRuntime, reason: string): Promise<void> {
    rt.state = "ended";
    await this.deps.prisma.call.update({
      where: { id: rt.callId },
      data: { status: "FAILED", outcome: reason, endedAt: this.deps.clock.now() },
    });
    await this.audit(rt.bankId, rt.callId, "VOICE_CALL_UNANSWERED", { flow: rt.flowId, reason });
    if (reason === "HOLD_ENDED") return;
    if (rt.flowId === "WARNING") await this.warnAlert(rt, null);
    else if (rt.flowId === "ENROL_SENIOR") await this.scheduleEnrolRetry(rt);
    else if (rt.flowId === "BRIDGE_LEG" && rt.bridgeOf) {
      const tpRt = this.runtimes.get(rt.bridgeOf);
      if (tpRt) await this.endBridge(tpRt, true);
    }
    // DECISION: the payment stays with the hold timer (no answer = decline). Others: no change.
  }

  private async onHangupOrDecline(callId: string, reason: "DECLINED" | "HANGUP"): Promise<void> {
    const rt = this.runtimes.get(callId);
    if (!rt || rt.state === "ended") return;
    if (rt.state === "ringing") return this.noAnswer(callId, "DECLINED");
    if (rt.flowId === "BRIDGE_LEG") {
      await this.finish(rt, reason);
      const tpRt = rt.bridgeOf ? this.runtimes.get(rt.bridgeOf) : undefined;
      if (tpRt) await this.endBridge(tpRt, true);
      return;
    }
    await rt.session?.abort(reason);
  }

  private async onEndBridge(callId: string): Promise<void> {
    const rt = this.runtimes.get(callId);
    if (!rt) return;
    const tpRt = rt.flowId === "BRIDGE_LEG" ? (rt.bridgeOf ? this.runtimes.get(rt.bridgeOf) : undefined) : rt;
    if (tpRt?.bridge) await this.endBridge(tpRt, true);
  }

  /** The hold ended outside this call (timer expired, or stop switch declined it). */
  private async holdEnded(transactionId: string): Promise<void> {
    for (const rt of this.runtimes.values()) {
      if (rt.transactionId !== transactionId || rt.flowId !== "DECISION" || rt.state === "ended") continue;
      rt.holdPaused = false;
      if (rt.state === "ringing") {
        await this.noAnswer(rt.callId, "HOLD_ENDED");
        continue;
      }
      if (rt.bridge && !rt.bridge.ended) await this.endBridge(rt, false);
      this.track(rt.session!.abort("HOLD_ENDED", { key: "TIMEOUT_TP" }));
    }
  }

  private async finish(rt: CallRuntime, outcome: string): Promise<void> {
    if (rt.state === "ended") return;
    rt.state = "ended";
    this.opts.timers.clear(`ring:${rt.callId}`);
    this.opts.timers.clear(`listen:${rt.callId}`);
    await this.deps.prisma.call.update({
      where: { id: rt.callId },
      data: { status: "COMPLETED", outcome, endedAt: this.deps.clock.now() },
    });
    await this.audit(rt.bankId, rt.callId, "VOICE_CALL_ENDED", { flow: rt.flowId, outcome, step: rt.session?.currentStep ?? null });
    await this.opts.telephony.hangup(rt.callId, outcome);
    if (rt.bridge && !rt.bridge.ended) await this.endBridge(rt, false);
    if (rt.holdPaused && rt.transactionId) {
      // Never leave a hold paused when the trusted person's call ends.
      rt.holdPaused = false;
      await resumeHold(this.deps, rt.bankId, rt.transactionId).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ bridge (TALK)

  private async connectBridgeLeg(leg: CallRuntime): Promise<void> {
    await this.sayDirect(leg, { key: "SAFETY", params: { bankName: leg.data.bankName } });
    await this.sayDirect(leg, { key: "SENIOR_BRIDGE_JOIN", params: { tpName: leg.data.tpName } });
    const tpRt = leg.bridgeOf ? this.runtimes.get(leg.bridgeOf) : undefined;
    if (!tpRt || tpRt.state !== "active" || !tpRt.bridge || tpRt.bridge.ended) {
      await this.finish(leg, "BRIDGE_CANCELLED");
      return;
    }
    tpRt.bridge.connected = true;
    await this.opts.telephony.bridge(tpRt.callId, leg.callId, { a: tpRt.data.tpName, b: tpRt.data.name });
    await this.note(tpRt, "[bridged to senior – hold paused]");
    await this.audit(tpRt.bankId, tpRt.callId, "VOICE_BRIDGE_STARTED", { legCallId: leg.callId, transactionId: tpRt.transactionId });
  }

  /** End the family bridge: hang up the senior's leg, resume the hold, continue with AFTER_BRIDGE. */
  private async endBridge(tpRt: CallRuntime, resumeDialog: boolean): Promise<void> {
    const b = tpRt.bridge;
    if (!b || b.ended) return;
    b.ended = true;
    const leg = this.runtimes.get(b.legCallId);
    if (b.connected && leg) await this.opts.telephony.unbridge(tpRt.callId, leg.callId);
    if (leg && leg.state === "ringing") {
      leg.state = "ended";
      this.opts.timers.clear(`ring:${leg.callId}`);
      await this.opts.telephony.hangup(leg.callId, "BRIDGE_ENDED");
      await this.deps.prisma.call.update({ where: { id: leg.callId }, data: { status: "FAILED", outcome: "BRIDGE_ENDED", endedAt: this.deps.clock.now() } });
    } else if (leg) {
      await this.finish(leg, "BRIDGE_ENDED");
    }
    await this.audit(tpRt.bankId, tpRt.callId, "VOICE_BRIDGE_ENDED", { legCallId: b.legCallId });
    if (tpRt.holdPaused && tpRt.transactionId) {
      tpRt.holdPaused = false;
      await resumeHold(this.deps, tpRt.bankId, tpRt.transactionId).catch(() => undefined);
    }
    if (resumeDialog && tpRt.state === "active" && tpRt.session?.state === "waiting") {
      await this.note(tpRt, "[bridge ended – hold resumed]");
      await tpRt.session.resume();
    }
  }

  private readonly browserTts = new BrowserTtsProvider();

  /** Server voice when configured; if it cannot even start, the browser voice (the line is always shown as text). */
  private async prepareTts(line: RenderedLine) {
    try {
      return await (this.opts.tts ?? this.browserTts).prepare(line);
    } catch {
      return this.browserTts.prepare(line);
    }
  }

  // ------------------------------------------------------------------ dialog IO

  private io(rt: CallRuntime): DialogIO {
    return {
      say: async (line) => {
        await this.opts.telephony.say(rt.callId, await this.prepareTts(line));
        await this.turn(rt, { speaker: "SYSTEM", key: line.key, text: line.display, language: line.lang });
      },
      listen: async (mode, timeoutMs, seq) => {
        await this.opts.telephony.listen(rt.callId, { mode, timeoutMs });
        this.opts.timers.set(`listen:${rt.callId}`, timeoutMs, () => rt.session!.onTimeout(seq));
      },
      note: (text) => this.note(rt, text),
      personTurn: async (t) => {
        this.opts.timers.clear(`listen:${rt.callId}`);
        rt.lastPersonTurn = t;
        await this.turn(rt, {
          speaker: "PERSON",
          stepKey: t.stepKey,
          text: t.text,
          language: t.language,
          method: t.method,
          intent: t.intent,
          quality: t.quality,
          noSpeechProb: t.noSpeechProb ?? null,
          avgLogprob: t.avgLogprob ?? null,
          durationSec: t.durationSec ?? null,
          fallbackNote: t.fallbackNote,
        });
        if (t.method === "VOICE") {
          await this.opts.telephony.notify(rt.callId, {
            type: "transcript",
            callId: rt.callId,
            text: t.text,
            language: t.language,
            quality: t.quality,
            signals: t.quality === "NOISE" ? [] : rt.lexicon.matchScam(t.text).words,
          });
        }
        await this.opts.telephony.notify(rt.callId, { type: "intent", callId: rt.callId, intent: t.intent, method: t.method });
      },
      action: (name, info, api) => this.runAction(rt, name, info, api),
      languageChanged: (lang) => this.changeLanguage(rt, lang),
      end: (outcome) => this.finish(rt, outcome),
    };
  }

  private async sayDirect(rt: CallRuntime, ref: LineRef): Promise<void> {
    const line = renderLine(ref, rt.language, rt.rate);
    await this.opts.telephony.say(rt.callId, await this.prepareTts(line));
    await this.turn(rt, { speaker: "SYSTEM", key: line.key, text: line.display, language: line.lang });
  }

  private async note(rt: CallRuntime, text: string): Promise<void> {
    await this.turn(rt, { speaker: "SYSTEM", key: "NOTE", text, language: rt.language, fallbackNote: text });
    await this.opts.telephony.notify(rt.callId, { type: "note", callId: rt.callId, text });
  }

  private async turn(rt: CallRuntime, t: Omit<Prisma.CallTurnUncheckedCreateInput, "callId" | "index" | "createdAt">): Promise<void> {
    const index = rt.turnIndex++;
    await this.deps.prisma.callTurn.create({ data: { ...t, callId: rt.callId, index, createdAt: this.deps.clock.now() } });
  }

  private async changeLanguage(rt: CallRuntime, lang: Language): Promise<void> {
    const before = rt.language;
    rt.language = lang;
    if (rt.personType === "SENIOR") {
      await this.deps.prisma.customer.update({ where: { id: rt.personId }, data: { preferredLanguage: lang } });
    } else {
      await this.deps.prisma.trustedPerson.update({ where: { id: rt.personId }, data: { preferredLanguage: lang } });
    }
    await this.deps.prisma.call.update({ where: { id: rt.callId }, data: { language: lang } });
    await this.audit(rt.bankId, rt.callId, "VOICE_LANGUAGE_CHANGED", { personType: rt.personType, personId: rt.personId, from: before, to: lang });
  }

  // ------------------------------------------------------------------ actions

  private async runAction(rt: CallRuntime, name: string, info: TurnInfo, api: { say(ref: LineRef): Promise<void> }): Promise<ActionResult | void> {
    await this.audit(rt.bankId, rt.callId, "VOICE_DECISION", {
      flow: rt.flowId,
      action: name,
      step: info.stepKey,
      intent: info.intent,
      method: info.method,
      quality: info.quality,
      transcript: info.transcript,
    });
    const method = info.method === "KEYPAD" ? "KEYPAD" : "VOICE";
    const actorRef = `call:${rt.callId}`;
    const d = rt.data;

    switch (name) {
      case "chooseContact":
        d.chosen = info.nameIndex ?? 0;
        return;
      case "nominate": {
        const contact = d.contacts[d.chosen ?? 0];
        if (!contact) return { next: "INCOMPLETE" };
        try {
          await assignTrustedPerson(this.deps, rt.bankId, rt.customerId, { contactId: contact.id });
        } catch (err) {
          await this.note(rt, `[could not nominate: ${errorCode(err)}]`);
          return { next: "INCOMPLETE" };
        }
        return;
      }
      case "enrolIncomplete":
        await this.scheduleEnrolRetry(rt);
        return;
      case "tpConsentYes":
      case "tpConsentNo": {
        const accepted = name === "tpConsentYes";
        try {
          await recordConsent(this.deps, rt.bankId, rt.personId, { accepted, method, evidenceRef: actorRef });
          const c = await this.deps.prisma.customer.findUniqueOrThrow({ where: { id: rt.customerId } });
          if (c.enrolmentStatus === "PENDING") {
            await completeEnrolment(this.deps, rt.bankId, rt.customerId, { accepted, method, evidenceRef: actorRef });
          }
        } catch (err) {
          await this.note(rt, `[consent not recorded: ${errorCode(err)}]`);
          return { next: null, outcome: "CONSENT_ERROR" };
        }
        return;
      }
      case "warnAnswer": {
        const scam = await this.warnAlert(rt, info.transcript);
        return { next: scam ? "SCAM" : "OK" };
      }
      case "warnNoAnswer":
        await this.warnAlert(rt, null);
        return;
      case "reject":
        return this.decideSafely(rt, "REJECT", method, actorRef);
      case "rejectAndStopAll": {
        const r = await this.decideSafely(rt, "REJECT", method, actorRef);
        await setStopSwitch(this.deps, rt.bankId, rt.customerId, { on: true });
        return r;
      }
      case "approve": {
        // Golden rule: only a clear confirmation at the read-back step can approve.
        const clear = info.stepKey === "APPROVE_READBACK" && (info.intent === "YES" || info.intent === "APPROVE") && (info.method === "KEYPAD" || info.quality === "OK");
        if (!clear) throw new Error("approve refused: not a clear confirmation");
        return this.decideSafely(rt, "APPROVE", method, actorRef);
      }
      case "bridge": {
        if (!rt.transactionId) return { next: "TIMEOUT" };
        try {
          await pauseHold(this.deps, rt.bankId, rt.transactionId);
        } catch {
          return { next: "TIMEOUT" };
        }
        rt.holdPaused = true;
        await api.say({ key: "BRIDGE_START", params: { name: d.name } });
        rt.bridge = { legCallId: "", connected: false, ended: false };
        const legId = await this.startCall({
          bankId: rt.bankId,
          customerId: rt.customerId,
          personType: "SENIOR",
          personId: rt.customerId,
          flowId: "BRIDGE_LEG",
          callFlow: "DECISION",
          transactionId: rt.transactionId,
          bridgeOf: rt.callId,
        });
        if (!legId) {
          // Senior busy: no bridge; carry on with the decision.
          rt.bridge.ended = true;
          rt.holdPaused = false;
          await resumeHold(this.deps, rt.bankId, rt.transactionId).catch(() => undefined);
          return { next: "AFTER_BRIDGE" };
        }
        rt.bridge.legCallId = legId;
        return { wait: true };
      }
      case "stopAll":
        await setStopSwitch(this.deps, rt.bankId, rt.customerId, { on: true });
        d.recoverList = await this.recoverList(rt.bankId, rt.customerId);
        return;
      case "sendListToTp": {
        const tp = await this.deps.prisma.trustedPerson.findFirst({ where: { customerId: rt.customerId, status: "ACTIVE" } });
        if (!tp) {
          await this.note(rt, "[no trusted person to send the list to]");
          return { next: null, outcome: "NO_TRUSTED_PERSON" };
        }
        const items = d.recoverList ?? [];
        const text = renderLine({ key: "RECOVER_ALERT", params: { name: d.name, list: { items } } }, tp.preferredLanguage as Language, 1).display;
        await this.alert(rt.bankId, rt.customerId, tp.id, "RECOVERY_LIST", { callId: rt.callId, text, items: items.map((i) => ({ amountPaise: i.paise, payee: i.payee })) });
        return;
      }
      case "reactivate": {
        const clear = info.intent === "YES" && (info.method === "KEYPAD" || info.quality === "OK");
        if (!clear) throw new Error("reactivate refused: not a clear yes");
        const approval = await createApproval(this.deps, rt.bankId, rt.personId, { purpose: "STOP_SWITCH_OFF", decision: "APPROVE", method, actorRef });
        await setStopSwitch(this.deps, rt.bankId, rt.customerId, { on: false, trustedPersonApprovalRef: approval.approvalId });
        return;
      }
      default:
        throw new Error(`Unknown voice action ${name}`);
    }
  }

  private async decideSafely(rt: CallRuntime, decision: "APPROVE" | "REJECT", method: "VOICE" | "KEYPAD", actorRef: string): Promise<ActionResult | void> {
    if (!rt.transactionId) return { next: "TIMEOUT" };
    try {
      await decide(this.deps, rt.bankId, rt.transactionId, { decision, method, actorRef });
      return;
    } catch (err) {
      await this.note(rt, `[decision not applied: ${errorCode(err)}]`);
      return { next: "TIMEOUT", outcome: "HOLD_ENDED" };
    }
  }

  // ------------------------------------------------------------------ alerts & data

  /** WARNING_NOTE to the trusted person with the senior's answer (or "no answer"). Returns scamLikely. */
  private async warnAlert(rt: CallRuntime, transcript: string | null): Promise<boolean> {
    const tp = await this.deps.prisma.trustedPerson.findFirst({ where: { customerId: rt.customerId, status: "ACTIVE" } });
    const scam = transcript ? rt.lexicon.matchScam(transcript) : null;
    const scamLikely = scam?.scamLikely ?? false;
    if (!tp) return scamLikely;
    const tpLang = tp.preferredLanguage as Language;
    const heard = transcript ?? renderLine({ key: "NO_ANSWER" }, tpLang, 1).display;
    const text = renderLine({ key: "TP_ALERT_NOTE", params: { name: rt.data.name, count: rt.data.count ?? 0, transcript: heard } }, tpLang, 1).display;
    await this.alert(rt.bankId, rt.customerId, tp.id, "WARNING_NOTE", {
      source: "voice",
      callId: rt.callId,
      transactionId: rt.transactionId,
      text,
      transcript,
      noAnswer: transcript === null,
      signals: scam?.words ?? [],
      categories: scam ? [...scam.categories] : [],
      scamLikely,
    });
    return scamLikely;
  }

  private async blockedAlert(bankId: string, customerId: string, transactionId: string): Promise<void> {
    const tp = await this.deps.prisma.trustedPerson.findFirst({ where: { customerId, status: "ACTIVE" } });
    if (!tp) return;
    const tx = await this.deps.prisma.transaction.findUniqueOrThrow({ where: { id: transactionId }, include: { payee: true, customer: true } });
    const text = renderLine(
      { key: "BLOCKED_ALERT", params: { name: firstName(tx.customer.name), amount: { paise: Number(tx.amountPaise) }, payee: tx.payee.name } },
      tp.preferredLanguage as Language,
      1,
    ).display;
    await this.alert(bankId, customerId, tp.id, "PAYMENT_BLOCKED", { transactionId, text });
  }

  private async alert(bankId: string, customerId: string, tpId: string, type: "WARNING_NOTE" | "PAYMENT_BLOCKED" | "RECOVERY_LIST", payload: Record<string, unknown>): Promise<void> {
    const json = toJson(payload);
    await runInTx(this.deps, { bankId, actor: "system:voice" }, (uow) => createAlert(uow, customerId, tpId, type, json));
    const alert = await this.deps.prisma.alert.findFirst({ where: { trustedPersonId: tpId, type }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    await this.opts.telephony.push("trusted", tpId, {
      type: "alert",
      alertId: alert?.id ?? "",
      alertType: type,
      text: String(payload.text ?? ""),
      payload: json,
    });
  }

  private async decisionSeed(transactionId: string, customerId: string): Promise<Partial<FlowData>> {
    const now = this.deps.clock.now();
    const tx = await this.deps.prisma.transaction.findUniqueOrThrow({ where: { id: transactionId }, include: { payee: true } });
    const firstPaid = tx.payee.firstPaidAt;
    const settings = await voiceSettingsFor(this.deps, tx.bankId, this.opts.settings);
    const since = new Date(now.getTime() - settings.saidLineDays * MS_PER_DAY);
    const notes = await this.deps.prisma.alert.findMany({
      where: { customerId, type: "WARNING_NOTE", createdAt: { gte: since } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20,
    });
    const said = notes
      .map((a) => a.payload as { source?: string; transcript?: string | null })
      .find((p) => p.source === "voice" && typeof p.transcript === "string" && p.transcript.length > 0);
    return {
      amountPaise: Number(tx.amountPaise),
      payee: tx.payee.name,
      payeeAgeDays: firstPaid ? Math.floor((now.getTime() - firstPaid.getTime()) / MS_PER_DAY) : null,
      saidTranscript: said?.transcript ?? null,
    };
  }

  private async recoverList(bankId: string, customerId: string): Promise<{ paise: number; payee: string }[]> {
    const summary = await recoverySummary(this.deps, bankId, customerId);
    return summary.payments.map((p) => ({ paise: p.amountPaise, payee: p.payeeName }));
  }

  private async scheduleEnrolRetry(rt: CallRuntime): Promise<void> {
    await this.deps.queue.send("enrol-retry", { bankId: rt.bankId, customerId: rt.customerId }, { delayMs: rt.settings.enrolRetryHours * MS_PER_HOUR });
  }

  private async audit(bankId: string, callId: string, action: string, after: Record<string, unknown>): Promise<void> {
    await this.deps.prisma.auditLog.create({
      data: { bankId, actor: `voice:call:${callId}`, action, entityType: "Call", entityId: callId, after: toJson(after), createdAt: this.deps.clock.now() },
    });
  }

  private readonly lexicons = new Map<string, Lexicon>();

  /** Lexicons depend only on the fuzzy/scam settings; cache one per combination. */
  private lexiconFor(s: VoiceSettings): Lexicon {
    const key = `${s.fuzzyMinGraphemes}:${s.fuzzyMaxDistance}:${s.scamMinSignals}`;
    let lex = this.lexicons.get(key);
    if (!lex) {
      lex = new Lexicon(s);
      this.lexicons.set(key, lex);
    }
    return lex;
  }

  /** The live (ringing or active) call of a person, if any. */
  currentCallFor(personType: PersonKind, personId: string): { callId: string; state: "ringing" | "active"; flow: RuntimeFlow } | null {
    for (const rt of [...this.runtimes.values()].reverse()) {
      if (rt.personType === personType && rt.personId === personId && rt.state !== "ended") {
        return { callId: rt.callId, state: rt.state, flow: rt.flowId };
      }
    }
    return null;
  }

  isListening(callId: string): boolean {
    return this.runtimes.get(callId)?.session?.state === "listening";
  }

  /**
   * After a process restart, live calls are gone (sessions are in memory). Mark them ended and resume any
   * paused hold so it can still expire (no answer = decline). Never leaves money in limbo.
   */
  async recoverAfterRestart(): Promise<{ orphanedCalls: number; resumedHolds: number }> {
    const { prisma, clock } = this.deps;
    const orphaned = await prisma.call.updateMany({
      where: { status: { in: ["QUEUED", "IN_PROGRESS"] } },
      data: { status: "FAILED", outcome: "SERVER_RESTART", endedAt: clock.now() },
    });
    const paused = await prisma.transaction.findMany({ where: { status: "HELD", holdPausedAt: { not: null } }, select: { id: true, bankId: true } });
    for (const t of paused) await resumeHold(this.deps, t.bankId, t.id).catch(() => undefined);
    if (orphaned.count || paused.length) {
      this.deps.logger.warn({ orphanedCalls: orphaned.count, resumedHolds: paused.length }, "voice: recovered after restart");
    }
    return { orphanedCalls: orphaned.count, resumedHolds: paused.length };
  }

  /** Dev reset / scenario load: hang up every live call and forget it. */
  async resetAll(): Promise<void> {
    await this.idle();
    for (const rt of this.runtimes.values()) {
      if (rt.state !== "ended") await this.opts.telephony.hangup(rt.callId, "RESET").catch(() => undefined);
      rt.state = "ended";
    }
    this.runtimes.clear();
    this.opts.timers.clearAll();
  }

  /** Stop all timers (shutdown / tests). */
  close(): void {
    this.opts.timers.clearAll();
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Dev-only "Simulate noise": force the worst segment to look like no speech (noSpeechProb 0.9). */
function withNoise(r: SttResult): SttResult {
  const segments = r.segments.length ? r.segments : [{ noSpeechProb: 0, avgLogprob: 0 }];
  return { ...r, segments: segments.map((s) => ({ ...s, noSpeechProb: 0.9 })) };
}

function errorCode(err: unknown): string {
  return err instanceof AppError ? err.code : err instanceof Error ? err.name : "error";
}

import type { Language } from "@saavdhan/core";
import { renderLine, type LineRef, type RenderedLine } from "./i18n.js";
import type { Lexicon } from "./lexicon.js";
import { classifyQuality, type Quality } from "./quality.js";
import { SAFE_AT_LOW_QUALITY, resolveIntent, type StepIntent } from "./resolve.js";
import type { VoiceSettings } from "./settings.js";
import type { DetectedLanguage, SttResult } from "./stt.js";
import type { ListenMode } from "./telephony.js";

export type InputMethod = "VOICE" | "KEYPAD";
export type KeypadTarget = StepIntent | { intent: "NAME"; index: number };

/** A transition. No `next` → the call ends. `do` names an action implemented by the host. */
export interface Transition {
  do?: string;
  next?: string;
  outcome?: string;
  /** Shown as a "note" fallback, e.g. "declined for safety". */
  note?: string;
}

/**
 * One declarative step: say → listen → classify → resolve intent → transition.
 * Steps without `expect` are statements: say the lines, then follow `then`.
 */
export interface StepDef<D> {
  say: (d: D) => LineRef[];
  expect?: StepIntent[];
  onIntent?: Partial<Record<StepIntent, Transition>>;
  keypadLine?: (d: D) => LineRef;
  keypad?: (d: D) => Record<string, KeypadTarget>;
  /** Names for the NAME intent (e.g. the customer's contacts). */
  names?: (d: D) => string[];
  /** Any non-noise speech that matched no expected intent. Default: a failed attempt. */
  otherwise?: Transition;
  /** Voice-mode silence. Default: a failed attempt. */
  onSilence?: Transition;
  /** Applied on keypad-mode timeout (and when the step cannot continue). Never moves money. */
  safeDefault?: Transition;
  /** LOW quality for a non-safe intent: read back (default) or count a failure. */
  lowQuality?: "readback" | "failure";
  /** Intents accepted at LOW quality because their transition is itself a read-back. */
  lowQualityAccept?: StepIntent[];
  startInKeypad?: boolean;
  /** Free-text steps: after the allowed failures apply safeDefault instead of keypad mode. */
  noKeypad?: boolean;
  /** Re-entering the step more than this many times applies safeDefault. */
  maxVisits?: number;
  then?: Transition;
}

export interface FlowDef<D> {
  id: string;
  firstStep: string;
  steps: Record<string, StepDef<D>>;
}

export interface TurnInfo {
  stepKey: string;
  intent: StepIntent | null;
  method: InputMethod;
  quality: Quality;
  transcript: string;
  nameIndex?: number;
}

export interface PersonTurn {
  stepKey: string;
  method: InputMethod;
  text: string;
  language: DetectedLanguage;
  quality: Quality;
  intent: StepIntent | null;
  noSpeechProb?: number;
  avgLogprob?: number;
  durationSec?: number;
  fallbackNote: string | null;
}

export interface ActionResult {
  /** Override the transition's next step; null ends the call. */
  next?: string | null;
  /** Pause the dialog (e.g. bridged to family); the host calls resume() later. */
  wait?: boolean;
  outcome?: string;
}

export interface DialogIO {
  say(line: RenderedLine): Promise<void>;
  listen(mode: ListenMode, timeoutMs: number, seq: number): Promise<void>;
  note(text: string): Promise<void>;
  personTurn(turn: PersonTurn): Promise<void>;
  action(name: string, info: TurnInfo, api: { say(ref: LineRef): Promise<void> }): Promise<ActionResult | void>;
  languageChanged(lang: Language): Promise<void>;
  end(outcome: string): Promise<void>;
}

export interface SessionOptions<D> {
  language: Language;
  rate: number;
  bankName: string;
  settings: VoiceSettings;
  lexicon: Lexicon;
  io: DialogIO;
  data: D;
}

export type SpeechInput = { kind: "stt"; result: SttResult } | { kind: "stt_error"; error: string };

type Pseudo =
  | { kind: "readback"; returnTo: string; intent: StepIntent; nameIndex?: number; transcript: string; method: InputMethod }
  | { kind: "langSwitch"; returnTo: string; lang: Language };

export type SessionState = "idle" | "listening" | "busy" | "waiting" | "ended";

export const NOTES = {
  lowReadback: "[low confidence – read back]",
  lowFailure: "[low confidence – asked again]",
  noise: "[noise – asked again]",
  noMatch: "[no match – asked again]",
  silence: "[silence – asked again]",
  keypad: "[switched to keypad]",
  unknownKey: "[unknown key – asked again]",
  sttError: "[speech service error – asked again]",
  sttUnavailable: "[speech service unavailable – keypad]",
  voiceInKeypad: "[keypad mode – voice not clear enough, use keys]",
  langOffer: "[other language – offered to switch]",
} as const;

/**
 * Generic, deterministic dialog engine for one call. All input is serialised through a promise chain,
 * so timers and turns can never interleave. Golden rules enforced here:
 * - every call opens with SAFETY;
 * - unclear / missing input never reaches a money-moving transition (safe defaults only);
 * - LOW quality accepts only REJECT / NO / STOP_ALL directly, everything else is read back.
 */
export class DialogSession<D> {
  private stepKey = "";
  private pseudo: Pseudo | null = null;
  private failures = 0;
  private mode: ListenMode = "voice";
  private speechUnavailable = false;
  private sttErrors = 0;
  private lang: Language;
  private langStreak: { lang: Language | null; count: number } = { lang: null, count: 0 };
  private langSwitchAsked = false;
  private seq = 0;
  private _state: SessionState = "idle";
  private waitingNext: string | null = null;
  private readonly visits = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly flow: FlowDef<D>,
    private readonly opts: SessionOptions<D>,
  ) {
    this.lang = opts.language;
  }

  get state(): SessionState {
    return this._state;
  }
  get language(): Language {
    return this.lang;
  }
  get currentStep(): string {
    return this.pseudo ? `${this.pseudo.kind}:${this.pseudo.returnTo}` : this.stepKey;
  }
  get inputMode(): ListenMode {
    return this.mode;
  }
  get data(): D {
    return this.opts.data;
  }

  /** Run `fn` after everything queued before it. Errors end the call safely. */
  private run(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn).catch(async (err: unknown) => {
      await this.opts.io.note(`[error – call ended safely: ${err instanceof Error ? err.message : "unknown"}]`).catch(() => {});
      await this.finish("ERROR");
    });
    this.chain = next;
    return next;
  }

  /** Resolves when all queued work is done. */
  idle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  start(): Promise<void> {
    return this.run(async () => {
      await this.sayRef({ key: "SAFETY", params: { bankName: this.opts.bankName } });
      await this.enter(this.flow.firstStep);
    });
  }

  onSpeech(input: SpeechInput): Promise<void> {
    return this.run(() => this.handleSpeech(input));
  }

  onDigit(digit: string): Promise<void> {
    return this.run(() => this.handleDigit(digit));
  }

  onTimeout(seq: number): Promise<void> {
    return this.run(() => this.handleTimeout(seq));
  }

  /** Continue after a `wait` action (e.g. the family bridge ended). */
  resume(): Promise<void> {
    return this.run(async () => {
      if (this._state !== "waiting") return;
      const next = this.waitingNext;
      this.waitingNext = null;
      if (next) await this.enter(next);
      else await this.finish("DONE");
    });
  }

  /** End the call from outside (hold expired, hang-up). Optionally say a final line first. */
  abort(outcome: string, finalLine?: LineRef): Promise<void> {
    return this.run(async () => {
      if (this._state === "ended") return;
      if (finalLine) await this.sayRef(finalLine);
      await this.finish(outcome);
    });
  }

  // ------------------------------------------------------------------ internals

  private step(): StepDef<D> {
    if (this.pseudo) return this.pseudoStep(this.pseudo);
    const s = this.flow.steps[this.stepKey];
    if (!s) throw new Error(`Unknown step ${this.stepKey} in flow ${this.flow.id}`);
    return s;
  }

  private pseudoStep(p: Pseudo): StepDef<D> {
    const original = this.flow.steps[p.returnTo]!;
    if (p.kind === "readback") {
      return {
        say: () => [{ key: "LOW_READBACK", params: { transcript: p.transcript } }],
        expect: ["YES", "NO"],
        keypadLine: () => ({ key: "YESNO_KEYPAD" }),
        keypad: () => ({ "1": "YES", "2": "NO" }),
        lowQuality: "failure",
        safeDefault: original.safeDefault,
      };
    }
    return {
      say: () => [{ key: "LANG_SWITCH", params: { language: { languageName: p.lang } } }],
      expect: ["YES", "NO"],
      keypadLine: () => ({ key: "YESNO_KEYPAD" }),
      keypad: () => ({ "1": "YES", "2": "NO" }),
      lowQuality: "failure",
    };
  }

  private async sayRef(ref: LineRef, lang: Language = this.lang): Promise<void> {
    await this.opts.io.say(renderLine(ref, lang, this.opts.rate));
  }

  private async enter(key: string): Promise<void> {
    const s = this.flow.steps[key];
    if (!s) throw new Error(`Unknown step ${key} in flow ${this.flow.id}`);
    const visits = (this.visits.get(key) ?? 0) + 1;
    this.visits.set(key, visits);
    this.stepKey = key;
    this.pseudo = null;
    this.failures = 0;
    if (s.maxVisits !== undefined && visits > s.maxVisits) {
      await this.apply(s.safeDefault ?? {}, this.info(null, "VOICE", "OK", ""));
      return;
    }
    this.mode = s.startInKeypad || this.speechUnavailable ? "keypad" : "voice";
    await this.presentStep();
  }

  private async enterPseudo(p: Pseudo): Promise<void> {
    this.pseudo = p;
    this.failures = 0;
    this.mode = this.speechUnavailable ? "keypad" : "voice";
    await this.presentStep();
  }

  /** Say the step's lines (plus the keypad line in keypad mode) and listen. Statements continue at once. */
  private async presentStep(): Promise<void> {
    const s = this.step();
    const lang = this.pseudo?.kind === "langSwitch" ? this.pseudo.lang : this.lang;
    for (const ref of s.say(this.opts.data)) await this.sayRef(ref, lang);
    if (!s.expect) {
      await this.apply(s.then ?? {}, this.info(null, "VOICE", "OK", ""));
      return;
    }
    if (this.mode === "keypad" && s.keypadLine) await this.sayRef(s.keypadLine(this.opts.data), lang);
    await this.listen();
  }

  private async listen(): Promise<void> {
    this.seq++;
    this._state = "listening";
    const timeout = this.mode === "voice" ? this.opts.settings.silenceTimeoutMs : this.opts.settings.keypadTimeoutMs;
    await this.opts.io.listen(this.mode, timeout, this.seq);
  }

  private info(intent: StepIntent | null, method: InputMethod, quality: Quality, transcript: string, nameIndex?: number): TurnInfo {
    return { stepKey: this.currentStep, intent, method, quality, transcript, ...(nameIndex !== undefined ? { nameIndex } : {}) };
  }

  private async handleSpeech(input: SpeechInput): Promise<void> {
    if (this._state !== "listening") return;
    this._state = "busy";
    const s = this.step();
    const io = this.opts.io;

    if (input.kind === "stt_error") {
      this.sttErrors++;
      const unavailable = this.sttErrors >= this.opts.settings.sttFailuresBeforeKeypad;
      await io.personTurn({
        stepKey: this.currentStep,
        method: "VOICE",
        text: "",
        language: "other",
        quality: "NOISE",
        intent: null,
        fallbackNote: unavailable ? NOTES.sttUnavailable : NOTES.sttError,
      });
      if (!unavailable) return this.fail(NOTES.sttError, true);
      this.speechUnavailable = true;
      await io.note(NOTES.sttUnavailable);
      if (s.noKeypad || !s.keypadLine) return this.applySafeDefault();
      this.mode = "keypad";
      await this.sayRef(s.keypadLine(this.opts.data));
      return this.listen();
    }

    this.sttErrors = 0;
    const r = input.result;
    const quality = classifyQuality(r, this.opts.settings);
    const metrics = {
      noSpeechProb: Math.max(0, ...r.segments.map((x) => x.noSpeechProb)),
      avgLogprob: r.segments.length ? Math.min(...r.segments.map((x) => x.avgLogprob)) : 0,
      durationSec: r.durationSec,
    };
    const expect = s.expect ?? [];
    let intent: StepIntent | null = null;
    let nameIndex: number | undefined;
    if (quality !== "NOISE") {
      if (expect.includes("TEXT")) {
        intent = "TEXT";
      } else {
        const names = s.names?.(this.opts.data) ?? [];
        const idx = expect.includes("NAME") && names.length ? this.opts.lexicon.matchName(r.text, names) : null;
        if (idx !== null) nameIndex = idx;
        intent = resolveIntent(this.opts.lexicon.matchIntents(r.text).intents, expect, { name: idx !== null });
      }
    }
    this.trackLanguage(r.language, quality);

    const turn = (fallbackNote: string | null): PersonTurn => ({
      stepKey: this.currentStep,
      method: "VOICE",
      text: r.text,
      language: r.language,
      quality,
      intent,
      ...metrics,
      fallbackNote,
    });

    // Keypad mode still accepts clear (OK) speech; anything else waits for keys.
    if (this.mode === "keypad" && (quality !== "OK" || intent === null)) {
      await io.personTurn(turn(NOTES.voiceInKeypad));
      await io.note(NOTES.voiceInKeypad);
      return this.listen();
    }

    if (quality === "NOISE") {
      await io.personTurn(turn(NOTES.noise));
      return this.fail(NOTES.noise, true);
    }

    if (intent === null) {
      if (this.shouldOfferLanguageSwitch()) {
        await io.personTurn(turn(NOTES.langOffer));
        await io.note(NOTES.langOffer);
        this.langSwitchAsked = true;
        return this.enterPseudo({ kind: "langSwitch", returnTo: this.pseudo?.returnTo ?? this.stepKey, lang: this.langStreak.lang! });
      }
      if (s.otherwise) {
        await io.personTurn(turn(null));
        return this.apply(s.otherwise, this.info(null, "VOICE", quality, r.text));
      }
      await io.personTurn(turn(NOTES.noMatch));
      return this.fail(NOTES.noMatch, true);
    }

    if (quality === "LOW" && !SAFE_AT_LOW_QUALITY.has(intent) && !s.lowQualityAccept?.includes(intent)) {
      if ((s.lowQuality ?? "readback") === "failure" || this.pseudo) {
        await io.personTurn(turn(NOTES.lowFailure));
        return this.fail(NOTES.lowFailure, true);
      }
      await io.personTurn(turn(NOTES.lowReadback));
      await io.note(NOTES.lowReadback);
      return this.enterPseudo({ kind: "readback", returnTo: this.stepKey, intent, nameIndex, transcript: r.text, method: "VOICE" });
    }

    await io.personTurn(turn(null));
    return this.handleIntent(intent, this.info(intent, "VOICE", quality, r.text, nameIndex));
  }

  private async handleDigit(digit: string): Promise<void> {
    if (this._state !== "listening") return;
    this._state = "busy";
    const s = this.step();
    const target = s.keypad?.(this.opts.data)[digit];
    const intent: StepIntent | null = target === undefined ? null : typeof target === "string" ? target : target.intent;
    const nameIndex = target !== undefined && typeof target !== "string" ? target.index : undefined;
    await this.opts.io.personTurn({
      stepKey: this.currentStep,
      method: "KEYPAD",
      text: digit,
      language: "other",
      quality: "OK",
      intent,
      fallbackNote: intent === null ? NOTES.unknownKey : null,
    });
    if (intent === null) return this.fail(NOTES.unknownKey, true);
    return this.handleIntent(intent, this.info(intent, "KEYPAD", "OK", digit, nameIndex));
  }

  private async handleTimeout(seq: number): Promise<void> {
    if (seq !== this.seq || this._state !== "listening") return;
    this._state = "busy";
    const s = this.step();
    if (this.mode === "voice") {
      if (s.onSilence) return this.apply(s.onSilence, this.info(null, "VOICE", "NOISE", ""));
      return this.fail(NOTES.silence, false);
    }
    return this.applySafeDefault();
  }

  private async applySafeDefault(): Promise<void> {
    const s = this.step();
    if (this.pseudo?.kind === "langSwitch") return this.backToStep();
    const t = s.safeDefault ?? {};
    await this.opts.io.note(`[timeout – ${t.note ?? "safe default"}]`);
    return this.apply(t, this.info(null, this.mode === "keypad" ? "KEYPAD" : "VOICE", "NOISE", ""));
  }

  /** A failed attempt: reprompt, or switch to keypad after `failuresBeforeKeypad` failures. */
  private async fail(note: string, _turnRecorded: boolean): Promise<void> {
    const s = this.step();
    const io = this.opts.io;
    await io.note(note);
    this.failures++;
    if (this.mode === "keypad") {
      if (s.keypadLine) await this.sayRef(s.keypadLine(this.opts.data));
      return this.listen();
    }
    if (this.failures >= this.opts.settings.failuresBeforeKeypad) {
      if (s.noKeypad || !s.keypadLine) return this.applySafeDefault();
      await io.note(NOTES.keypad);
      this.mode = "keypad";
      await this.sayRef(s.keypadLine(this.opts.data));
      return this.listen();
    }
    await this.sayRef({ key: "REPROMPT" });
    return this.listen();
  }

  private trackLanguage(detected: DetectedLanguage, quality: Quality): void {
    if (quality === "NOISE" || detected === "other") return;
    if (detected === this.lang) {
      this.langStreak = { lang: null, count: 0 };
      return;
    }
    this.langStreak =
      this.langStreak.lang === detected ? { lang: detected, count: this.langStreak.count + 1 } : { lang: detected, count: 1 };
  }

  private shouldOfferLanguageSwitch(): boolean {
    return (
      !this.langSwitchAsked &&
      this.pseudo === null &&
      this.langStreak.lang !== null &&
      this.langStreak.count >= this.opts.settings.langSwitchConsecutive
    );
  }

  private async backToStep(): Promise<void> {
    const key = this.pseudo?.returnTo ?? this.stepKey;
    this.pseudo = null;
    this.stepKey = key;
    this.failures = 0;
    this.mode = this.speechUnavailable ? "keypad" : "voice";
    await this.presentStep();
  }

  private async handleIntent(intent: StepIntent, info: TurnInfo): Promise<void> {
    const p = this.pseudo;
    if (p?.kind === "readback") {
      if (intent !== "YES") return this.backToStep();
      // Confirmed: act on the original intent as if heard clearly.
      this.pseudo = null;
      this.stepKey = p.returnTo;
      const original = this.step();
      const t = original.onIntent?.[p.intent];
      if (!t) return this.backToStep();
      return this.apply(t, { ...info, stepKey: p.returnTo, intent: p.intent, quality: "OK", transcript: p.transcript, nameIndex: p.nameIndex, method: info.method });
    }
    if (p?.kind === "langSwitch") {
      if (intent === "YES") {
        this.lang = p.lang;
        await this.opts.io.languageChanged(p.lang);
      }
      return this.backToStep();
    }
    const t = this.step().onIntent?.[intent];
    if (!t) return this.fail(NOTES.noMatch, false);
    return this.apply(t, info);
  }

  private async apply(t: Transition, info: TurnInfo): Promise<void> {
    this._state = "busy";
    if (t.note) await this.opts.io.note(`[${t.note}]`);
    let next: string | null | undefined = t.next;
    let outcome = t.outcome;
    if (t.do) {
      const res = await this.opts.io.action(t.do, info, { say: (ref) => this.sayRef(ref) });
      // The action may have ended the call (e.g. the hold expired meanwhile).
      if ((this._state as SessionState) === "ended") return;
      if (res) {
        if (res.outcome) outcome = res.outcome;
        if (res.wait) {
          this._state = "waiting";
          this.waitingNext = res.next === undefined ? (next ?? null) : res.next;
          return;
        }
        if (res.next !== undefined) next = res.next;
      }
    }
    if (next) return this.enter(next);
    return this.finish(outcome ?? this.stepKey);
  }

  private async finish(outcome: string): Promise<void> {
    if (this._state === "ended") return;
    this._state = "ended";
    await this.opts.io.end(outcome);
  }
}

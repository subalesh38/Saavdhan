import { describe, expect, it } from "vitest";
import {
  DEFAULT_VOICE_SETTINGS,
  DialogSession,
  Lexicon,
  buildFlows,
  type ActionResult,
  type DialogIO,
  type FlowData,
  type FlowId,
  type PersonTurn,
  type RenderedLine,
  type SttResult,
  type TurnInfo,
} from "../src/index.js";

const settings = { ...DEFAULT_VOICE_SETTINGS };
const lexicon = new Lexicon(settings);
const flows = buildFlows(settings);

class FakeIO implements DialogIO {
  said: RenderedLine[] = [];
  notes: string[] = [];
  turns: PersonTurn[] = [];
  listens: { mode: string; timeoutMs: number; seq: number }[] = [];
  actions: { name: string; info: TurnInfo }[] = [];
  ended: string | null = null;
  languages: string[] = [];
  constructor(private readonly impl: (name: string, info: TurnInfo) => ActionResult | void = () => undefined) {}
  async say(line: RenderedLine) {
    this.said.push(line);
  }
  async listen(mode: "voice" | "keypad", timeoutMs: number, seq: number) {
    this.listens.push({ mode, timeoutMs, seq });
  }
  async note(text: string) {
    this.notes.push(text);
  }
  async personTurn(t: PersonTurn) {
    this.turns.push(t);
  }
  async action(name: string, info: TurnInfo) {
    this.actions.push({ name, info });
    return this.impl(name, info);
  }
  async languageChanged(lang: "hi" | "ta" | "te" | "mr" | "en") {
    this.languages.push(lang);
  }
  async end(outcome: string) {
    this.ended = outcome;
  }
  keys() {
    return this.said.map((l) => l.key);
  }
  lastListen() {
    return this.listens[this.listens.length - 1]!;
  }
}

const data: FlowData = {
  bankName: "Sahyadri Bank",
  name: "Suresh",
  tpName: "Neha",
  contacts: [
    { id: "c1", name: "Neha Kulkarni" },
    { id: "c2", name: "Rahul Kulkarni" },
  ],
  amountPaise: 6_000_000,
  payee: "Ruby Hall Clinic",
  payeeAgeDays: null,
  recoverList: [],
};

function session(flow: FlowId, io: FakeIO, language: "hi" | "ta" | "te" | "mr" | "en" = "hi") {
  return new DialogSession(flows[flow], { language, rate: 1, bankName: "Sahyadri Bank", settings, lexicon, io, data: structuredClone(data) });
}

const speech = (text: string, o: Partial<SttResult> & { nsp?: number; lp?: number } = {}): { kind: "stt"; result: SttResult } => ({
  kind: "stt",
  result: {
    text,
    language: o.language ?? "hi",
    durationSec: o.durationSec ?? 1.2,
    segments: [{ noSpeechProb: o.nsp ?? 0.02, avgLogprob: o.lp ?? -0.2 }],
  },
});

describe("dialog engine", () => {
  it("every call opens with SAFETY", async () => {
    for (const id of Object.keys(flows) as FlowId[]) {
      const io = new FakeIO();
      await session(id, io).start();
      expect(io.said[0]?.key, id).toBe("SAFETY");
    }
  });

  it("manjoor → read-back → haan manjoor → approve", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech(speech("manjoor"));
    expect(io.keys()).toEqual(["SAFETY", "DECISION_ASK", "APPROVE_READBACK"]);
    expect(io.actions).toEqual([]);
    await s.onSpeech(speech("haan manjoor"));
    expect(io.actions.map((a) => a.name)).toEqual(["approve"]);
    expect(io.actions[0]!.info).toMatchObject({ stepKey: "APPROVE_READBACK", quality: "OK", method: "VOICE" });
    expect(io.ended).toBe("APPROVED");
  });

  it("noise twice → keypad → 2 rejects", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech(speech("haan", { nsp: 0.9 }));
    expect(io.keys().at(-1)).toBe("REPROMPT");
    await s.onSpeech(speech("haan", { nsp: 0.9 }));
    expect(io.notes).toEqual(["[noise – asked again]", "[noise – asked again]", "[switched to keypad]"]);
    expect(io.keys().at(-1)).toBe("DECISION_KEYPAD");
    expect(io.lastListen()).toMatchObject({ mode: "keypad", timeoutMs: 15_000 });
    await s.onDigit("2");
    expect(io.actions.map((a) => a.name)).toEqual(["reject"]);
    expect(io.actions[0]!.info.method).toBe("KEYPAD");
  });

  it("keypad timeout → safe default, never approve", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onTimeout(io.lastListen().seq);
    await s.onTimeout(io.lastListen().seq);
    expect(s.inputMode).toBe("keypad");
    await s.onTimeout(io.lastListen().seq);
    expect(io.actions).toEqual([]);
    expect(io.notes).toContain("[timeout – declined for safety]");
    expect(io.keys().at(-1)).toBe("TIMEOUT_TP");
    expect(io.ended).toBe("NO_DECISION");
  });

  it("stale timers are ignored", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    const first = io.lastListen().seq;
    await s.onSpeech(speech("blah blah"));
    await s.onTimeout(first);
    expect(io.notes).toEqual(["[no match – asked again]"]);
  });

  it("LOW quality: roko accepted at once, manjoor only read back", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech(speech("roko", { lp: -1.6 }));
    expect(io.actions.map((a) => a.name)).toEqual(["reject"]);

    const io2 = new FakeIO();
    const s2 = session("DECISION", io2);
    await s2.start();
    await s2.onSpeech(speech("manjoor", { lp: -1.6 }));
    expect(io2.keys().at(-1)).toBe("APPROVE_READBACK");
    // A LOW-quality "haan" at the read-back is a failure, not an approval.
    await s2.onSpeech(speech("haan manjoor", { lp: -1.6 }));
    expect(io2.actions).toEqual([]);
    expect(io2.notes).toContain("[low confidence – asked again]");
  });

  it("LOW quality TALK is read back before bridging", async () => {
    const io = new FakeIO(() => ({ wait: true }));
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech(speech("baat karao", { lp: -1.4 }));
    expect(io.keys().at(-1)).toBe("LOW_READBACK");
    expect(io.notes).toContain("[low confidence – read back]");
    await s.onDigit("1");
    expect(io.actions.map((a) => a.name)).toEqual(["bridge"]);
    expect(s.state).toBe("waiting");
  });

  it("speech-service errors twice → keypad with note", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech({ kind: "stt_error", error: "timeout" });
    await s.onSpeech({ kind: "stt_error", error: "timeout" });
    expect(io.notes).toContain("[speech service unavailable – keypad]");
    expect(io.lastListen().mode).toBe("keypad");
  });

  it("silence hallucination is NOISE", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io);
    await s.start();
    await s.onSpeech(speech("Thank you for watching", { language: "en" }));
    expect(io.turns[0]).toMatchObject({ quality: "NOISE", fallbackNote: "[noise – asked again]" });
  });

  it("other language twice → LANG_SWITCH once → yes switches", async () => {
    const io = new FakeIO();
    const s = session("DECISION", io, "hi");
    await s.start();
    await s.onSpeech(speech("enna solreenga", { language: "ta" }));
    await s.onSpeech(speech("enna aachu", { language: "ta" }));
    expect(io.keys().at(-1)).toBe("LANG_SWITCH");
    expect(io.said.at(-1)!.lang).toBe("ta");
    await s.onSpeech(speech("aama", { language: "ta" }));
    expect(io.languages).toEqual(["ta"]);
    expect(io.said.at(-1)).toMatchObject({ key: "DECISION_ASK", lang: "ta" });
    // Not offered again.
    await s.onSpeech(speech("blah", { language: "te" }));
    await s.onSpeech(speech("blah", { language: "te" }));
    expect(io.keys().filter((k) => k === "LANG_SWITCH")).toHaveLength(1);
  });

  it("ENROL: misheard 'Nena' matches Neha; 'no' → keypad choice", async () => {
    const io = new FakeIO((name, info) => {
      if (name === "chooseContact") s.data.chosen = info.nameIndex;
    });
    const s = session("ENROL_SENIOR", io, "mr");
    await s.start();
    await s.onSpeech(speech("Nena", { language: "mr" }));
    expect(io.said.at(-1)).toMatchObject({ key: "ENROL_READBACK" });
    expect(io.said.at(-1)!.text).toContain("Neha");
    await s.onSpeech(speech("nako", { language: "mr" }));
    expect(io.keys().at(-1)).toBe("ENROL_KEYPAD");
    await s.onDigit("2");
    expect(io.said.at(-1)!.text).toContain("Rahul");
    await s.onDigit("1");
    expect(io.actions.map((a) => a.name)).toEqual(["chooseContact", "chooseContact", "nominate"]);
    expect(io.ended).toBe("TP_NOMINATED");
  });

  it("WARNING accepts any speech; silence twice → safe default", async () => {
    const io = new FakeIO(() => ({ next: "SCAM" }));
    const s = session("WARNING", io, "mr");
    await s.start();
    await s.onSpeech(speech("ग्रुप मध्ये trading tips मिळतात", { language: "mr", lp: -1.3 }));
    expect(io.actions[0]).toMatchObject({ name: "warnAnswer", info: { intent: "TEXT", transcript: "ग्रुप मध्ये trading tips मिळतात" } });
    expect(io.ended).toBe("SCAM_LIKELY");

    const io2 = new FakeIO();
    const s2 = session("WARNING", io2);
    await s2.start();
    await s2.onTimeout(io2.lastListen().seq);
    await s2.onTimeout(io2.lastListen().seq);
    expect(io2.actions.map((a) => a.name)).toEqual(["warnNoAnswer"]);
    expect(io2.ended).toBe("NO_ANSWER");
  });

  it("STOP_RECOVER: LOW quality band kara still stops all; repeat re-reads", async () => {
    const io = new FakeIO();
    const s = session("STOP_RECOVER", io, "mr");
    await s.start();
    await s.onSpeech(speech("band kara", { lp: -1.5, language: "mr" }));
    expect(io.actions.map((a) => a.name)).toEqual(["stopAll"]);
    expect(io.keys()).toEqual(["SAFETY", "STOP_INFORM", "STOP_DONE", "RECOVER"]);
    await s.onSpeech(speech("punha", { language: "mr" }));
    expect(io.keys().at(-1)).toBe("RECOVER");
    await s.onDigit("1");
    expect(io.actions.map((a) => a.name)).toEqual(["stopAll", "sendListToTp"]);
    expect(io.ended).toBe("LIST_SENT");
  });

  it("16. same inputs give identical turns and outcome", async () => {
    const run = async () => {
      const io = new FakeIO(() => ({ wait: false }));
      const s = session("DECISION", io, "ta");
      await s.start();
      await s.onSpeech(speech("approve pannunga… illa, venaam", { language: "ta" }));
      return { said: io.said, turns: io.turns, notes: io.notes, actions: io.actions, ended: io.ended };
    };
    const a = await run();
    expect(a.actions.map((x) => x.name)).toEqual(["reject"]);
    expect(await run()).toEqual(a);
  });
});

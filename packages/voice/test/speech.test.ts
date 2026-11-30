import { describe, expect, it } from "vitest";
import {
  DEFAULT_VOICE_SETTINGS,
  FakeSttProvider,
  LANGUAGE_PACKS,
  LINE_KEYS,
  WhisperSttProvider,
  classifyQuality,
  displayAmount,
  envNameFor,
  loadVoiceSettings,
  mapWhisperLanguage,
  normalize,
  placeholders,
  renderLine,
  spokenAmount,
  type SttResult,
} from "../src/index.js";

const s = DEFAULT_VOICE_SETTINGS;
const r = (text: string, noSpeechProb = 0.01, avgLogprob = -0.2, durationSec = 1.5): SttResult => ({
  text,
  language: "hi",
  durationSec,
  segments: [{ noSpeechProb, avgLogprob }],
});

describe("speech quality", () => {
  it("NOISE for empty, short, no-speech and hallucinations", () => {
    expect(classifyQuality(r(""), s)).toBe("NOISE");
    expect(classifyQuality(r("roko", 0.01, -0.2, 0.3), s)).toBe("NOISE");
    expect(classifyQuality(r("roko", 0.9), s)).toBe("NOISE");
    expect(classifyQuality(r("Thank you for watching!"), s)).toBe("NOISE");
    expect(classifyQuality(r("Please subscribe."), s)).toBe("NOISE");
  });
  it("uses the worst segment", () => {
    const multi: SttResult = { ...r("haan roko"), segments: [{ noSpeechProb: 0.1, avgLogprob: -0.2 }, { noSpeechProb: 0.2, avgLogprob: -1.4 }] };
    expect(classifyQuality(multi, s)).toBe("LOW");
  });
  it("LOW below -1.0 avg logprob, else OK", () => {
    expect(classifyQuality(r("roko", 0.01, -1.5), s)).toBe("LOW");
    expect(classifyQuality(r("roko"), s)).toBe("OK");
  });
});

describe("speech-to-text", () => {
  it("maps Whisper language names", () => {
    expect(mapWhisperLanguage("hindi")).toBe("hi");
    expect(mapWhisperLanguage("Tamil")).toBe("ta");
    expect(mapWhisperLanguage("telugu")).toBe("te");
    expect(mapWhisperLanguage("marathi")).toBe("mr");
    expect(mapWhisperLanguage("english")).toBe("en");
    expect(mapWhisperLanguage("bengali")).toBe("other");
    expect(mapWhisperLanguage(undefined)).toBe("other");
  });

  it("Whisper: sends verbose_json + prompt, parses segments, retries once then fails", async () => {
    const requests: FormData[] = [];
    let calls = 0;
    const ok = new WhisperSttProvider({
      apiKey: "k",
      timeoutMs: 1000,
      retries: 1,
      maxBytes: 100,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        requests.push(init.body as FormData);
        return new Response(JSON.stringify({ text: " roko ", language: "hindi", duration: 1.2, segments: [{ no_speech_prob: 0.02, avg_logprob: -0.3 }] }));
      }) as unknown as typeof fetch,
    });
    const res = await ok.transcribe(new Uint8Array([1, 2]), { promptHint: "Neha, roko" });
    expect(res).toEqual({ text: "roko", language: "hi", durationSec: 1.2, segments: [{ noSpeechProb: 0.02, avgLogprob: -0.3 }] });
    expect(requests[0]!.get("model")).toBe("whisper-1");
    expect(requests[0]!.get("response_format")).toBe("verbose_json");
    expect(requests[0]!.get("prompt")).toBe("Neha, roko");

    const failing = new WhisperSttProvider({
      apiKey: "k",
      timeoutMs: 1000,
      retries: 1,
      maxBytes: 100,
      fetchImpl: (async () => {
        calls++;
        return new Response("err", { status: 500 });
      }) as unknown as typeof fetch,
    });
    await expect(failing.transcribe(new Uint8Array([1]), { promptHint: "" })).rejects.toThrow(/HTTP 500/);
    expect(calls).toBe(2);
    await expect(failing.transcribe(new Uint8Array(101), { promptHint: "" })).rejects.toThrow(/too large/);
  });

  it("Fake provider returns fixtures, errors and typed text", async () => {
    const fake = new FakeSttProvider({ f1: r("roko"), boom: { error: "timeout" } });
    expect((await fake.transcribe(new Uint8Array(), { promptHint: "", fixtureId: "f1" })).text).toBe("roko");
    await expect(fake.transcribe(new Uint8Array(), { promptHint: "", fixtureId: "boom" })).rejects.toThrow();
    expect((await fake.transcribe(new TextEncoder().encode("haan"), { promptHint: "" })).text).toBe("haan");
  });
});

describe("spoken lines", () => {
  it("every language has every line with the same placeholders", () => {
    for (const [lang, pack] of Object.entries(LANGUAGE_PACKS)) {
      for (const key of LINE_KEYS) {
        const t = pack.lines[key];
        expect(t, `${lang} ${key}`).toBeTypeOf("string");
        expect(placeholders(t), `${lang} ${key}`).toEqual(placeholders(LANGUAGE_PACKS.en.lines[key]));
      }
      expect(Object.keys(pack.lines).sort()).toEqual([...LINE_KEYS].sort());
    }
  });

  it("15b. no line except SAFETY mentions OTP, PIN or password in any language", () => {
    const forbidden = ["otp", "pin", "password", "ओटीपी", "पिन", "पासवर्ड", "ओ टी पी", "ஓடிபி", "பின்", "பாஸ்வேர்ட்", "கடவுச்சொல்", "ఓటీపీ", "పిన్", "పాస్‌వర్డ్", "పాస్వర్డ్"].map(normalize);
    for (const [lang, pack] of Object.entries(LANGUAGE_PACKS)) {
      for (const [key, text] of Object.entries(pack.lines)) {
        const words = normalize(text).split(" ");
        const hit = forbidden.filter((f) => words.some((w) => w === f || w.startsWith(f)));
        if (key === "SAFETY") expect(hit.length, `${lang} SAFETY must mention them`).toBeGreaterThanOrEqual(2);
        else expect(hit, `${lang} ${key}`).toEqual([]);
      }
    }
  });

  it("speaks amounts the Indian way and displays ₹ with lakh grouping", () => {
    expect(spokenAmount(20_000_000, "en")).toBe("two lakh rupees");
    expect(spokenAmount(4_500_000, "en")).toBe("forty-five thousand rupees");
    expect(spokenAmount(13_500_000, "en")).toBe("one lakh thirty-five thousand rupees");
    expect(spokenAmount(12_345_600, "en")).toBe("one lakh twenty-three thousand four hundred fifty-six rupees");
    expect(spokenAmount(20_000_000, "hi")).toBe("2 लाख रुपये");
    expect(spokenAmount(13_500_000, "ta")).toBe("1 லட்சம் 35 ஆயிரம் ரூபாய்");
    expect(displayAmount(20_000_000)).toBe("₹2,00,000");
    expect(displayAmount(4_000_050)).toBe("₹40,000.50");
  });

  it("renders nested lines, lists and language names", () => {
    const line = renderLine(
      {
        key: "DECISION_ASK",
        params: {
          tpName: "Neha",
          name: "Suresh",
          amount: { paise: 6_000_000 },
          payee: "Ruby Hall Clinic",
          payeeAge: { line: { key: "PAYEE_AGE_NEW" } },
          saidLine: "",
        },
      },
      "en",
      1,
    );
    expect(line.text).toContain("sixty thousand rupees to Ruby Hall Clinic. This is a brand-new account. Say approve");
    expect(line.display).toContain("₹60,000");
    const list = renderLine({ key: "RECOVER", params: { tpName: "Neha", list: { items: [{ paise: 4_000_000, payee: "A" }, { paise: 4_500_000, payee: "B" }] } } }, "en", 0.9);
    expect(list.display).toContain("₹40,000 to A; ₹45,000 to B");
    expect(list.rate).toBe(0.9);
    expect(renderLine({ key: "LANG_SWITCH", params: { language: { languageName: "ta" } } }, "ta", 1).text).toContain("தமிழ்");
    expect(() => renderLine({ key: "WARN_ASK" }, "hi", 1)).toThrow(/needs \{name\}/);
  });
});

describe("settings", () => {
  it("loads overrides from VOICE_* env vars", () => {
    expect(envNameFor("silenceTimeoutMs")).toBe("VOICE_SILENCE_TIMEOUT_MS");
    const v = loadVoiceSettings({ VOICE_SILENCE_TIMEOUT_MS: "5000", VOICE_STORE_AUDIO: "true" });
    expect(v.silenceTimeoutMs).toBe(5000);
    expect(v.storeAudio).toBe(true);
    expect(v.keypadTimeoutMs).toBe(15_000);
    expect(() => loadVoiceSettings({ VOICE_RING_TIMEOUT_MS: "abc" })).toThrow();
  });
});

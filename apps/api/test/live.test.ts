import { afterAll, afterEach, describe, expect, it } from "vitest";
import { DEFAULT_VOICE_SETTINGS } from "@saavdhan/voice";
import { parseWords } from "../../../scripts/launch.js";
import { loadEnv } from "../src/config.js";
import { AudioStore, OpenRouterSttProvider, OpenRouterTtsProvider, pcmToWav, type OpenRouterAudioClient } from "../src/voice/openrouter.js";
import { answer, createTestContext, disconnectShared, neha, pay, phoneEvents, ringing, rs, senior, type TestContext } from "./helpers.js";

const RUBY = { name: "Ruby Hall Clinic", accountRef: "RUBY-1" };
const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/** Fake OpenRouter: transcribes the audio bytes as text (so tests can "speak" words), returns 4 bytes of PCM. */
function fakeOpenRouter(opts: { failTts?: boolean; language?: string | undefined } = {}) {
  const calls = { stt: [] as unknown[], tts: [] as unknown[] };
  const client: OpenRouterAudioClient = {
    tts: {
      async createSpeech(req) {
        calls.tts.push(req);
        if (opts.failTts) throw Object.assign(new Error("boom"), { name: "BadRequestResponseError" });
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array([1, 0, 2, 0]));
            c.close();
          },
        });
      },
    },
    stt: {
      async createTranscription(req) {
        calls.stt.push(req);
        const text = Buffer.from(req.sttRequest.inputAudio.data, "base64").toString("utf8");
        return { text, language: "language" in opts ? opts.language : "hindi", duration: 1.4, segments: [{ noSpeechProb: 0.02, avgLogprob: -0.2 }] };
      },
    },
  };
  return { client, calls };
}

let ctx: TestContext | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});
afterAll(disconnectShared);

describe("start words", () => {
  it("pnpm simulation run / pnpm voice wake up", () => {
    expect(parseWords(["simulation", "run"])).toBe("simulation");
    expect(parseWords(["voice", "wake", "up"])).toBe("live");
    expect(parseWords(["Voice", "Wake", "Up"])).toBe("live");
    expect(parseWords(["voice"])).toBeNull();
    expect(parseWords(["simulation"])).toBeNull();
    expect(parseWords(["run"])).toBeNull();
  });
});

describe("live mode configuration", () => {
  it("refuses to start without OPENROUTER_API_KEY", () => {
    expect(() => loadEnv({ APP_MODE: "live", OPENROUTER_API_KEY: "" })).toThrow(/requires OPENROUTER_API_KEY/);
    expect(loadEnv({ APP_MODE: "live", OPENROUTER_API_KEY: "or-key" }).APP_MODE).toBe("live");
    expect(loadEnv({ APP_MODE: "simulation", OPENROUTER_API_KEY: "" }).APP_MODE).toBe("simulation");
  });
});

describe("OpenRouter providers", () => {
  it("speech-to-text: sends webm as base64 with verbose_json and maps segments for the quality gate", async () => {
    const { client, calls } = fakeOpenRouter();
    const stt = new OpenRouterSttProvider(client, { model: "openai/whisper-large-v3", retries: 1, maxBytes: 1000, zdr: true });
    const r = await stt.transcribe(new TextEncoder().encode("roko"), { promptHint: "Neha, roko" });
    expect(r).toEqual({ text: "roko", language: "hi", durationSec: 1.4, segments: [{ noSpeechProb: 0.02, avgLogprob: -0.2 }] });
    expect(calls.stt[0]).toMatchObject({
      sttRequest: { model: "openai/whisper-large-v3", inputAudio: { format: "webm" }, responseFormat: "verbose_json", prompt: "Neha, roko", provider: { zdr: true } },
    });
    await expect(stt.transcribe(new Uint8Array(1001), { promptHint: "" })).rejects.toThrow(/too large/);
  });

  it("speech-to-text: retries once, then reports a speech-service error", async () => {
    let n = 0;
    const client = {
      tts: { createSpeech: async () => new ReadableStream<Uint8Array>() },
      stt: {
        createTranscription: async () => {
          n++;
          throw new Error("down");
        },
      },
    } as OpenRouterAudioClient;
    const stt = new OpenRouterSttProvider(client, { model: "m", retries: 1, maxBytes: 1000, zdr: false });
    await expect(stt.transcribe(new Uint8Array([1]), { promptHint: "" })).rejects.toMatchObject({ name: "SttError", kind: "api" });
    expect(n).toBe(2);
  });

  it("text-to-speech: PCM from OpenRouter becomes a playable WAV", async () => {
    const { client, calls } = fakeOpenRouter();
    const store = new AudioStore();
    const tts = new OpenRouterTtsProvider(client, { model: "heygen/heygen-voice-1-turbo:free", voice: "nadine", sampleRate: 44_100, zdr: false }, store, silentLogger);
    const out = await tts.prepare({ key: "SAFETY", lang: "hi", text: "नमस्ते", display: "नमस्ते", rate: 1 });
    expect(out.audioUrl).toMatch(/^\/v1\/tts\/[0-9a-f-]{36}\.wav$/);
    expect(calls.tts[0]).toMatchObject({ speechRequest: { model: "heygen/heygen-voice-1-turbo:free", voice: "nadine", responseFormat: "pcm", input: "नमस्ते" } });
    const wav = await store.get(out.audioUrl!.slice(8, 44))!;
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(44_100);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.length).toBe(44 + 4);
  });

  it("pcmToWav writes a correct header", () => {
    const wav = pcmToWav(new Uint8Array(10), 24_000);
    expect(wav.readUInt32LE(4)).toBe(36 + 10);
    expect(wav.readUInt32LE(28)).toBe(48_000);
    expect(wav.readUInt32LE(40)).toBe(10);
  });
});

describe("live mode end to end (fake OpenRouter)", () => {
  async function live(o: Parameters<typeof fakeOpenRouter>[0] = {}) {
    const fake = fakeOpenRouter(o);
    ctx = await createTestContext({ envOverrides: { APP_MODE: "live", OPENROUTER_API_KEY: "or-test" }, openRouter: fake.client });
    return { c: ctx, fake };
  }

  it("calls speak with server audio; the person's speech is understood through OpenRouter; roko declines", async () => {
    const { c } = await live();
    expect((await c.app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ mode: "live", stt: "openrouter", tts: "openrouter" });
    const held = await pay(c, RUBY, rs(60_000));
    const callId = await answer(c, neha(c));
    const say = phoneEvents(c, neha(c), callId).find((e) => e.type === "say") as { audioUrl?: string; key: string };
    expect(say.key).toBe("SAFETY");
    expect(say.audioUrl).toMatch(/^\/v1\/tts\/.+\.wav$/);
    const audio = await c.app.inject({ method: "GET", url: say.audioUrl! });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers["content-type"]).toBe("audio/wav");
    expect(audio.rawPayload.subarray(0, 4).toString("ascii")).toBe("RIFF");

    const token = (ringing(c, neha(c)) as { callToken: string }).callToken;
    const b = "----x";
    const body = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="t.webm"\r\nContent-Type: audio/webm\r\n\r\n`),
      Buffer.from("roko"),
      Buffer.from(`\r\n--${b}--\r\n`),
    ]);
    const turn = await c.app.inject({ method: "POST", url: `/v1/calls/${callId}/turns/audio`, headers: { "content-type": `multipart/form-data; boundary=${b}`, "x-call-token": token }, payload: body });
    expect(turn.json().turn).toMatchObject({ text: "roko", intent: "REJECT", quality: "OK", language: "hi" });
    await c.settle();
    expect((await c.api("GET", `/v1/payments/${held.body.transactionId}`)).body.status).toBe("DECLINED");
  });

  it("detects the language from the words when the speech service does not report it", async () => {
    const { c } = await live({ language: undefined });
    await pay(c, RUBY, rs(60_000));
    const callId = await answer(c, neha(c));
    const token = (ringing(c, neha(c)) as { callToken: string }).callToken;
    const b = "----y";
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="t.webm"\r\nContent-Type: audio/webm\r\n\r\n`), Buffer.from("venaam"), Buffer.from(`\r\n--${b}--\r\n`)]);
    const turn = await c.app.inject({ method: "POST", url: `/v1/calls/${callId}/turns/audio`, headers: { "content-type": `multipart/form-data; boundary=${b}`, "x-call-token": token }, payload: body });
    expect(turn.json().turn).toMatchObject({ intent: "REJECT", language: "ta" });
  });

  it("if text-to-speech fails, the audio URL answers 502 and the phone falls back to the browser voice", async () => {
    const { c } = await live({ failTts: true });
    await pay(c, RUBY, rs(60_000));
    const callId = await answer(c, neha(c));
    const say = phoneEvents(c, neha(c), callId).find((e) => e.type === "say") as { audioUrl: string };
    const r = await c.app.inject({ method: "GET", url: say.audioUrl });
    expect(r.statusCode).toBe(502);
    expect(r.json().error.code).toBe("TTS_FAILED");
    expect((await c.app.inject({ method: "GET", url: "/v1/tts/00000000-0000-0000-0000-000000000000.wav" })).statusCode).toBe(404);
  });

  it("live mode has no demo routes", async () => {
    const { c } = await live();
    expect((await c.app.inject({ method: "POST", url: "/dev/scenarios/S1/load" })).statusCode).toBe(404);
  });
});

describe("phone apps opened from a personal link", () => {
  const phoneHeaders = (c: TestContext, type: "senior" | "trusted", id: string) => ({
    "x-phone-type": type,
    "x-phone-id": id,
    "x-phone-token": c.voice.phoneToken(type, id),
  });

  it("see only their own profile, calls, payments and alerts", async () => {
    ctx = await createTestContext();
    const c = ctx;
    const nehaH = phoneHeaders(c, "trusted", c.seed.trustedPersons.neha);
    const sureshH = phoneHeaders(c, "senior", c.seed.customers.suresh);
    const arjunH = phoneHeaders(c, "senior", c.seed.customers.arjun);

    expect((await c.app.inject({ method: "GET", url: "/v1/phone/profile", headers: { ...nehaH, "x-phone-token": "forged" } })).statusCode).toBe(401);
    const prof = (await c.app.inject({ method: "GET", url: "/v1/phone/profile", headers: nehaH })).json();
    expect(prof).toMatchObject({ personType: "trusted", name: "Neha Kulkarni", customerName: "Suresh Kulkarni", bank: { callerId: "Sahyadri Bank (Official) 1600-000-111" } });

    const held = await pay(c, RUBY, rs(60_000));
    const callId = await answer(c, neha(c));
    expect((await c.app.inject({ method: "GET", url: `/v1/phone/calls/${callId}`, headers: nehaH })).json().flow).toBe("DECISION");
    // Someone else's phone cannot read Neha's call or Suresh's payment.
    expect((await c.app.inject({ method: "GET", url: `/v1/phone/calls/${callId}`, headers: sureshH })).statusCode).toBe(404);
    expect((await c.app.inject({ method: "GET", url: `/v1/phone/payments/${held.body.transactionId}`, headers: arjunH })).statusCode).toBe(404);
    expect((await c.app.inject({ method: "GET", url: `/v1/phone/payments/${held.body.transactionId}`, headers: nehaH })).json().status).toBe("HELD");

    // The senior's own Stop Line; a trusted person's phone cannot use it.
    expect((await c.app.inject({ method: "POST", url: "/v1/phone/stop-line", headers: nehaH, payload: {} })).statusCode).toBe(403);
  });

  it("the senior starts the Stop Line from their own phone and changes language", async () => {
    ctx = await createTestContext();
    const c = ctx;
    const h = phoneHeaders(c, "senior", c.seed.customers.suresh);
    const r = await c.app.inject({ method: "POST", url: "/v1/phone/stop-line", headers: h, payload: {} });
    expect(r.statusCode).toBe(201);
    await c.settle();
    expect(phoneEvents(c, senior(c), r.json().callId).some((e) => e.type === "say" && e.key === "STOPLINE_ASK")).toBe(true);
    const lang = await c.app.inject({ method: "PUT", url: "/v1/phone/language", headers: h, payload: { preferredLanguage: "ta" } });
    expect(lang.statusCode).toBe(200);
    expect((await c.prisma.customer.findUniqueOrThrow({ where: { id: c.seed.customers.suresh } })).preferredLanguage).toBe("ta");
  });
});

describe("bank connection console", () => {
  it("rotates the API key (old key stops working), sets a webhook (https, secret shown once), lists deliveries and traffic", async () => {
    ctx = await createTestContext();
    const c = ctx;
    expect((await c.api("GET", "/v1/bank")).body).toMatchObject({ name: "Sahyadri Bank", webhookSecretSet: true });

    const bad = await c.api("PUT", "/v1/bank/webhook", { url: "http://example.com/hook" });
    expect(bad.status).toBe(400);
    const set = await c.api("PUT", "/v1/bank/webhook", { url: "https://bank.example/hooks" });
    expect(set.body).toEqual({ webhookUrl: "https://bank.example/hooks" }); // secret already existed → not shown again

    await pay(c, RUBY, rs(60_000)); // creates a payment.held webhook
    const deliveries = (await c.api("GET", "/v1/webhooks")).body.deliveries;
    expect(deliveries[0]).toMatchObject({ event: "payment.held" });

    const traffic = (await c.api("GET", "/v1/api-traffic")).body.entries;
    expect(traffic.find((t: { path: string }) => t.path === "/v1/payments/evaluate")).toMatchObject({ method: "POST", status: 201, auth: "api-key" });

    const rotated = await c.api("POST", "/v1/bank/api-key");
    expect(rotated.body.apiKey).toMatch(/^sk_/);
    expect((await c.api("GET", "/v1/bank")).status).toBe(401);
    expect((await c.api("GET", "/v1/bank", undefined, { apiKey: rotated.body.apiKey })).status).toBe(200);
    expect(DEFAULT_VOICE_SETTINGS.sttMaxBytes).toBe(2 * 1024 * 1024);
  });
});

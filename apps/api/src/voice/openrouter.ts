import { randomUUID } from "node:crypto";
import { OpenRouter } from "@openrouter/sdk";
import {
  SttError,
  mapWhisperLanguage,
  type RenderedLine,
  type SttProvider,
  type SttResult,
  type TranscribeOptions,
  type TtsOutput,
  type TtsProvider,
} from "@saavdhan/voice";
import type { Logger } from "../deps.js";

/**
 * The subset of the OpenRouter SDK that Saavdhan uses (speech-to-text and text-to-speech).
 * Tests pass a fake; production passes `new OpenRouter({ apiKey })`.
 */
export interface OpenRouterAudioClient {
  tts: {
    createSpeech(req: {
      speechRequest: {
        model: string;
        input: string;
        voice?: string;
        responseFormat?: "mp3" | "pcm" | "wav";
        provider?: { zdr?: boolean };
      };
    }): Promise<ReadableStream<Uint8Array>>;
  };
  stt: {
    createTranscription(req: {
      sttRequest: {
        model: string;
        inputAudio: { data: string; format: string };
        responseFormat?: "json" | "verbose_json";
        prompt?: string;
        language?: string;
        provider?: { zdr?: boolean };
      };
    }): Promise<{
      text: string;
      language?: string | undefined;
      duration?: number | undefined;
      segments?: { noSpeechProb?: number | undefined; avgLogprob?: number | undefined }[] | undefined;
    }>;
  };
}

export function createOpenRouterClient(apiKey: string, timeoutMs: number, serverURL?: string): OpenRouterAudioClient {
  // The SDK class satisfies the subset above (checked by the compiler here).
  const client: OpenRouterAudioClient = new OpenRouter({ apiKey, timeoutMs, appTitle: "Saavdhan", ...(serverURL ? { serverURL } : {}) });
  return client;
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Wrap raw 16-bit little-endian PCM in a WAV (RIFF) header so any browser can play it. */
export function pcmToWav(pcm: Uint8Array, sampleRate: number, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE((channels * bitsPerSample) / 8, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

// ---------------------------------------------------------------- speech-to-text

export interface OpenRouterSttOptions {
  model: string;
  retries: number;
  maxBytes: number;
  zdr: boolean;
}

/** Speech-to-text through OpenRouter (default model openai/whisper-large-v3). Audio: webm/opus from MediaRecorder. */
export class OpenRouterSttProvider implements SttProvider {
  readonly name = "openrouter";
  constructor(
    private readonly client: OpenRouterAudioClient,
    private readonly opts: OpenRouterSttOptions,
  ) {}

  async transcribe(audio: Uint8Array, o: TranscribeOptions): Promise<SttResult> {
    if (audio.byteLength > this.opts.maxBytes) throw new SttError("audio is too large", "too_large");
    const data = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64");
    let last: unknown;
    for (let attempt = 0; attempt <= this.opts.retries; attempt++) {
      try {
        const res = await this.client.stt.createTranscription({
          sttRequest: {
            model: this.opts.model,
            inputAudio: { data, format: "webm" },
            // verbose_json gives segments (noSpeechProb, avgLogprob), language and duration for the quality gate.
            responseFormat: "verbose_json",
            ...(o.promptHint ? { prompt: o.promptHint } : {}),
            ...(o.languageHint ? { language: o.languageHint } : {}),
            ...(this.opts.zdr ? { provider: { zdr: true } } : {}),
          },
        });
        return {
          text: (res.text ?? "").trim(),
          language: mapWhisperLanguage(res.language),
          durationSec: typeof res.duration === "number" ? res.duration : estimateDuration(res.text ?? ""),
          segments: (res.segments ?? []).map((s) => ({ noSpeechProb: s.noSpeechProb ?? 0, avgLogprob: s.avgLogprob ?? 0 })),
        };
      } catch (err) {
        last = err;
      }
    }
    const name = last instanceof Error ? last.name : "";
    const timeout = /timeout|abort/i.test(name);
    throw new SttError(timeout ? "speech service timed out" : "speech service failed", timeout ? "timeout" : "api");
  }
}

function estimateDuration(text: string): number {
  return Math.max(1, text.trim().split(/\s+/).length * 0.4);
}

// ---------------------------------------------------------------- text-to-speech

/** Generated speech kept briefly in memory (never on disk) so the phone can fetch it once by an unguessable id. */
export class AudioStore {
  private readonly items = new Map<string, { audio: Promise<Buffer>; expires: number }>();
  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly maxItems = 500,
  ) {}

  put(id: string, audio: Promise<Buffer>): void {
    audio.catch(() => undefined); // failures are reported when fetched
    this.prune();
    this.items.set(id, { audio, expires: Date.now() + this.ttlMs });
  }

  get(id: string): Promise<Buffer> | undefined {
    const it = this.items.get(id);
    if (!it || it.expires < Date.now()) return undefined;
    return it.audio;
  }

  private prune(): void {
    const now = Date.now();
    for (const [k, v] of this.items) if (v.expires < now) this.items.delete(k);
    while (this.items.size >= this.maxItems) {
      const first = this.items.keys().next().value;
      if (first === undefined) break;
      this.items.delete(first);
    }
  }
}

export interface OpenRouterTtsOptions {
  model: string;
  voice: string;
  sampleRate: number;
  zdr: boolean;
}

/**
 * Server-side voice through OpenRouter (default heygen/heygen-voice-1-turbo:free, voice "nadine", PCM).
 * `prepare` returns immediately with an audio URL; generation runs in the background and the
 * /v1/tts/:id.wav route waits for it. If it fails, the phone falls back to the browser voice.
 */
export class OpenRouterTtsProvider implements TtsProvider {
  readonly name = "openrouter";
  constructor(
    private readonly client: OpenRouterAudioClient,
    private readonly opts: OpenRouterTtsOptions,
    private readonly store: AudioStore,
    private readonly logger: Logger,
  ) {}

  async prepare(line: RenderedLine): Promise<TtsOutput> {
    const id = randomUUID();
    this.store.put(id, this.synthesize(line.text, line.key));
    return { key: line.key, text: line.text, display: line.display, lang: `${line.lang}-IN`, rate: line.rate, audioUrl: `/v1/tts/${id}.wav` };
  }

  private async synthesize(text: string, key: string): Promise<Buffer> {
    try {
      const stream = await this.client.tts.createSpeech({
        speechRequest: {
          model: this.opts.model,
          input: text,
          voice: this.opts.voice,
          responseFormat: "pcm",
          ...(this.opts.zdr ? { provider: { zdr: true } } : {}),
        },
      });
      return pcmToWav(await readAll(stream), this.opts.sampleRate);
    } catch (err) {
      // Never log the spoken text (it can contain names and amounts).
      this.logger.warn({ key, err: err instanceof Error ? err.name : "error" }, "text-to-speech failed; phone will use the browser voice");
      throw err;
    }
  }
}

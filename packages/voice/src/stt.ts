import type { Language } from "@saavdhan/core";

export type DetectedLanguage = Language | "other";

export interface SttSegment {
  noSpeechProb: number;
  avgLogprob: number;
}

export interface SttResult {
  text: string;
  language: DetectedLanguage;
  durationSec: number;
  segments: SttSegment[];
}

export interface TranscribeOptions {
  /** Short hint: names + keywords (Whisper "prompt"). */
  promptHint: string;
  /** Optional ISO-639-1 code to force. Not used by default so language switches can be detected. */
  languageHint?: Language;
  /** Test fixtures are keyed by this id. */
  fixtureId?: string;
}

export interface SttProvider {
  readonly name: string;
  transcribe(audio: Uint8Array, opts: TranscribeOptions): Promise<SttResult>;
}

export class SttError extends Error {
  constructor(
    message: string,
    readonly kind: "timeout" | "api" | "too_large" | "fixture",
  ) {
    super(message);
    this.name = "SttError";
  }
}

const WHISPER_LANGUAGES: Record<string, Language> = {
  hindi: "hi",
  tamil: "ta",
  telugu: "te",
  marathi: "mr",
  english: "en",
  hi: "hi",
  ta: "ta",
  te: "te",
  mr: "mr",
  en: "en",
};

/** Whisper returns language names ("hindi"); anything outside our five is "other". */
export function mapWhisperLanguage(name: string | undefined | null): DetectedLanguage {
  if (!name) return "other";
  return WHISPER_LANGUAGES[name.trim().toLowerCase()] ?? "other";
}

interface WhisperVerboseJson {
  text?: string;
  language?: string;
  duration?: number;
  segments?: { no_speech_prob?: number; avg_logprob?: number }[];
}

export function parseWhisperResponse(json: WhisperVerboseJson): SttResult {
  return {
    text: (json.text ?? "").trim(),
    language: mapWhisperLanguage(json.language),
    durationSec: typeof json.duration === "number" ? json.duration : 0,
    segments: (json.segments ?? []).map((s) => ({
      noSpeechProb: s.no_speech_prob ?? 0,
      avgLogprob: s.avg_logprob ?? 0,
    })),
  };
}

export interface WhisperOptions {
  apiKey: string;
  timeoutMs: number;
  retries: number;
  maxBytes: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** OpenAI Whisper ("whisper-1", verbose_json). Audio: webm/opus from the browser's MediaRecorder. */
export class WhisperSttProvider implements SttProvider {
  readonly name = "whisper";
  constructor(private readonly opts: WhisperOptions) {}

  async transcribe(audio: Uint8Array, o: TranscribeOptions): Promise<SttResult> {
    if (audio.byteLength > this.opts.maxBytes) throw new SttError("audio is too large", "too_large");
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.opts.retries; attempt++) {
      try {
        return await this.once(audio, o);
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError instanceof SttError) throw lastError;
    throw new SttError("speech service failed", "api");
  }

  private async once(audio: Uint8Array, o: TranscribeOptions): Promise<SttResult> {
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/webm" }), "turn.webm");
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    if (o.promptHint) form.append("prompt", o.promptHint);
    if (o.languageHint) form.append("language", o.languageHint);
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.opts.baseUrl ?? "https://api.openai.com/v1"}/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.opts.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new SttError(timeout ? "speech service timed out" : "speech service unreachable", timeout ? "timeout" : "api");
    }
    if (!res.ok) throw new SttError(`speech service returned HTTP ${res.status}`, "api");
    return parseWhisperResponse((await res.json()) as WhisperVerboseJson);
  }
}

export type SttFixture = SttResult | { error: "timeout" | "api" };

/**
 * Deterministic provider for tests and for running without an API key.
 * - `fixtureId` (or the audio bytes as UTF-8) names a fixture → returns it (or throws for an error fixture).
 * - Otherwise, short UTF-8 audio is treated as a typed transcript (handy for curl demos).
 * - Anything else is silence.
 */
export class FakeSttProvider implements SttProvider {
  readonly name = "fake";
  readonly calls: { fixtureId: string | undefined; promptHint: string }[] = [];

  constructor(
    private readonly fixtures: Record<string, SttFixture> = {},
    private readonly detect: (text: string) => DetectedLanguage = () => "en",
  ) {}

  add(id: string, fixture: SttFixture): void {
    this.fixtures[id] = fixture;
  }

  async transcribe(audio: Uint8Array, o: TranscribeOptions): Promise<SttResult> {
    const asText = new TextDecoder("utf-8", { fatal: false }).decode(audio).trim();
    const id = o.fixtureId ?? asText;
    this.calls.push({ fixtureId: id, promptHint: o.promptHint });
    const fx = this.fixtures[id];
    if (fx) {
      if ("error" in fx) throw new SttError(`fixture error: ${fx.error}`, fx.error);
      return structuredClone(fx);
    }
    if (asText && asText.length < 500 && !asText.includes("�")) {
      return { text: asText, language: this.detect(asText), durationSec: Math.max(1, asText.split(/\s+/).length * 0.4), segments: [{ noSpeechProb: 0, avgLogprob: 0 }] };
    }
    return { text: "", language: "other", durationSec: 0, segments: [] };
  }
}

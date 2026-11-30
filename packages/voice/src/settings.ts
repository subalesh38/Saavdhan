/**
 * Every voice threshold lives here. Logic reads these values; nothing is hard-coded in the engine.
 * Override from the environment with VOICE_* variables (see loadVoiceSettings).
 */
export interface VoiceSettings {
  /** Silence before a voice-mode listen counts as a failed attempt. */
  silenceTimeoutMs: number;
  /** Silence in keypad mode before the step's safe default is applied. */
  keypadTimeoutMs: number;
  /** Failed attempts in one step before switching to keypad mode. */
  failuresBeforeKeypad: number;
  /** Consecutive speech-service errors before going straight to keypad mode. */
  sttFailuresBeforeKeypad: number;
  /** Quality classifier. */
  noiseNoSpeechProb: number;
  noiseMinDurationSec: number;
  lowAvgLogprob: number;
  hallucinations: string[];
  /** Fuzzy matching: words with at least this many grapheme clusters may differ by `fuzzyMaxDistance` edits. */
  fuzzyMinGraphemes: number;
  fuzzyMaxDistance: number;
  /** Same other language detected on this many consecutive turns → offer LANG_SWITCH (once per call). */
  langSwitchConsecutive: number;
  /** Speech rate sent to the phone's speech synthesiser. */
  seniorRate: number;
  trustedPersonRate: number;
  /** Speech-to-text request. */
  sttTimeoutMs: number;
  sttRetries: number;
  sttMaxBytes: number;
  /** Store raw audio? Default false: transcripts only. */
  storeAudio: boolean;
  /** How long a phone rings before the call counts as not answered. */
  ringTimeoutMs: number;
  /** WARNING answer is "scam likely" with this many distinct signal words, or any impersonation signal. */
  scamMinSignals: number;
  /** SAID_LINE uses a WARNING transcript from the last N days. */
  saidLineDays: number;
  /** Senior ENROL call that ends without a choice is retried after this many hours. */
  enrolRetryHours: number;
  /** RECOVER can be repeated this many times before the call ends. */
  maxRecoverRepeats: number;
}

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({
  silenceTimeoutMs: 8_000,
  keypadTimeoutMs: 15_000,
  failuresBeforeKeypad: 2,
  sttFailuresBeforeKeypad: 2,
  noiseNoSpeechProb: 0.6,
  noiseMinDurationSec: 0.5,
  lowAvgLogprob: -1.0,
  hallucinations: ["thank you for watching", "thanks for watching", "subtitles by", "please subscribe"],
  fuzzyMinGraphemes: 4,
  fuzzyMaxDistance: 1,
  langSwitchConsecutive: 2,
  seniorRate: 0.9,
  trustedPersonRate: 1.0,
  sttTimeoutMs: 10_000,
  sttRetries: 1,
  sttMaxBytes: 2 * 1024 * 1024,
  storeAudio: false,
  ringTimeoutMs: 30_000,
  scamMinSignals: 2,
  saidLineDays: 7,
  enrolRetryHours: 24,
  maxRecoverRepeats: 3,
});

const NUMERIC_KEYS = [
  "silenceTimeoutMs",
  "keypadTimeoutMs",
  "failuresBeforeKeypad",
  "sttFailuresBeforeKeypad",
  "noiseNoSpeechProb",
  "noiseMinDurationSec",
  "lowAvgLogprob",
  "fuzzyMinGraphemes",
  "fuzzyMaxDistance",
  "langSwitchConsecutive",
  "seniorRate",
  "trustedPersonRate",
  "sttTimeoutMs",
  "sttRetries",
  "sttMaxBytes",
  "ringTimeoutMs",
  "scamMinSignals",
  "saidLineDays",
  "enrolRetryHours",
  "maxRecoverRepeats",
] as const satisfies readonly (keyof VoiceSettings)[];

/** "silenceTimeoutMs" -> "VOICE_SILENCE_TIMEOUT_MS" */
export function envNameFor(key: keyof VoiceSettings): string {
  return `VOICE_${key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}`;
}

export function loadVoiceSettings(env: Record<string, string | undefined>, overrides: Partial<VoiceSettings> = {}): VoiceSettings {
  const s: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, hallucinations: [...DEFAULT_VOICE_SETTINGS.hallucinations] };
  for (const key of NUMERIC_KEYS) {
    const raw = env[envNameFor(key)];
    if (raw === undefined || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`${envNameFor(key)} must be a number`);
    s[key] = n;
  }
  const store = env[envNameFor("storeAudio")];
  if (store !== undefined && store !== "") s.storeAudio = store === "true";
  return { ...s, ...overrides };
}

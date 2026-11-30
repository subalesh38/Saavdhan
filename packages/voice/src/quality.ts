import { normalize } from "./normalize.js";
import type { VoiceSettings } from "./settings.js";
import type { SttResult } from "./stt.js";

export type Quality = "OK" | "LOW" | "NOISE";

/**
 * Classify a transcription using its WORST segment (max noSpeechProb, min avgLogprob).
 * NOISE: empty text, too short, likely no speech, or a known silence hallucination.
 * LOW: low average log-probability. Otherwise OK.
 */
export function classifyQuality(
  r: SttResult,
  s: Pick<VoiceSettings, "noiseNoSpeechProb" | "noiseMinDurationSec" | "lowAvgLogprob" | "hallucinations">,
): Quality {
  const text = normalize(r.text);
  if (!text) return "NOISE";
  if (r.durationSec < s.noiseMinDurationSec) return "NOISE";
  const maxNoSpeech = Math.max(0, ...r.segments.map((x) => x.noSpeechProb));
  const minLogprob = r.segments.length ? Math.min(...r.segments.map((x) => x.avgLogprob)) : 0;
  if (maxNoSpeech > s.noiseNoSpeechProb) return "NOISE";
  if (s.hallucinations.some((h) => normalize(h) === text)) return "NOISE";
  if (minLogprob < s.lowAvgLogprob) return "LOW";
  return "OK";
}

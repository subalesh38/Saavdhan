/**
 * Speaks lines with the browser's speechSynthesis. Picks a voice for the exact language (hi-IN …);
 * otherwise the closest Indian voice, and reports that the right voice is not installed.
 */
let voices: SpeechSynthesisVoice[] = [];
function loadVoices() {
  if (typeof speechSynthesis === "undefined") return;
  voices = speechSynthesis.getVoices();
}
if (typeof speechSynthesis !== "undefined") {
  loadVoices();
  speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
}

export function speechAvailable(): boolean {
  return typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
}

export function pickVoice(lang: string): { voice: SpeechSynthesisVoice | null; exact: boolean } {
  const want = lang.toLowerCase();
  const base = want.split("-")[0];
  const exact = voices.find((v) => v.lang.toLowerCase() === want) ?? voices.find((v) => v.lang.toLowerCase().startsWith(`${base}-`));
  if (exact) return { voice: exact, exact: true };
  const indian = voices.find((v) => v.lang.toLowerCase().endsWith("-in")) ?? null;
  return { voice: indian, exact: false };
}

/** Speak one line. Returns false when no voice exists for that language (the text is still on screen). */
export function speak(text: string, lang: string, rate: number, muted: boolean): boolean {
  if (!speechAvailable()) return false;
  const { voice, exact } = pickVoice(lang);
  if (muted) return exact;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = rate;
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
  return exact;
}

let audioQueue: Promise<void> = Promise.resolve();
let currentAudio: HTMLAudioElement | null = null;

/**
 * Play server-generated speech (live mode), one line after another. If the audio cannot be fetched or played,
 * fall back to the browser voice for that line. Returns immediately; playback is queued.
 */
export function playServerSpeech(url: string, fallback: () => void, muted: boolean): void {
  if (muted) return;
  audioQueue = audioQueue.then(
    () =>
      new Promise<void>((resolve) => {
        const audio = new Audio(url);
        currentAudio = audio;
        const done = () => {
          if (currentAudio === audio) currentAudio = null;
          resolve();
        };
        audio.onended = done;
        audio.onerror = () => {
          fallback();
          done();
        };
        audio.play().catch(() => {
          fallback();
          done();
        });
      }),
  );
}

export function stopSpeaking(): void {
  if (speechAvailable()) speechSynthesis.cancel();
  currentAudio?.pause();
  currentAudio = null;
  audioQueue = Promise.resolve();
}

import type { RenderedLine } from "./i18n.js";

/**
 * In this prototype the server never synthesises audio: it sends {key, text, lang, rate} to the phone,
 * which speaks it with the browser's speechSynthesis (Prompt 3).
 */
export interface TtsOutput {
  key: string;
  text: string;
  display: string;
  lang: string;
  rate: number;
  /** Server-generated speech (WAV). When absent, the phone speaks `text` with the browser voice. */
  audioUrl?: string;
}

/** For a future server-side voice (e.g. a neural TTS hosted in India). */
export interface TtsProvider {
  readonly name: string;
  prepare(line: RenderedLine): Promise<TtsOutput>;
}

/** Default: no audio; the browser speaks the text. BCP-47 tags help it pick an Indian voice. */
export class BrowserTtsProvider implements TtsProvider {
  readonly name = "browser";
  async prepare(line: RenderedLine): Promise<TtsOutput> {
    return { key: line.key, text: line.text, display: line.display, lang: `${line.lang}-IN`, rate: line.rate };
  }
}

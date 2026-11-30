import { LANGUAGES, type Language } from "@saavdhan/core";
import en from "../lexicon/en.json" with { type: "json" };
import hi from "../lexicon/hi.json" with { type: "json" };
import mr from "../lexicon/mr.json" with { type: "json" };
import ta from "../lexicon/ta.json" with { type: "json" };
import te from "../lexicon/te.json" with { type: "json" };
import { dominantScripts, editDistance, graphemes, normalize, tokens } from "./normalize.js";
import type { VoiceSettings } from "./settings.js";

export const INTENTS = ["YES", "NO", "APPROVE", "REJECT", "TALK", "STOP_ALL", "REPEAT", "NEGATION"] as const;
export type Intent = (typeof INTENTS)[number];
export const SCAM_CATEGORIES = ["INVESTMENT", "IMPERSONATION"] as const;
export type ScamCategory = (typeof SCAM_CATEGORIES)[number];

export interface LexiconFile {
  _comment: string;
  language: string;
  intents: Record<Intent, string[]>;
  scamSignals: Record<ScamCategory, string[]>;
  markers: string[];
}

export const LEXICON_FILES: Readonly<Record<Language, LexiconFile>> = { hi, ta, te, mr, en } as Record<Language, LexiconFile>;

export interface Hit<K extends string> {
  key: K;
  term: string;
  language: Language;
  kind: "phrase" | "word" | "fuzzy";
  heard: string;
}

interface Entry<K extends string> {
  key: K;
  term: string;
  language: Language;
  norm: string;
  g: string[];
}

class TermIndex<K extends string> {
  private readonly phrases: Entry<K>[] = [];
  private readonly words = new Map<string, Entry<K>[]>();
  private readonly fuzzy: Entry<K>[] = [];

  constructor(
    entries: { key: K; term: string; language: Language }[],
    private readonly minGraphemes: number,
    private readonly maxDistance: number,
  ) {
    for (const e of entries) {
      const norm = normalize(e.term);
      if (!norm) continue;
      const entry: Entry<K> = { ...e, norm, g: graphemes(norm) };
      if (norm.includes(" ")) {
        this.phrases.push(entry);
      } else {
        const list = this.words.get(norm) ?? [];
        list.push(entry);
        this.words.set(norm, list);
        if (entry.g.length >= minGraphemes) this.fuzzy.push(entry);
      }
    }
    // Longest phrases first, so "stop all payments" is seen before "stop all".
    this.phrases.sort((a, b) => b.norm.length - a.norm.length);
  }

  /** Whole phrases first, then single words (exact, then fuzzy for words of 4+ graphemes). */
  match(text: string): Hit<K>[] {
    const norm = normalize(text);
    const hits: Hit<K>[] = [];
    const padded = ` ${norm} `;
    for (const p of this.phrases) {
      if (padded.includes(` ${p.norm} `)) hits.push({ key: p.key, term: p.term, language: p.language, kind: "phrase", heard: p.norm });
    }
    for (const tok of tokens(norm)) {
      const exact = this.words.get(tok);
      if (exact) {
        for (const e of exact) hits.push({ key: e.key, term: e.term, language: e.language, kind: "word", heard: tok });
        continue;
      }
      const tg = graphemes(tok);
      if (tg.length < this.minGraphemes) continue;
      for (const e of this.fuzzy) {
        if (editDistance(tg, e.g, this.maxDistance) <= this.maxDistance) {
          hits.push({ key: e.key, term: e.term, language: e.language, kind: "fuzzy", heard: tok });
        }
      }
    }
    return hits;
  }
}

export interface IntentMatch {
  intents: Set<Intent>;
  hits: Hit<Intent>[];
}

export interface ScamMatch {
  categories: Set<ScamCategory>;
  /** Distinct heard words that matched a signal. */
  words: string[];
  scamLikely: boolean;
  hits: Hit<ScamCategory>[];
}

/** Compiled lexicon over ALL five languages (native script and romanised), whatever the person's language. */
export class Lexicon {
  private readonly intentIndex: TermIndex<Intent>;
  private readonly scamIndex: TermIndex<ScamCategory>;
  private readonly langTokens: Record<Language, Set<string>>;
  private readonly langPhrases: Record<Language, string[]>;

  constructor(
    private readonly settings: Pick<VoiceSettings, "fuzzyMinGraphemes" | "fuzzyMaxDistance" | "scamMinSignals">,
    files: Readonly<Record<Language, LexiconFile>> = LEXICON_FILES,
  ) {
    const intentEntries: { key: Intent; term: string; language: Language }[] = [];
    const scamEntries: { key: ScamCategory; term: string; language: Language }[] = [];
    this.langTokens = {} as Record<Language, Set<string>>;
    this.langPhrases = {} as Record<Language, string[]>;
    for (const language of LANGUAGES) {
      const f = files[language];
      const toks = new Set<string>();
      const phrases: string[] = [];
      for (const intent of INTENTS) {
        for (const term of f.intents[intent]) {
          intentEntries.push({ key: intent, term, language });
          const n = normalize(term);
          tokens(n).forEach((t) => toks.add(t));
          if (n.includes(" ")) phrases.push(n);
        }
      }
      this.langPhrases[language] = phrases;
      for (const cat of SCAM_CATEGORIES) {
        for (const term of f.scamSignals[cat]) {
          scamEntries.push({ key: cat, term, language });
          tokens(normalize(term)).forEach((t) => toks.add(t));
        }
      }
      f.markers.forEach((m) => tokens(normalize(m)).forEach((t) => toks.add(t)));
      this.langTokens[language] = toks;
    }
    this.intentIndex = new TermIndex(intentEntries, settings.fuzzyMinGraphemes, settings.fuzzyMaxDistance);
    this.scamIndex = new TermIndex(scamEntries, settings.fuzzyMinGraphemes, settings.fuzzyMaxDistance);
  }

  matchIntents(text: string): IntentMatch {
    const hits = this.intentIndex.match(text);
    return { intents: new Set(hits.map((h) => h.key)), hits };
  }

  matchScam(text: string): ScamMatch {
    const hits = this.scamIndex.match(text);
    const categories = new Set(hits.map((h) => h.key));
    const words = [...new Set(hits.map((h) => h.heard))];
    const scamLikely = categories.has("IMPERSONATION") || words.length >= this.settings.scamMinSignals;
    return { categories, words, scamLikely, hits };
  }

  /**
   * Match a spoken name against a list of names (e.g. the customer's contacts).
   * Uses each name's first word; exact or fuzzy (edit distance 1 for 4+ graphemes).
   * Returns the index only if exactly one name matches.
   */
  matchName(text: string, names: readonly string[]): number | null {
    const toks = tokens(normalize(text)).map((t) => ({ t, g: graphemes(t) }));
    const matched = new Set<number>();
    names.forEach((name, i) => {
      const full = normalize(name);
      const first = tokens(full)[0];
      if (!first) return;
      if (` ${normalize(text)} `.includes(` ${full} `)) matched.add(i);
      const fg = graphemes(first);
      for (const { t, g } of toks) {
        if (t === first) matched.add(i);
        else if (
          g.length >= this.settings.fuzzyMinGraphemes &&
          fg.length >= this.settings.fuzzyMinGraphemes &&
          editDistance(g, fg, this.settings.fuzzyMaxDistance) <= this.settings.fuzzyMaxDistance
        ) {
          matched.add(i);
        }
      }
    });
    return matched.size === 1 ? [...matched][0]! : null;
  }

  /**
   * Detect the language of typed text (the "Type instead" box) from its script and keywords.
   * Indic scripts decide directly (Devanagari: Marathi vs Hindi by keywords). Latin text is
   * romanised Indic if any Indic keyword matches, otherwise English.
   */
  detectLanguage(text: string): Language {
    const scripts = dominantScripts(text);
    const norm = normalize(text);
    const toks = tokens(norm);
    // Keyword hits, plus a bonus for whole phrases that only this language's lexicon contains.
    const score = (lang: Language, exclude?: Set<string>) =>
      toks.filter((t) => this.langTokens[lang].has(t) && !exclude?.has(t)).length +
      2 * this.langPhrases[lang].filter((p) => ` ${norm} `.includes(` ${p} `)).length;
    if (scripts.has("tamil")) return "ta";
    if (scripts.has("telugu")) return "te";
    if (scripts.has("devanagari")) return score("mr", this.langTokens.hi) > score("hi", this.langTokens.mr) ? "mr" : "hi";
    const english = this.langTokens.en;
    let best: Language = "en";
    let bestScore = 0;
    for (const lang of ["hi", "mr", "ta", "te"] as const) {
      const s = score(lang, english);
      if (s > bestScore) {
        best = lang;
        bestScore = s;
      }
    }
    return best;
  }

  /** Short Whisper prompt: names plus the person's most useful keywords (kept under ~200 characters). */
  promptHint(language: Language, names: readonly string[], files: Readonly<Record<Language, LexiconFile>> = LEXICON_FILES): string {
    const f = files[language];
    const keys: Intent[] = ["APPROVE", "REJECT", "TALK", "STOP_ALL", "YES", "NO"];
    const words = keys.flatMap((k) => f.intents[k].slice(0, 2));
    let hint = [...names, ...words].join(", ");
    if (hint.length > 200) hint = hint.slice(0, 200).replace(/,[^,]*$/, "");
    return hint;
  }
}

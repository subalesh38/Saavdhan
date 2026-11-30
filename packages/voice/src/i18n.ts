import type { Language } from "@saavdhan/core";
import en from "../i18n/en.json" with { type: "json" };
import hi from "../i18n/hi.json" with { type: "json" };
import mr from "../i18n/mr.json" with { type: "json" };
import ta from "../i18n/ta.json" with { type: "json" };
import te from "../i18n/te.json" with { type: "json" };

export type LineKey = keyof typeof en.lines;
export const LINE_KEYS = Object.keys(en.lines) as LineKey[];

export interface LanguagePack {
  _comment: string;
  languageName: string;
  amount: { thousand: string; lakh: string; crore: string; rupees: string; rupee: string };
  lines: Record<LineKey, string>;
}

export const LANGUAGE_PACKS: Readonly<Record<Language, LanguagePack>> = { en, hi, mr, ta, te } as Record<Language, LanguagePack>;

export type ParamValue =
  | string
  | number
  | { paise: number }
  | { items: { paise: number; payee: string }[] }
  | { line: LineRef }
  | { languageName: Language };
export type LineParams = Record<string, ParamValue>;

export interface LineRef {
  key: LineKey;
  params?: LineParams;
}

/** What the server sends to the phone; the browser speaks `text` with speechSynthesis and shows `display`. */
export interface RenderedLine {
  key: LineKey;
  lang: Language;
  /** Spoken form, e.g. "two lakh rupees". */
  text: string;
  /** Shown on screen, e.g. "₹2,00,000". */
  display: string;
  rate: number;
}

// ---------------------------------------------------------------- amounts

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function englishBelowThousand(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
    n %= 100;
  }
  if (n >= 20) {
    parts.push(n % 10 ? `${TENS[Math.floor(n / 10)]}-${ONES[n % 10]}` : TENS[Math.floor(n / 10)]!);
  } else if (n > 0) {
    parts.push(ONES[n]!);
  }
  return parts.join(" ");
}

/** Split rupees into crore / lakh / thousand / rest (Indian system). */
function indianParts(rupees: number): { crore: number; lakh: number; thousand: number; rest: number } {
  return {
    crore: Math.floor(rupees / 10_000_000),
    lakh: Math.floor((rupees % 10_000_000) / 100_000),
    thousand: Math.floor((rupees % 100_000) / 1_000),
    rest: rupees % 1_000,
  };
}

/**
 * Spoken amount the Indian way. English uses words ("one lakh thirty-five thousand rupees");
 * other languages use digits with native unit words ("1 लाख 35 हज़ार रुपये"), which the phone's
 * speech synthesiser reads naturally in that language. Paise are not spoken.
 */
export function spokenAmount(paise: number, lang: Language): string {
  const rupees = Math.floor(paise / 100);
  const units = LANGUAGE_PACKS[lang].amount;
  if (rupees === 0) return lang === "en" ? "zero rupees" : `0 ${units.rupees}`;
  const p = indianParts(rupees);
  const say = (n: number) => (lang === "en" ? (n >= 1000 ? spokenAmount(n * 100, "en").replace(/ rupees?$/, "") : englishBelowThousand(n)) : String(n));
  const out: string[] = [];
  if (p.crore) out.push(`${say(p.crore)} ${units.crore}`);
  if (p.lakh) out.push(`${say(p.lakh)} ${units.lakh}`);
  if (p.thousand) out.push(`${say(p.thousand)} ${units.thousand}`);
  if (p.rest) out.push(say(p.rest));
  out.push(rupees === 1 ? units.rupee : units.rupees);
  return out.join(" ");
}

/** "₹2,00,000" (Indian digit grouping), with paise only when present. */
export function displayAmount(paise: number): string {
  const rupees = Math.floor(paise / 100);
  const rem = paise % 100;
  const grouped = new Intl.NumberFormat("en-IN").format(rupees);
  return rem ? `₹${grouped}.${String(rem).padStart(2, "0")}` : `₹${grouped}`;
}

// ---------------------------------------------------------------- rendering

function renderValue(v: ParamValue, lang: Language): { spoken: string; display: string } {
  if (typeof v === "string" || typeof v === "number") return { spoken: String(v), display: String(v) };
  if ("paise" in v) return { spoken: spokenAmount(v.paise, lang), display: displayAmount(v.paise) };
  if ("languageName" in v) {
    const name = LANGUAGE_PACKS[v.languageName].languageName;
    return { spoken: name, display: name };
  }
  if ("items" in v) {
    if (v.items.length === 0) {
      const empty = LANGUAGE_PACKS[lang].lines.LIST_EMPTY;
      return { spoken: empty, display: empty };
    }
    const rendered = v.items.map((i) => renderTemplate("LIST_ITEM", { payee: i.payee, amount: { paise: i.paise } }, lang));
    return { spoken: rendered.map((r) => r.spoken).join("; "), display: rendered.map((r) => r.display).join("; ") };
  }
  return renderTemplate(v.line.key, v.line.params ?? {}, lang);
}

function renderTemplate(key: LineKey, params: LineParams, lang: Language): { spoken: string; display: string } {
  const template = LANGUAGE_PACKS[lang].lines[key];
  if (template === undefined) throw new Error(`Missing line ${key} for ${lang}`);
  const fill = (which: "spoken" | "display") =>
    template
      .replace(/\{(\w+)\}/g, (_m, name: string) => {
        const v = params[name];
        if (v === undefined) throw new Error(`Line ${key} (${lang}) needs {${name}}`);
        return renderValue(v, lang)[which];
      })
      .replace(/\s{2,}/g, " ")
      .trim();
  return { spoken: fill("spoken"), display: fill("display") };
}

export function renderLine(ref: LineRef, lang: Language, rate: number): RenderedLine {
  const r = renderTemplate(ref.key, ref.params ?? {}, lang);
  return { key: ref.key, lang, text: r.spoken, display: r.display, rate };
}

/** Placeholder names used by a template, e.g. ["name", "count"]. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}

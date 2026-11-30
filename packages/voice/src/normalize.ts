const ZERO_WIDTH = new RegExp("[" + [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad].map((c) => String.fromCharCode(c)).join("") + "]", "g");
const DEVANAGARI_NUKTA = new RegExp(String.fromCharCode(0x093c), "g");
const DEVANAGARI_CHANDRABINDU = new RegExp(String.fromCharCode(0x0901), "g");
const APOSTROPHES = new RegExp("[" + [0x27, 0x2018, 0x2019, 0x02bc, 0x60].map((c) => String.fromCharCode(c)).join("") + "]", "g");
const PUNCT_OR_SYMBOL = /[\p{P}\p{S}]/gu;

/**
 * Normalise text for matching:
 * NFC, lowercase, remove zero-width characters, remove Devanagari nukta (ज़→ज),
 * chandrabindu → anusvara (हाँ = हां), drop apostrophes ("don't" → "dont"),
 * punctuation/symbols → space, collapse spaces.
 */
export function normalize(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(ZERO_WIDTH, "")
    .normalize("NFD")
    .replace(DEVANAGARI_NUKTA, "")
    .normalize("NFC")
    .replace(DEVANAGARI_CHANDRABINDU, String.fromCharCode(0x0902))
    .replace(APOSTROPHES, "")
    .replace(PUNCT_OR_SYMBOL, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(normalized: string): string[] {
  return normalized.length === 0 ? [] : normalized.split(" ");
}

const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });

/** Grapheme clusters, so an Indic conjunct with its vowel sign counts as one "character". */
export function graphemes(word: string): string[] {
  return Array.from(segmenter.segment(word), (s) => s.segment);
}

/** Levenshtein distance over grapheme arrays, stopping early once `max` is exceeded. */
export function editDistance(a: readonly string[], b: readonly string[], max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

export type Script = "devanagari" | "tamil" | "telugu" | "latin" | "other";

export function dominantScripts(text: string): Set<Script> {
  const found = new Set<Script>();
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x0900 && c <= 0x097f) found.add("devanagari");
    else if (c >= 0x0b80 && c <= 0x0bff) found.add("tamil");
    else if (c >= 0x0c00 && c <= 0x0c7f) found.add("telugu");
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) found.add("latin");
  }
  return found;
}

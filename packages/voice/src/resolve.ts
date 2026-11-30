import type { Intent } from "./lexicon.js";
import type { Quality } from "./quality.js";

/** Intents a dialog step can act on. NAME = a contact's name; TEXT = any speech (free answer). */
export type StepIntent = "YES" | "NO" | "APPROVE" | "REJECT" | "TALK" | "STOP_ALL" | "REPEAT" | "NAME" | "TEXT";

/**
 * Global priority. Safety first: REJECT beats everything; STOP_ALL (protective) beats NO;
 * NO beats YES; APPROVE is near the bottom.
 */
const PRIORITY: StepIntent[] = ["REJECT", "STOP_ALL", "NO", "TALK", "APPROVE", "YES", "REPEAT", "NAME", "TEXT"];

/** Accepted immediately even at LOW quality: they never move money. */
export const SAFE_AT_LOW_QUALITY: ReadonlySet<StepIntent> = new Set<StepIntent>(["REJECT", "NO", "STOP_ALL", "REPEAT", "TEXT"]);

/**
 * Resolve matched lexicon intents to the single intent a step acts on.
 * - APPROVE with any NEGATION ("manjoor nahi") becomes REJECT; APPROVE + REJECT → REJECT.
 * - YES with a NEGATION becomes NO; NO beats YES.
 * - A step that expects REJECT but not NO treats NO as REJECT (safe).
 * - A step that expects YES but not APPROVE treats APPROVE as YES, and REJECT as NO.
 */
export function resolveIntent(matched: ReadonlySet<Intent>, expect: readonly StepIntent[], extra: { name?: boolean } = {}): StepIntent | null {
  const m = new Set<StepIntent | "NEGATION">(matched);
  if (m.has("APPROVE") && m.has("NEGATION")) {
    m.delete("APPROVE");
    m.add("REJECT");
  }
  if (m.has("YES") && m.has("NEGATION")) {
    m.delete("YES");
    m.add("NO");
  }
  const ex = new Set(expect);
  if (ex.has("REJECT") && !ex.has("NO") && m.has("NO")) m.add("REJECT");
  if (ex.has("YES") && !ex.has("APPROVE") && m.has("APPROVE")) m.add("YES");
  if (ex.has("NO") && !ex.has("REJECT") && m.has("REJECT")) m.add("NO");
  if (extra.name) m.add("NAME");
  for (const p of PRIORITY) {
    if (p !== "TEXT" && ex.has(p) && m.has(p)) return p;
  }
  return null;
}

export function acceptedAtQuality(intent: StepIntent, quality: Quality): boolean {
  return quality === "OK" || (quality === "LOW" && SAFE_AT_LOW_QUALITY.has(intent));
}

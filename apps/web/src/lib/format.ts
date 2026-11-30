/** ₹ with Indian digit grouping, e.g. 20000000 paise → "₹2,00,000". */
export function rupees(paise: number): string {
  const r = Math.floor(paise / 100);
  const rem = paise % 100;
  const g = new Intl.NumberFormat("en-IN").format(r);
  return rem ? `₹${g}.${String(rem).padStart(2, "0")}` : `₹${g}`;
}

/** Rupees typed by a person → integer paise (never floats in the API). */
export function toPaise(rupeesText: string): number | null {
  const t = rupeesText.replace(/[,\s₹]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

const istFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});
const istFull = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

export const ist = (iso: string | null | undefined) => (iso ? `${istFmt.format(new Date(iso))}` : "–");
export const istLong = (d: Date) => `${istFull.format(d)} IST`;

export const LANG_NAMES: Record<string, string> = { hi: "हिंदी (Hindi)", ta: "தமிழ் (Tamil)", te: "తెలుగు (Telugu)", mr: "मराठी (Marathi)", en: "English" };
export const LANGS = ["hi", "ta", "te", "mr", "en"] as const;

export function mmss(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

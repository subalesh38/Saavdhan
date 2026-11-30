/** India Standard Time is UTC+05:30 with no daylight saving. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** Calendar date parts of an instant as seen in Asia/Kolkata. */
export function istDateParts(instant: Date): { year: number; month: number; day: number } {
  const shifted = new Date(instant.getTime() + IST_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/**
 * Age in whole years on the IST calendar date of `now`.
 * `dateOfBirth` is a calendar date (stored as UTC midnight); its UTC parts are used as-is.
 */
export function ageInYears(dateOfBirth: Date, now: Date): number {
  const today = istDateParts(now);
  const by = dateOfBirth.getUTCFullYear();
  const bm = dateOfBirth.getUTCMonth() + 1;
  const bd = dateOfBirth.getUTCDate();
  let age = today.year - by;
  if (today.month < bm || (today.month === bm && today.day < bd)) age -= 1;
  return age;
}

/** Format an instant for display in Asia/Kolkata, e.g. "29 Nov 2026, 10:00 am IST". */
export function formatIst(instant: Date): string {
  const s = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(instant);
  return `${s} IST`;
}

/** Format paise as Indian rupees with lakh grouping, e.g. 13500000 -> "Rs 1,35,000". */
export function formatPaise(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error("paise must be an integer");
  const rupees = Math.trunc(paise / 100);
  const rem = Math.abs(paise % 100);
  const grouped = new Intl.NumberFormat("en-IN").format(rupees);
  return rem === 0 ? `Rs ${grouped}` : `Rs ${grouped}.${String(rem).padStart(2, "0")}`;
}

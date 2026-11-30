/**
 * Demo scenarios S1–S10 (dev only). Each scenario has a start state (`load`) and a script of steps that
 * `autoplay` feeds through the real voice layer, exactly as a person would via the phones in the web app.
 */
export type Who = "senior" | "trusted" | { trustedName: string };

export type Step =
  | { kind: "pay"; customerRef?: string; payee: { name: string; accountRef: string }; rupees: number; label: string }
  | { kind: "advance"; ms: number; label: string }
  | { kind: "answer"; who: Who; label: string }
  | { kind: "say"; who: Who; text: string; noise?: boolean; label: string }
  | { kind: "press"; who: Who; digit: string; label: string }
  | { kind: "endBridge"; who: Who; label: string }
  | { kind: "startEnrolment"; label: string }
  | { kind: "stopLine"; label: string }
  | { kind: "reactivateRequest"; label: string }
  | { kind: "changeTrustedPerson"; contactName: string; label: string }
  | { kind: "wait"; ms: number; label: string };

export interface Scenario {
  id: string;
  title: string;
  summary: string;
  /** The customer the web app should focus on. */
  customerRef: string;
  /** Start Suresh unenrolled (S1 begins with the enrolment call). */
  enrolSuresh?: boolean;
  /** Extra start-state changes after the seed. */
  setup?: { sureshLanguage?: "hi" | "mr" | "ta" | "te" | "en"; nehaLanguage?: "hi" | "mr" | "ta" | "te" | "en" };
  steps: Step[];
  expected: string[];
}

const DAY = 86_400_000;
const SURESH = "SAH-CUST-0001";
const APEX = { name: "Apex Capital Services", accountRef: "APEX-0098123" };
const GALAXY = { name: "Galaxy Trade Hub", accountRef: "GALAXY-5512" };
const RUBY = { name: "Ruby Hall Clinic", accountRef: "RUBY-778899" };
const MSEDCL = { name: "MSEDCL Electricity", accountRef: "MSEDCL-ACC-4471" };

export const SCENARIOS: Scenario[] = [
  {
    id: "S1",
    title: "Full scam story",
    summary: "Suresh enrols Neha, then sends money to fake 'investment' accounts; Neha talks to him and stops it; Suresh stops all payments.",
    customerRef: SURESH,
    enrolSuresh: false,
    steps: [
      { kind: "startEnrolment", label: "Bank starts the enrolment call to Suresh" },
      { kind: "answer", who: "senior", label: "Suresh answers" },
      { kind: "say", who: "senior", text: "Neha", label: "Suresh: “Neha”" },
      { kind: "say", who: "senior", text: "ho", label: "Suresh confirms: “ho”" },
      { kind: "answer", who: "trusted", label: "Neha answers the consent call" },
      { kind: "say", who: "trusted", text: "haan", label: "Neha agrees: “haan”" },
      { kind: "advance", ms: 18 * DAY, label: "Day 18" },
      { kind: "pay", payee: APEX, rupees: 40_000, label: "₹40,000 to new payee Apex Capital Services (LOW)" },
      { kind: "advance", ms: 2 * DAY, label: "Day 20" },
      { kind: "pay", payee: GALAXY, rupees: 45_000, label: "₹45,000 to new payee Galaxy Trade Hub (MEDIUM → warning call)" },
      { kind: "answer", who: "senior", label: "Suresh answers the warning call" },
      { kind: "say", who: "senior", text: "ग्रुप मध्ये trading tips मिळतात", label: "Suresh: “ग्रुप मध्ये trading tips मिळतात” (scam signals)" },
      { kind: "advance", ms: 3 * DAY, label: "Day 23" },
      { kind: "pay", payee: APEX, rupees: 200_000, label: "₹2,00,000 to Apex (HIGH → held, Neha is called)" },
      { kind: "answer", who: "trusted", label: "Neha answers the decision call" },
      { kind: "say", who: "trusted", text: "baat karao", label: "Neha: “baat karao” (family call, timer paused)" },
      { kind: "answer", who: "senior", label: "Suresh joins the family call" },
      { kind: "wait", ms: 2_500, label: "Neha and Suresh talk" },
      { kind: "endBridge", who: "trusted", label: "Neha ends the family call" },
      { kind: "say", who: "trusted", text: "roko", label: "Neha: “roko” → DECLINED" },
      { kind: "answer", who: "senior", label: "Suresh answers the stop & recover call" },
      { kind: "say", who: "senior", text: "band kara", label: "Suresh: “band kara” → stop switch ON, recovery list read out" },
    ],
    expected: ["₹2,00,000 DECLINED by trusted person", "Stop switch ON", "Recovery list: ₹40,000 and ₹45,000", "Neha got a 'Possible scam' alert"],
  },
  {
    id: "S2",
    title: "Genuine hospital payment",
    summary: "₹60,000 to Ruby Hall Clinic is held; Neha approves after the read-back.",
    customerRef: SURESH,
    steps: [
      { kind: "pay", payee: RUBY, rupees: 60_000, label: "₹60,000 to Ruby Hall Clinic (HIGH → held)" },
      { kind: "answer", who: "trusted", label: "Neha answers" },
      { kind: "say", who: "trusted", text: "manjoor", label: "Neha: “manjoor” → read-back" },
      { kind: "say", who: "trusted", text: "haan manjoor", label: "Neha: “haan manjoor” → APPROVED" },
    ],
    expected: ["₹60,000 APPROVED by trusted person"],
  },
  {
    id: "S3",
    title: "Split payments",
    summary: "Three ₹45,000 payments to three new payees on the same day: LOW, MEDIUM, HIGH.",
    customerRef: SURESH,
    steps: [
      { kind: "pay", payee: { name: "Payee One", accountRef: "P1-0001" }, rupees: 45_000, label: "₹45,000 to Payee One (LOW)" },
      { kind: "pay", payee: { name: "Payee Two", accountRef: "P2-0002" }, rupees: 45_000, label: "₹45,000 to Payee Two (MEDIUM)" },
      { kind: "pay", payee: { name: "Payee Three", accountRef: "P3-0003" }, rupees: 45_000, label: "₹45,000 to Payee Three (HIGH: total ₹1,35,000)" },
    ],
    expected: ["LOW, MEDIUM, HIGH", "Third payment held (cumulative new-payee limit)"],
  },
  {
    id: "S4",
    title: "Noise",
    summary: "Noise twice during the decision call switches to the keypad; Neha presses 2.",
    customerRef: SURESH,
    steps: [
      { kind: "pay", payee: RUBY, rupees: 60_000, label: "₹60,000 to Ruby Hall Clinic (held)" },
      { kind: "answer", who: "trusted", label: "Neha answers" },
      { kind: "say", who: "trusted", text: "haan", noise: true, label: "Noise (asked again)" },
      { kind: "say", who: "trusted", text: "haan", noise: true, label: "Noise again → keypad mode" },
      { kind: "press", who: "trusted", digit: "2", label: "Neha presses 2 → DECLINED" },
    ],
    expected: ["Keypad mode after two noisy turns", "₹60,000 DECLINED"],
  },
  {
    id: "S5",
    title: "No answer",
    summary: "Neha does not answer; the hold expires; Suresh hears the timeout version.",
    customerRef: SURESH,
    steps: [
      { kind: "pay", payee: RUBY, rupees: 60_000, label: "₹60,000 to Ruby Hall Clinic (held, Neha's phone rings)" },
      { kind: "wait", ms: 2_000, label: "Neha does not answer" },
      { kind: "advance", ms: 2 * 60_000, label: "+2 minutes: hold expires (no answer = decline)" },
      { kind: "answer", who: "senior", label: "Suresh answers: “…stopped for safety because Neha could not be reached”" },
    ],
    expected: ["₹60,000 EXPIRED (TIMEOUT)", "Senior hears STOP_INFORM_TIMEOUT"],
  },
  {
    id: "S6",
    title: "Tamil trusted person",
    summary: "Neha speaks Tamil: “approve pannunga… illa, venaam” is understood as REJECT.",
    customerRef: SURESH,
    setup: { nehaLanguage: "ta" },
    steps: [
      { kind: "pay", payee: RUBY, rupees: 60_000, label: "₹60,000 to Ruby Hall Clinic (held)" },
      { kind: "answer", who: "trusted", label: "Neha answers (call in Tamil)" },
      { kind: "say", who: "trusted", text: "approve pannunga… illa, venaam", label: "Neha: “approve pannunga… illa, venaam” → REJECT" },
    ],
    expected: ["₹60,000 DECLINED"],
  },
  {
    id: "S7",
    title: "Telugu senior warning",
    summary: "Suresh (Telugu) explains the payments come from WhatsApp trading tips → scam alert to Neha.",
    customerRef: SURESH,
    setup: { sureshLanguage: "te" },
    steps: [
      { kind: "pay", payee: { name: "Payee One", accountRef: "P1-0001" }, rupees: 30_000, label: "₹30,000 to a new payee (LOW)" },
      { kind: "pay", payee: { name: "Payee Two", accountRef: "P2-0002" }, rupees: 30_000, label: "₹30,000 to another new payee (MEDIUM → warning call in Telugu)" },
      { kind: "answer", who: "senior", label: "Suresh answers" },
      { kind: "say", who: "senior", text: "WhatsApp group lo trading tips vastunnayi", label: "Suresh: “WhatsApp group lo trading tips vastunnayi”" },
    ],
    expected: ["Neha gets a 'Possible scam' WARNING_NOTE alert"],
  },
  {
    id: "S8",
    title: "Stop Line and turn-on",
    summary: "Suresh calls the Stop Line; next payment is BLOCKED; Neha turns payments back on with keypad 1.",
    customerRef: SURESH,
    steps: [
      { kind: "stopLine", label: "Suresh taps 'Saavdhan Stop Line'" },
      { kind: "say", who: "senior", text: "band karo", label: "Suresh: “band karo” → stop switch ON" },
      { kind: "pay", payee: MSEDCL, rupees: 500, label: "₹500 to MSEDCL → BLOCKED" },
      { kind: "reactivateRequest", label: "Bank asks Neha to turn payments back on" },
      { kind: "answer", who: "trusted", label: "Neha answers" },
      { kind: "press", who: "trusted", digit: "1", label: "Neha presses 1 → stop switch OFF" },
      { kind: "pay", payee: MSEDCL, rupees: 500, label: "₹500 to MSEDCL → COMPLETED" },
    ],
    expected: ["First ₹500 BLOCKED", "Stop switch OFF after Neha's keypad 1", "Second ₹500 COMPLETED"],
  },
  {
    id: "S9",
    title: "Not protected",
    summary: "Arjun (45) pays ₹2,00,000: LOW, not checked.",
    customerRef: "SAH-CUST-0003",
    steps: [{ kind: "pay", customerRef: "SAH-CUST-0003", payee: { name: "Car Dealer", accountRef: "CAR-1001" }, rupees: 200_000, label: "Arjun pays ₹2,00,000 → LOW (NOT_PROTECTED)" }],
    expected: ["₹2,00,000 COMPLETED, LOW, reason NOT_PROTECTED"],
  },
  {
    id: "S10",
    title: "Trusted-person change",
    summary: "Suresh asks to change his trusted person to Rahul; Neha stays active until 24 hours have passed.",
    customerRef: SURESH,
    steps: [
      { kind: "changeTrustedPerson", contactName: "Rahul Kulkarni", label: "Bank requests a change to Rahul (Neha is alerted)" },
      { kind: "answer", who: { trustedName: "Rahul Kulkarni" }, label: "Rahul answers the consent call" },
      { kind: "press", who: { trustedName: "Rahul Kulkarni" }, digit: "1", label: "Rahul agrees (1); Neha is still active" },
      { kind: "advance", ms: 24 * 3_600_000, label: "+24 hours: Rahul becomes active" },
    ],
    expected: ["Neha ACTIVE until +24 h", "Rahul ACTIVE after +24 h; Neha REVOKED"],
  },
];

export function findScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id.toLowerCase() === id.toLowerCase());
}

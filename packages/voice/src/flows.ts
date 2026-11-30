import type { FlowDef, KeypadTarget, StepDef, Transition } from "./engine.js";
import type { LineRef } from "./i18n.js";
import type { VoiceSettings } from "./settings.js";

/** Data a flow reads when speaking. Filled by the host before the call; actions may update it. */
export interface FlowData {
  bankName: string;
  /** Senior's first name. */
  name: string;
  /** Trusted person's first name ("" if none). */
  tpName: string;
  contacts: { id: string; name: string }[];
  /** Index into contacts chosen during ENROL. */
  chosen?: number;
  count?: number;
  amountPaise?: number;
  payee?: string;
  /** Days since the payee was first paid; null = brand-new account. */
  payeeAgeDays?: number | null;
  /** Recent WARNING answer, spoken in DECISION_ASK. */
  saidTranscript?: string | null;
  outcome?: "DECLINED" | "EXPIRED";
  recoverList?: { paise: number; payee: string }[];
}

export type FlowId = "ENROL_SENIOR" | "TP_CONSENT" | "WARNING" | "DECISION" | "STOP_RECOVER" | "STOP_LINE" | "TP_REACTIVATE";

const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? full;
const end = (outcome: string, extra: Partial<Transition> = {}): Transition => ({ outcome, ...extra });
const statement = (lines: (d: FlowData) => LineRef[], then: Transition): StepDef<FlowData> => ({ say: lines, then });
const yesNoKeys = (): Record<string, KeypadTarget> => ({ "1": "YES", "2": "NO" });

function contactKeys(d: FlowData): Record<string, KeypadTarget> {
  const keys: Record<string, KeypadTarget> = {};
  d.contacts.slice(0, 9).forEach((_c, i) => (keys[String(i + 1)] = { intent: "NAME", index: i }));
  return keys;
}

function enrolKeypadLine(d: FlowData): LineRef {
  const c1 = d.contacts[0] ? firstName(d.contacts[0].name) : "";
  const c2 = d.contacts[1] ? firstName(d.contacts[1].name) : c1;
  return { key: "ENROL_KEYPAD", params: { contact1: c1, contact2: c2 } };
}

function recoverSteps(settings: VoiceSettings): Record<string, StepDef<FlowData>> {
  return {
    STOP_DONE: statement((d) => [{ key: "STOP_DONE", params: { tpName: d.tpName } }], { next: "RECOVER" }),
    RECOVER: {
      say: (d) => [{ key: "RECOVER", params: { list: { items: d.recoverList ?? [] }, tpName: d.tpName } }],
      expect: ["REPEAT", "NAME"],
      names: (d) => (d.tpName ? [d.tpName] : []),
      onIntent: {
        REPEAT: { next: "RECOVER" },
        NAME: { do: "sendListToTp", next: "SENT" },
      },
      keypadLine: (d) => ({ key: "RECOVER_KEYPAD", params: { tpName: d.tpName } }),
      keypad: () => ({ "1": { intent: "NAME", index: 0 } }),
      otherwise: end("RECOVER_DONE"),
      onSilence: end("RECOVER_DONE"),
      safeDefault: end("RECOVER_DONE"),
      maxVisits: settings.maxRecoverRepeats + 1,
    },
    SENT: statement((d) => [{ key: "RECOVER_SENT", params: { tpName: d.tpName } }], end("LIST_SENT")),
  };
}

/** The declarative call flows. Only DECISION can approve, and only after APPROVE_READBACK. */
export function buildFlows(settings: VoiceSettings): Record<FlowId, FlowDef<FlowData>> {
  const enrolIncomplete: Transition = { do: "enrolIncomplete", next: "INCOMPLETE", note: "enrolment incomplete – retry tomorrow" };
  const decisionTimeout: Transition = { next: "TIMEOUT", note: "declined for safety" };

  return {
    ENROL_SENIOR: {
      id: "ENROL_SENIOR",
      firstStep: "ASK",
      steps: {
        ASK: {
          say: (d) => [{ key: "ENROL_ASK", params: { name: d.name } }],
          expect: ["NAME"],
          names: (d) => d.contacts.map((c) => c.name),
          onIntent: { NAME: { do: "chooseContact", next: "READBACK" } },
          // The next step is itself a read-back, so a LOW-quality name goes straight there.
          lowQualityAccept: ["NAME"],
          keypadLine: enrolKeypadLine,
          keypad: contactKeys,
          safeDefault: enrolIncomplete,
        },
        READBACK: {
          say: (d) => [{ key: "ENROL_READBACK", params: { tpName: firstName(d.contacts[d.chosen ?? 0]?.name ?? "") } }],
          expect: ["YES", "NO"],
          onIntent: { YES: { do: "nominate", next: "DONE" }, NO: { next: "CHOOSE" } },
          keypadLine: () => ({ key: "YESNO_KEYPAD" }),
          keypad: yesNoKeys,
          safeDefault: enrolIncomplete,
        },
        CHOOSE: {
          say: () => [],
          startInKeypad: true,
          expect: ["NAME"],
          names: (d) => d.contacts.map((c) => c.name),
          onIntent: { NAME: { do: "chooseContact", next: "READBACK" } },
          keypadLine: enrolKeypadLine,
          keypad: contactKeys,
          safeDefault: enrolIncomplete,
        },
        DONE: statement((d) => [{ key: "ENROL_DONE_SENIOR", params: { tpName: firstName(d.contacts[d.chosen ?? 0]?.name ?? "") } }], end("TP_NOMINATED")),
        INCOMPLETE: statement(() => [{ key: "ENROL_INCOMPLETE" }], end("ENROL_INCOMPLETE")),
      },
    },

    TP_CONSENT: {
      id: "TP_CONSENT",
      firstStep: "CONSENT",
      steps: {
        CONSENT: {
          say: (d) => [{ key: "TP_CONSENT", params: { tpName: d.tpName, name: d.name } }],
          expect: ["YES", "NO"],
          onIntent: { YES: { do: "tpConsentYes", next: "DONE" }, NO: { do: "tpConsentNo", next: "DECLINED" } },
          keypadLine: () => ({ key: "YESNO_KEYPAD" }),
          keypad: yesNoKeys,
          safeDefault: end("NO_CONSENT", { note: "no consent – not enrolled" }),
        },
        DONE: statement((d) => [{ key: "TP_CONSENT_DONE", params: { name: d.name } }], end("CONSENTED")),
        DECLINED: statement((d) => [{ key: "TP_CONSENT_DECLINED", params: { name: d.name } }], end("DECLINED")),
      },
    },

    WARNING: {
      id: "WARNING",
      firstStep: "ASK",
      steps: {
        ASK: {
          say: (d) => [{ key: "WARN_ASK", params: { name: d.name, count: d.count ?? 0 } }],
          expect: ["TEXT"],
          onIntent: { TEXT: { do: "warnAnswer" } },
          noKeypad: true,
          safeDefault: { do: "warnNoAnswer", outcome: "NO_ANSWER", note: "no answer – trusted person alerted" },
        },
        SCAM: statement((d) => [{ key: "WARN_SCAM", params: { tpName: d.tpName } }], end("SCAM_LIKELY")),
        OK: statement((d) => [{ key: "WARN_OK", params: { tpName: d.tpName } }], end("ANSWERED")),
      },
    },

    DECISION: {
      id: "DECISION",
      firstStep: "ASK",
      steps: {
        ASK: {
          say: (d) => [
            {
              key: "DECISION_ASK",
              params: {
                tpName: d.tpName,
                name: d.name,
                amount: { paise: d.amountPaise ?? 0 },
                payee: d.payee ?? "",
                payeeAge: {
                  line:
                    d.payeeAgeDays === null || d.payeeAgeDays === undefined
                      ? { key: "PAYEE_AGE_NEW" }
                      : { key: "PAYEE_AGE_DAYS", params: { days: d.payeeAgeDays } },
                },
                saidLine: d.saidTranscript ? { line: { key: "SAID_LINE", params: { transcript: d.saidTranscript } } } : "",
              },
            },
          ],
          expect: ["REJECT", "STOP_ALL", "TALK", "APPROVE"],
          onIntent: {
            REJECT: { do: "reject", next: "REJECTED" },
            STOP_ALL: { do: "rejectAndStopAll", next: "REJECTED" },
            TALK: { do: "bridge", next: "AFTER_BRIDGE" },
            // Never approves here: always goes to the read-back first.
            APPROVE: { next: "APPROVE_READBACK" },
          },
          lowQualityAccept: ["APPROVE"],
          keypadLine: () => ({ key: "DECISION_KEYPAD" }),
          keypad: () => ({ "1": "APPROVE", "2": "REJECT", "3": "TALK" }),
          safeDefault: decisionTimeout,
        },
        APPROVE_READBACK: {
          say: (d) => [{ key: "APPROVE_READBACK", params: { amount: { paise: d.amountPaise ?? 0 }, payee: d.payee ?? "" } }],
          expect: ["REJECT", "NO", "APPROVE", "YES"],
          onIntent: {
            REJECT: { do: "reject", next: "REJECTED" },
            NO: { next: "ASK" },
            APPROVE: { do: "approve", next: "APPROVED" },
            YES: { do: "approve", next: "APPROVED" },
          },
          // Only a clear (OK) yes/approve, or key 1, confirms. LOW quality counts as a failure.
          lowQuality: "failure",
          keypadLine: () => ({ key: "DECISION_KEYPAD" }),
          keypad: () => ({ "1": "YES", "2": "REJECT" }),
          safeDefault: decisionTimeout,
        },
        AFTER_BRIDGE: {
          say: () => [{ key: "AFTER_BRIDGE" }],
          expect: ["REJECT", "STOP_ALL", "APPROVE"],
          onIntent: {
            REJECT: { do: "reject", next: "REJECTED" },
            STOP_ALL: { do: "rejectAndStopAll", next: "REJECTED" },
            APPROVE: { next: "APPROVE_READBACK" },
          },
          lowQualityAccept: ["APPROVE"],
          keypadLine: () => ({ key: "DECISION_KEYPAD" }),
          keypad: () => ({ "1": "APPROVE", "2": "REJECT" }),
          safeDefault: decisionTimeout,
        },
        APPROVED: statement(() => [{ key: "APPROVED_DONE" }], end("APPROVED")),
        REJECTED: statement((d) => [{ key: "REJECTED_DONE", params: { name: d.name } }], end("REJECTED")),
        TIMEOUT: statement(() => [{ key: "TIMEOUT_TP" }], end("NO_DECISION")),
      },
    },

    STOP_RECOVER: {
      id: "STOP_RECOVER",
      firstStep: "INFORM",
      steps: {
        INFORM: {
          say: (d) => [
            {
              key: d.outcome === "EXPIRED" ? "STOP_INFORM_TIMEOUT" : "STOP_INFORM",
              params: { name: d.name, amount: { paise: d.amountPaise ?? 0 }, payee: d.payee ?? "", tpName: d.tpName },
            },
          ],
          expect: ["STOP_ALL", "NO"],
          onIntent: { STOP_ALL: { do: "stopAll", next: "STOP_DONE" }, NO: { next: "NOT_NOW" } },
          otherwise: { next: "NOT_NOW" },
          keypadLine: () => ({ key: "STOP_KEYPAD" }),
          keypad: () => ({ "9": "STOP_ALL", "2": "NO" }),
          safeDefault: { next: "NOT_NOW", note: "no change" },
        },
        NOT_NOW: statement((d) => [{ key: "STOP_NOT_NOW", params: { tpName: d.tpName } }], { next: "RECOVER" }),
        ...recoverSteps(settings),
      },
    },

    STOP_LINE: {
      id: "STOP_LINE",
      firstStep: "ASK",
      steps: {
        ASK: {
          say: () => [{ key: "STOPLINE_ASK" }],
          expect: ["STOP_ALL", "NO"],
          onIntent: { STOP_ALL: { do: "stopAll", next: "STOP_DONE" }, NO: end("NO_CHANGE") },
          keypadLine: () => ({ key: "STOP_KEYPAD" }),
          keypad: () => ({ "9": "STOP_ALL", "2": "NO" }),
          safeDefault: end("NO_CHANGE", { note: "no change" }),
        },
        ...recoverSteps(settings),
      },
    },

    TP_REACTIVATE: {
      id: "TP_REACTIVATE",
      firstStep: "ASK",
      steps: {
        ASK: {
          say: (d) => [{ key: "REACTIVATE_ASK", params: { tpName: d.tpName, name: d.name } }],
          expect: ["YES", "NO"],
          onIntent: { YES: { do: "reactivate", next: "DONE" }, NO: { next: "KEEP" } },
          keypadLine: () => ({ key: "REACTIVATE_KEYPAD" }),
          keypad: yesNoKeys,
          safeDefault: end("NO_CHANGE", { note: "stop switch stays on" }),
        },
        DONE: statement((d) => [{ key: "REACTIVATE_DONE", params: { name: d.name } }], end("REACTIVATED")),
        KEEP: statement((d) => [{ key: "REACTIVATE_NO", params: { name: d.name } }], end("NO_CHANGE")),
      },
    },
  };
}

export { firstName };

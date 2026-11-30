import { useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsSchema, updateSettingsRequest, updateVoiceSettingsRequest, voiceSettingsSchema } from "@saavdhan/shared";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../lib/api";
import { ist, LANG_NAMES, LANGS, rupees } from "../lib/format";
import { useCustomers, useMe, usePayments, type CallRow, type CallView, type CustomerRow } from "../lib/queries";
import { Banner, Button, Card, Chip, QualityChip, RiskChip, StatusChip, cx, inputCls } from "./ui";

interface Metrics {
  enrolledSeniors: number;
  enrolmentConversionPct: number | null;
  warningsSent: number;
  trustedPersonCalls: number;
  paymentsStoppedCount: number;
  paymentsStoppedPaise: number;
  avgTrustedPersonResponseSec: number | null;
  heldApproved: number;
  expiredHolds: number;
}

export function Dashboard({ onFocusCustomer }: { onFocusCustomer: (id: string) => void }) {
  const me = useMe();
  return (
    <div className="space-y-3" data-testid="dashboard">
      {me.data?.devRoutes && <DemoControls onFocusCustomer={onFocusCustomer} />}
      <MetricsCards />
      <CustomersTable />
      <TransactionsTable />
      <CallsTable />
      <SettingsForms />
      <AuditViewer />
    </div>
  );
}

// ------------------------------------------------------------------ metrics

function Metric({ label, value, testId }: { label: string; value: ReactNode; testId: string }) {
  return (
    <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-xl font-bold text-brand dark:text-blue-200" data-testid={testId}>
        {value}
      </div>
    </div>
  );
}

function MetricsCards() {
  const q = useQuery({ queryKey: ["metrics"], queryFn: () => api.get<Metrics>("/v1/dashboard/metrics"), refetchInterval: 2_000 });
  const m = q.data;
  return (
    <div className="grid grid-cols-2 gap-2 xl:grid-cols-4" aria-label="Key metrics">
      <Metric label="Enrolled seniors" value={m?.enrolledSeniors ?? "–"} testId="m-enrolled" />
      <Metric label="Enrolment conversion" value={m?.enrolmentConversionPct == null ? "–" : `${m.enrolmentConversionPct}%`} testId="m-conversion" />
      <Metric label="Warnings sent" value={m?.warningsSent ?? "–"} testId="m-warnings" />
      <Metric label="Trusted-person calls" value={m?.trustedPersonCalls ?? "–"} testId="m-tp-calls" />
      <Metric label={`Payments stopped (${m?.paymentsStoppedCount ?? 0})`} value={m ? rupees(m.paymentsStoppedPaise) : "–"} testId="m-stopped" />
      <Metric label="Avg trusted-person response" value={m?.avgTrustedPersonResponseSec == null ? "–" : `${m.avgTrustedPersonResponseSec}s`} testId="m-response" />
      <Metric label="Held payments approved (genuine)" value={m?.heldApproved ?? "–"} testId="m-approved" />
      <Metric label="Expired holds" value={m?.expiredHolds ?? "–"} testId="m-expired" />
    </div>
  );
}

// ------------------------------------------------------------------ customers

function CustomersTable() {
  const q = useCustomers();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [changing, setChanging] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: "info", text: ok });
      await qc.invalidateQueries();
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof ApiError ? e.message : "Action failed" });
    }
  };

  return (
    <Card title="Customers">
      {msg && (
        <div className="mb-2">
          <Banner tone={msg.tone} testId="customers-msg">
            {msg.text}
          </Banner>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="customers-table">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 pr-2">Name</th>
              <th className="pr-2">Age</th>
              <th className="pr-2">Language</th>
              <th className="pr-2">Enrolment</th>
              <th className="pr-2">Trusted person</th>
              <th className="pr-2">Stop switch</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.customers.map((c) => (
              <tr key={c.id} className="border-t border-slate-200 align-top dark:border-slate-800" data-testid={`customer-row-${c.externalRef}`}>
                <td className="py-2 pr-2 font-medium">{c.name}</td>
                <td className="pr-2">{c.ageYears}</td>
                <td className="pr-2">{c.preferredLanguage}</td>
                <td className="pr-2">
                  <Chip className="bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-100">{c.enrolmentStatus}</Chip>
                </td>
                <td className="pr-2" data-testid={`tp-cell-${c.externalRef}`}>
                  {c.trustedPerson ? `${c.trustedPerson.name} (${c.trustedPerson.relation})` : "–"}
                  {c.pendingChange && (
                    <div className="text-xs text-medium" data-testid="cooling-note">
                      → {c.pendingChange.newTrustedPersonName} from {ist(c.pendingChange.effectiveAt)} (24 h cooling)
                    </div>
                  )}
                </td>
                <td className="pr-2">{c.stopSwitchOn ? <Chip className="bg-high text-white">ON</Chip> : "off"}</td>
                <td className="space-y-1">
                  <div className="flex flex-wrap gap-1">
                    <Button
                      variant="secondary"
                      className="text-xs"
                      label={`Start enrolment call for ${c.name}`}
                      data-testid={`enrol-${c.externalRef}`}
                      disabled={c.enrolmentStatus === "ENROLLED"}
                      onClick={() => void act(() => api.post(`/v1/customers/${c.id}/enrolment/start`), `Enrolment call to ${c.name} started.`)}
                    >
                      Start enrolment call
                    </Button>
                    <Button
                      variant="secondary"
                      className="text-xs"
                      label={`Request turn-on of payments for ${c.name}`}
                      data-testid={`turnon-${c.externalRef}`}
                      disabled={!c.stopSwitchOn}
                      onClick={() => void act(() => api.post(`/v1/customers/${c.id}/stop-switch/reactivate-request`), `Calling ${c.trustedPerson?.name ?? "the trusted person"} to turn payments back on.`)}
                    >
                      Request turn-on
                    </Button>
                    <Button
                      variant="secondary"
                      className="text-xs"
                      label={`Change trusted person for ${c.name}`}
                      data-testid={`change-tp-${c.externalRef}`}
                      disabled={!c.trustedPerson || !!c.pendingChange}
                      onClick={() => setChanging(changing === c.id ? null : c.id)}
                    >
                      Change trusted person
                    </Button>
                  </div>
                  {changing === c.id && <ChangeTp c={c} onDone={(text) => { setChanging(null); void act(async () => undefined, text); }} onError={(text) => setMsg({ tone: "error", text })} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ChangeTp({ c, onDone, onError }: { c: CustomerRow; onDone: (t: string) => void; onError: (t: string) => void }) {
  const options = c.contacts.filter((k) => k.name !== c.trustedPerson?.name);
  const [contactId, setContactId] = useState(options[0]?.id ?? "");
  if (options.length === 0) return <p className="text-xs text-slate-500">No other contacts to choose.</p>;
  return (
    <div className="flex gap-1">
      <select aria-label="New trusted person" data-testid="change-tp-contact" className={cx(inputCls, "text-sm")} value={contactId} onChange={(e) => setContactId(e.target.value)}>
        {options.map((k) => (
          <option key={k.id} value={k.id}>
            {k.name} ({k.relation})
          </option>
        ))}
      </select>
      <Button
        label="Confirm change of trusted person"
        data-testid="change-tp-confirm"
        className="text-sm"
        onClick={async () => {
          try {
            const r = await api.post<{ effectiveAt: string; newTrustedPerson: { name: string } }>(`/v1/customers/${c.id}/trusted-person/change`, { contactId });
            onDone(`${r.newTrustedPerson.name} becomes the trusted person after the 24-hour cooling period (${ist(r.effectiveAt)}), once they agree. ${c.trustedPerson?.name} stays active until then and has been alerted.`);
          } catch (e) {
            onError(e instanceof ApiError ? e.message : "Change failed");
          }
        }}
      >
        Request
      </Button>
    </div>
  );
}

// ------------------------------------------------------------------ transactions

function TransactionsTable() {
  const q = usePayments(undefined, 50);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title="Transactions">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="tx-table">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 pr-2">Time (IST)</th>
              <th className="pr-2">Customer</th>
              <th className="pr-2">Payee</th>
              <th className="pr-2 text-right">Amount</th>
              <th className="pr-2">Risk</th>
              <th className="pr-2">Status</th>
              <th className="pr-2">Decided by</th>
              <th>Reasons</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.payments.map((p) => (
              <tr key={p.transactionId} className="border-t border-slate-200 align-top dark:border-slate-800" data-testid="tx-row">
                <td className="py-1.5 pr-2 whitespace-nowrap">{ist(p.createdAt)}</td>
                <td className="pr-2">{p.customerName}</td>
                <td className="pr-2">{p.payeeName}</td>
                <td className="pr-2 text-right font-mono" data-testid="tx-amount">
                  {rupees(p.amountPaise)}
                </td>
                <td className="pr-2">
                  <RiskChip level={p.riskLevel} />
                </td>
                <td className="pr-2">
                  <StatusChip status={p.status} testId="tx-status" />
                </td>
                <td className="pr-2 text-xs">{p.decidedBy ?? "–"}</td>
                <td>
                  <button
                    type="button"
                    className="min-h-11 text-left text-xs text-brand underline dark:text-blue-300"
                    aria-label="Show reasons"
                    aria-expanded={open === p.transactionId}
                    onClick={() => setOpen(open === p.transactionId ? null : p.transactionId)}
                  >
                    {p.reasons.map((r) => r.code).join(", ")}
                  </button>
                  {open === p.transactionId && (
                    <ul className="list-disc pl-4 text-xs">
                      {p.reasonTexts.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ calls

function CallsTable() {
  const q = useQuery({ queryKey: ["calls"], queryFn: () => api.get<{ calls: CallRow[] }>("/v1/calls?limit=50"), refetchInterval: 2_000 });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title="Calls">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="calls-table">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 pr-2">Time</th>
              <th className="pr-2">Flow</th>
              <th className="pr-2">Person</th>
              <th className="pr-2">Lang</th>
              <th className="pr-2">Duration</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.calls.map((c) => (
              <tr
                key={c.id}
                tabIndex={0}
                role="button"
                aria-label={`Open transcript of ${c.flow} call with ${c.personName}`}
                data-testid="call-row"
                onClick={() => setOpen(c.id)}
                onKeyDown={(e) => e.key === "Enter" && setOpen(c.id)}
                className="cursor-pointer border-t border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800"
              >
                <td className="py-1.5 pr-2 whitespace-nowrap">{ist(c.createdAt)}</td>
                <td className="pr-2">{c.flow}</td>
                <td className="pr-2">{c.personName}</td>
                <td className="pr-2">{c.language}</td>
                <td className="pr-2">{c.durationSec == null ? "–" : `${c.durationSec}s`}</td>
                <td>{c.outcome ?? c.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <TranscriptModal callId={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function TranscriptModal({ callId, onClose }: { callId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["call", callId], queryFn: () => api.get<CallView>(`/v1/calls/${callId}`), refetchInterval: 2_000 });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label="Call transcript" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-4 dark:bg-slate-900" onClick={(e) => e.stopPropagation()} data-testid="transcript-modal">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-semibold">
            {q.data?.flow} call · {q.data?.language} · {q.data?.outcome ?? q.data?.status}
          </h3>
          <Button variant="ghost" label="Close transcript" onClick={onClose}>
            ✕
          </Button>
        </div>
        <ol className="space-y-1.5 text-sm">
          {q.data?.turns.map((t) => (
            <li key={t.index} className={cx(t.speaker === "PERSON" && "text-right")}>
              {t.key === "NOTE" ? (
                <span className="text-xs text-slate-500 italic">{t.text}</span>
              ) : (
                <>
                  <span className={cx("inline-block rounded-lg px-2 py-1", t.speaker === "PERSON" ? "bg-blue-600 text-white" : "bg-slate-200 dark:bg-slate-800")}>
                    {t.speaker === "SYSTEM" && <span className="mr-1 font-mono text-[10px] opacity-60">{t.key}</span>}
                    {t.method === "KEYPAD" ? `Pressed ${t.text}` : t.text || "(nothing heard)"}
                  </span>
                  {t.speaker === "PERSON" && (
                    <span className="ml-1 inline-flex gap-1 align-middle">
                      {t.intent && <Chip className="bg-brand/10 text-brand">{t.intent}</Chip>}
                      {t.quality && <QualityChip q={t.quality} />}
                      {t.fallbackNote && <span className="text-xs text-slate-500 italic">{t.fallbackNote}</span>}
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ settings

type Fields = Record<string, { label: string; unit?: "rupees" | "lang" }>;
const BANK_FIELDS: Fields = {
  tpThresholdPaise: { label: "Trusted-person limit (single payment)", unit: "rupees" },
  cumulativeLimitPaise: { label: "New-payee total limit", unit: "rupees" },
  cumulativeWindowDays: { label: "New-payee total window (days)" },
  newPayeeWindowDays: { label: "New-payee count window (days)" },
  warnNewPayeeCount: { label: "Warn from this many new payees" },
  newPayeeDefinitionDays: { label: "Payee counts as new for (days)" },
  tpResponseSeconds: { label: "Trusted-person response time (s, 30–300)" },
  eligibleMinAge: { label: "Minimum age protected" },
  tpChangeCoolingHours: { label: "Trusted-person change cooling (hours)" },
  approvalValidityMinutes: { label: "Turn-on approval valid for (minutes)" },
};
const VOICE_FIELDS: Fields = Object.fromEntries(Object.keys(voiceSettingsSchema.shape).map((k) => [k, { label: k.replace(/([A-Z])/g, " $1").toLowerCase() }]));

function SettingsForm({ title, path, fields, schema, testId }: { title: string; path: string; fields: Fields; schema: typeof updateSettingsRequest | typeof updateVoiceSettingsRequest; testId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [path], queryFn: () => api.get<Record<string, unknown>>(path) });
  const [form, setForm] = useState<Record<string, string>>({});
  const [langs, setLangs] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!q.data) return;
    const f: Record<string, string> = {};
    for (const [k, def] of Object.entries(fields)) {
      const v = q.data[k];
      f[k] = def.unit === "rupees" ? String(Number(v) / 100) : String(v);
    }
    setForm(f);
    if (Array.isArray(q.data.enabledLanguages)) setLangs(q.data.enabledLanguages as string[]);
  }, [q.data, fields]);

  const save = async () => {
    setMsg(null);
    const body: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(fields)) body[k] = def.unit === "rupees" ? Math.round(Number(form[k]) * 100) : Number(form[k]);
    if (path === "/v1/settings") body.enabledLanguages = langs;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      setMsg({ tone: "error", text: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    try {
      await api.put(path, parsed.data);
      setMsg({ tone: "info", text: "Saved." });
      await qc.invalidateQueries({ queryKey: [path] });
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof ApiError ? e.message : "Save failed" });
    }
  };

  return (
    <details className="rounded-lg ring-1 ring-slate-200 dark:ring-slate-800" data-testid={testId}>
      <summary className="min-h-11 cursor-pointer px-3 py-2 font-semibold">{title}</summary>
      <div className="grid gap-2 p-3 sm:grid-cols-2">
        {Object.entries(fields).map(([k, def]) => (
          <label key={k} className="block text-sm">
            <span className="text-slate-600 dark:text-slate-300">
              {def.label}
              {def.unit === "rupees" ? " (₹)" : ""}
            </span>
            <input aria-label={def.label} data-testid={`setting-${k}`} className={inputCls} inputMode="decimal" value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
          </label>
        ))}
        {path === "/v1/settings" && (
          <fieldset className="sm:col-span-2">
            <legend className="text-sm text-slate-600 dark:text-slate-300">Enabled languages</legend>
            <div className="flex flex-wrap gap-3">
              {LANGS.map((l) => (
                <label key={l} className="flex min-h-11 items-center gap-1.5 text-sm">
                  <input type="checkbox" className="h-5 w-5" checked={langs.includes(l)} onChange={(e) => setLangs(e.target.checked ? [...langs, l] : langs.filter((x) => x !== l))} />
                  {LANG_NAMES[l]}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="flex items-center gap-2 sm:col-span-2">
          <Button label={`Save ${title}`} data-testid={`${testId}-save`} onClick={() => void save()}>
            Save
          </Button>
          {msg && (
            <div className="flex-1">
              <Banner tone={msg.tone} testId={`${testId}-msg`}>
                {msg.text}
              </Banner>
            </div>
          )}
        </div>
      </div>
    </details>
  );
}

function SettingsForms() {
  // Type-level reminder that the forms use the same ranges as the API.
  void settingsSchema;
  return (
    <Card title="Settings">
      <div className="space-y-2">
        <SettingsForm title="Bank rules" path="/v1/settings" fields={BANK_FIELDS} schema={updateSettingsRequest} testId="bank-settings" />
        <SettingsForm title="Voice settings" path="/v1/voice-settings" fields={VOICE_FIELDS} schema={updateVoiceSettingsRequest} testId="voice-settings" />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ audit

interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

function AuditViewer() {
  const [entity, setEntity] = useState("");
  const q = useQuery({
    queryKey: ["audit", entity],
    queryFn: () => api.get<{ entries: AuditEntry[] }>(`/v1/audit?limit=100${entity.trim() ? `&entityId=${encodeURIComponent(entity.trim())}` : ""}`),
    refetchInterval: 3_000,
  });
  const entries = [...(q.data?.entries ?? [])].reverse();
  return (
    <Card title="Audit log (append-only)">
      <input aria-label="Filter by entity id" data-testid="audit-filter" placeholder="Filter by entity id (payment, customer, call…)" className={cx(inputCls, "mb-2")} value={entity} onChange={(e) => setEntity(e.target.value)} />
      <div className="max-h-80 overflow-y-auto">
        <table className="w-full text-left text-xs" data-testid="audit-table">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1 pr-2">Time</th>
              <th className="pr-2">Action</th>
              <th className="pr-2">Entity</th>
              <th>Actor</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((a) => (
              <tr key={a.id} className="border-t border-slate-200 dark:border-slate-800" data-testid="audit-row">
                <td className="py-1 pr-2 whitespace-nowrap">{ist(a.createdAt)}</td>
                <td className="pr-2 font-semibold">{a.action}</td>
                <td className="pr-2">
                  <button type="button" className="min-h-8 text-brand underline dark:text-blue-300" aria-label={`Filter audit by ${a.entityType} ${a.entityId}`} onClick={() => setEntity(a.entityId)}>
                    {a.entityType} {a.entityId.slice(-6)}
                  </button>
                </td>
                <td className="text-slate-500">{a.actor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ demo controls

interface ScenarioInfo {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  expected: string[];
}
interface ScenarioStatus {
  scenarioId: string | null;
  running: boolean;
  steps: { label: string; state: string }[];
  error: string | null;
}

function DemoControls({ onFocusCustomer }: { onFocusCustomer: (id: string) => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["scenarios"], queryFn: () => api.get<{ scenarios: ScenarioInfo[] }>("/dev/scenarios"), staleTime: Infinity });
  const status = useQuery({ queryKey: ["scenario-status"], queryFn: () => api.get<ScenarioStatus>("/dev/scenarios/status"), refetchInterval: 1_000 });
  const [id, setId] = useState("S1");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const sc = list.data?.scenarios.find((s) => s.id === id);

  const run = async (path: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post<{ focusCustomerId?: string; title?: string }>(path);
      if (r.focusCustomerId) onFocusCustomer(r.focusCustomerId);
      setMsg(r.title ? `Loaded ${id}: ${r.title}` : "Reset done.");
      await qc.invalidateQueries();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Demo controls" className="ring-2 ring-brand/30">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block flex-1">
          <span className="text-sm text-slate-600 dark:text-slate-300">Scenario</span>
          <select aria-label="Scenario" data-testid="scenario-select" className={inputCls} value={id} onChange={(e) => setId(e.target.value)}>
            {list.data?.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} – {s.title}
              </option>
            ))}
          </select>
        </label>
        <Button label="Run scenario (load start state)" data-testid="scenario-load" disabled={busy} onClick={() => void run(`/dev/scenarios/${id}/load`)}>
          Run scenario
        </Button>
        <Button variant="secondary" label="Auto-play scenario" data-testid="scenario-autoplay" disabled={busy} onClick={() => void run(`/dev/scenarios/${id}/autoplay?pauseMs=1500`)}>
          Auto-play
        </Button>
        <Button variant="danger" label="Reset all demo data" data-testid="reset-all" disabled={busy} onClick={() => void run("/dev/reset")}>
          Reset all
        </Button>
      </div>
      {sc && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{sc.summary}</p>}
      {msg && (
        <p className="mt-1 text-sm font-semibold" data-testid="scenario-msg">
          {msg}
        </p>
      )}
      {status.data?.scenarioId && (
        <ol className="mt-2 space-y-0.5 text-sm" data-testid="scenario-steps">
          {status.data.steps.map((s, i) => (
            <li key={i} className={cx(s.state === "done" && "text-low", s.state === "running" && "font-semibold text-brand", s.state === "failed" && "text-high")}>
              {s.state === "done" ? "✓" : s.state === "running" ? "▶" : s.state === "failed" ? "✕" : "○"} {s.label}
            </li>
          ))}
          {status.data.error && <li className="text-high">Error: {status.data.error}</li>}
        </ol>
      )}
    </Card>
  );
}

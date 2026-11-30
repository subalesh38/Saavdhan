import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { ist, LANG_NAMES, LANGS, rupees } from "../lib/format";
import { useCustomers, usePayments } from "../lib/queries";
import { Banner, Button, Card, Chip, RiskChip, StatusChip, cx, inputCls } from "./ui";

// ------------------------------------------------------------------ phone apps (device links)

/** Personal links that open the real phone app on each person's own phone. */
export function PhoneLinksPage() {
  const customers = useCustomers();
  const [copied, setCopied] = useState<string | null>(null);
  const linkFor = async (type: "senior" | "trusted", id: string) => {
    const { token } = await api.get<{ token: string }>(`/v1/phones/${type}/${id}/token`);
    return `${location.origin}/#/phone/${type}/${id}?t=${encodeURIComponent(token)}`;
  };
  const people = (customers.data?.customers ?? []).flatMap((c) => [
    { key: `s-${c.id}`, type: "senior" as const, id: c.id, name: c.name, role: `Senior · ${c.ageYears} yrs · ${c.enrolmentStatus}` },
    ...c.trustedPersons.map((tp) => ({
      key: `t-${tp.id}`,
      type: "trusted" as const,
      id: tp.id,
      name: tp.name,
      role: `Trusted person (${tp.relation}) for ${c.name} · ${tp.status === "ACTIVE" ? "active" : "pending consent"}`,
    })),
  ]);
  return (
    <div className="space-y-3" data-testid="phone-links">
      <Card title="Phone apps for customers and trusted persons">
        <p className="mb-2 text-sm text-slate-600 dark:text-slate-300">
          Each person opens their own link on their own phone. Saavdhan calls arrive there; they answer, speak, press keys or type.
          The link only gives access to that person's own calls and alerts. Microphones need HTTPS on a real phone; on
          this computer, <b>localhost</b> works.
        </p>
        {people.length === 0 && <p className="text-sm text-slate-500">No customers yet. Add one in the Bank connection console.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {people.map((p) => (
            <li key={p.key} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid={`phone-link-${p.type}`}>
              <div>
                <div className="font-semibold">{p.name}</div>
                <div className="text-xs text-slate-500">{p.role}</div>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  label={`Copy ${p.name}'s phone link`}
                  onClick={async () => {
                    await navigator.clipboard?.writeText(await linkFor(p.type, p.id)).catch(() => undefined);
                    setCopied(p.key);
                  }}
                >
                  {copied === p.key ? "Copied ✓" : "Copy link"}
                </Button>
                <Button
                  label={`Open ${p.name}'s phone app`}
                  data-testid={`open-phone-${p.type}-${p.name.split(" ")[0]}`}
                  onClick={async () => window.open(await linkFor(p.type, p.id), "_blank", "noopener")}
                >
                  Open phone app
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ bank connection console

interface BankInfo {
  id: string;
  name: string;
  callerId: string;
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  mode: string;
  pendingWebhooks: number;
}

export function BankConsole() {
  const qc = useQueryClient();
  const bank = useQuery({ queryKey: ["bank"], queryFn: () => api.get<BankInfo>("/v1/bank"), refetchInterval: 5_000 });
  const traffic = useQuery({
    queryKey: ["traffic"],
    queryFn: () => api.get<{ entries: { at: string; method: string; path: string; status: number; auth: string; ms: number }[] }>("/v1/api-traffic?limit=30"),
    refetchInterval: 2_000,
  });
  const hooks = useQuery({
    queryKey: ["webhooks"],
    queryFn: () => api.get<{ deliveries: { id: string; event: string; status: string; attempts: number; lastError: string | null; createdAt: string }[] }>("/v1/webhooks?limit=20"),
    refetchInterval: 3_000,
  });
  const payments = usePayments(undefined, 15);
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [hookUrl, setHookUrl] = useState("");
  const [msg, setMsg] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const act = async (fn: () => Promise<void>) => {
    setMsg(null);
    try {
      await fn();
      await qc.invalidateQueries();
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof ApiError ? e.message : "Failed" });
    }
  };
  const base = `${location.origin}`;

  return (
    <div className="space-y-3" data-testid="bank-console">
      <Card title={`Bank connection – ${bank.data?.name ?? "…"}`}>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-slate-500">API base URL</dt>
            <dd className="font-mono">{base}/v1</dd>
          </div>
          <div>
            <dt className="text-slate-500">Caller ID on every call</dt>
            <dd>{bank.data?.callerId}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Webhook</dt>
            <dd className="break-all">{bank.data?.webhookUrl ?? "not set"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Webhooks waiting</dt>
            <dd>{bank.data?.pendingWebhooks ?? 0}</dd>
          </div>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            label="Issue a new API key"
            data-testid="rotate-api-key"
            onClick={() =>
              void act(async () => {
                if (!confirm("Issue a new API key? The current key stops working immediately.")) return;
                const r = await api.post<{ apiKey: string }>("/v1/bank/api-key");
                setSecret({ label: "New API key (shown once – put it in your core banking system)", value: r.apiKey });
              })
            }
          >
            New API key
          </Button>
          <Button
            variant="secondary"
            label="Issue a new webhook signing secret"
            onClick={() =>
              void act(async () => {
                const r = await api.post<{ secret: string }>("/v1/bank/webhook/secret");
                setSecret({ label: "New webhook signing secret (shown once)", value: r.secret });
              })
            }
          >
            New webhook secret
          </Button>
        </div>
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const r = await api.put<{ webhookUrl: string | null; secret?: string }>("/v1/bank/webhook", { url: hookUrl.trim() || null });
              if (r.secret) setSecret({ label: "Webhook signing secret (shown once)", value: r.secret });
              setMsg({ tone: "info", text: r.webhookUrl ? "Webhook URL saved." : "Webhooks switched off." });
            });
          }}
        >
          <input aria-label="Webhook URL" placeholder="https://your-bank.example/saavdhan/webhooks" className={cx(inputCls, "flex-1")} value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} />
          <Button type="submit" label="Save webhook URL">
            Save webhook
          </Button>
        </form>
        {secret && (
          <div className="mt-3">
            <Banner tone="warn" testId="secret-once">
              {secret.label}: <code className="break-all select-all">{secret.value}</code>
            </Banner>
          </div>
        )}
        {msg && (
          <div className="mt-2">
            <Banner tone={msg.tone}>{msg.text}</Banner>
          </div>
        )}
        <details className="mt-3 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">How your core banking system calls Saavdhan</summary>
          <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{`curl -X POST ${base}/v1/payments/evaluate \\
  -H "X-Api-Key: <your API key>" -H "Idempotency-Key: <unique per payment>" \\
  -H "Content-Type: application/json" \\
  -d '{"customerRef":"<your customer id>","payee":{"name":"…","accountRef":"…"},"amountPaise":4500000}'
# → riskLevel + status (COMPLETED / HELD / BLOCKED). Release money only on COMPLETED or APPROVED.
# Webhooks: payment.held / approved / declined / expired, stopswitch.changed (X-Saavdhan-Signature: sha256=HMAC).`}</pre>
        </details>
      </Card>

      <AddCustomer />

      <div className="grid gap-3 xl:grid-cols-2">
        <Card title="Live API traffic">
          <table className="w-full text-left text-xs" data-testid="traffic-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-2">Time</th>
                <th className="pr-2">Request</th>
                <th className="pr-2">Status</th>
                <th>From</th>
              </tr>
            </thead>
            <tbody>
              {traffic.data?.entries.map((t, i) => (
                <tr key={i} className="border-t border-slate-200 dark:border-slate-800">
                  <td className="py-1 pr-2 whitespace-nowrap">{new Date(t.at).toLocaleTimeString("en-IN")}</td>
                  <td className="pr-2 font-mono">
                    {t.method} {t.path}
                  </td>
                  <td className={cx("pr-2", t.status >= 400 ? "text-high" : "text-low")}>{t.status}</td>
                  <td>{t.auth === "api-key" ? <Chip className="bg-brand text-white">bank system</Chip> : "officer"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Webhooks sent to the bank">
          <table className="w-full text-left text-xs" data-testid="webhooks-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-2">Time</th>
                <th className="pr-2">Event</th>
                <th className="pr-2">Status</th>
                <th>Tries</th>
              </tr>
            </thead>
            <tbody>
              {hooks.data?.deliveries.map((d) => (
                <tr key={d.id} className="border-t border-slate-200 dark:border-slate-800" title={d.lastError ?? ""}>
                  <td className="py-1 pr-2 whitespace-nowrap">{ist(d.createdAt)}</td>
                  <td className="pr-2 font-mono">{d.event}</td>
                  <td className="pr-2">{d.status}</td>
                  <td>{d.attempts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <Card title="Payments received through the API">
        <table className="w-full text-left text-sm">
          <tbody>
            {payments.data?.payments.map((p) => (
              <tr key={p.transactionId} className="border-t border-slate-200 dark:border-slate-800">
                <td className="py-1 pr-2 whitespace-nowrap">{ist(p.createdAt)}</td>
                <td className="pr-2">{p.customerName}</td>
                <td className="pr-2">{p.payeeName}</td>
                <td className="pr-2 text-right font-mono">{rupees(p.amountPaise)}</td>
                <td className="pr-2">
                  <RiskChip level={p.riskLevel} />
                </td>
                <td>
                  <StatusChip status={p.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

/** Onboard a customer and their contacts through the same API a bank uses (POST /v1/customers). */
function AddCustomer() {
  const qc = useQueryClient();
  const [f, setF] = useState({ externalRef: "", name: "", dateOfBirth: "", phone: "+91", preferredLanguage: "hi", c1Name: "", c1Relation: "daughter", c1Phone: "+91", c2Name: "", c2Relation: "son", c2Phone: "+91" });
  const [msg, setMsg] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setMsg(null);
    const contacts = [
      { name: f.c1Name, relation: f.c1Relation, phone: f.c1Phone },
      { name: f.c2Name, relation: f.c2Relation, phone: f.c2Phone },
    ].filter((c) => c.name.trim());
    try {
      await api.post("/v1/customers", { externalRef: f.externalRef, name: f.name, dateOfBirth: f.dateOfBirth, phone: f.phone, preferredLanguage: f.preferredLanguage, contacts });
      setMsg({ tone: "info", text: `${f.name} added. Start the enrolment call from the dashboard, then open their phone apps.` });
      await qc.invalidateQueries();
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof ApiError ? e.message : "Could not add the customer" });
    }
  };
  const field = (k: keyof typeof f, label: string, extra: Record<string, string> = {}) => (
    <label className="block text-sm">
      <span className="text-slate-600 dark:text-slate-300">{label}</span>
      <input aria-label={label} className={inputCls} value={f[k]} onChange={set(k)} {...extra} />
    </label>
  );
  return (
    <Card title="Add a customer (as your core banking system would)">
      <div className="grid gap-2 sm:grid-cols-2" data-testid="add-customer">
        {field("externalRef", "Customer ID in your bank")}
        {field("name", "Full name")}
        {field("dateOfBirth", "Date of birth (YYYY-MM-DD)", { placeholder: "1955-08-15" })}
        {field("phone", "Mobile (+91…)")}
        <label className="block text-sm">
          <span className="text-slate-600 dark:text-slate-300">Language</span>
          <select aria-label="Language" className={inputCls} value={f.preferredLanguage} onChange={set("preferredLanguage")}>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_NAMES[l]}
              </option>
            ))}
          </select>
        </label>
        <div />
        {field("c1Name", "Contact 1 name")}
        <div className="grid grid-cols-2 gap-2">
          {field("c1Relation", "Relation")}
          {field("c1Phone", "Mobile")}
        </div>
        {field("c2Name", "Contact 2 name (optional)")}
        <div className="grid grid-cols-2 gap-2">
          {field("c2Relation", "Relation")}
          {field("c2Phone", "Mobile")}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button label="Add customer" onClick={() => void submit()}>
          Add customer
        </Button>
        {msg && (
          <div className="flex-1">
            <Banner tone={msg.tone}>{msg.text}</Banner>
          </div>
        )}
      </div>
    </Card>
  );
}

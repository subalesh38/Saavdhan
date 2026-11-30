import { useQuery, useQueryClient } from "@tanstack/react-query";
import { describeReason } from "@saavdhan/shared";
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { istLong, mmss, rupees, toPaise } from "../lib/format";
import { useMe, usePayment, useServerClock, type CustomerRow } from "../lib/queries";
import { Banner, Button, Card, RiskChip, StatusChip, inputCls } from "./ui";

interface Payee {
  id: string;
  name: string;
  accountRef: string;
  firstPaidAt: string | null;
}

export function BankPanel(props: { customers: CustomerRow[]; selectedId: string | null; onSelect: (id: string) => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const customer = props.customers.find((c) => c.id === props.selectedId);
  const payees = useQuery({
    queryKey: ["payees", props.selectedId],
    queryFn: () => api.get<{ payees: Payee[] }>(`/v1/customers/${props.selectedId}/payees`),
    enabled: !!props.selectedId,
    refetchInterval: 3_000,
  });
  const [payeeId, setPayeeId] = useState("");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRef, setNewRef] = useState("");
  const [amount, setAmount] = useState("");
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const send = async () => {
    setError(null);
    const paise = toPaise(amount);
    if (!customer) return setError("Choose a customer.");
    if (!paise || paise <= 0) return setError("Enter an amount in rupees, e.g. 45000.");
    let payee: { name: string; accountRef: string } | undefined;
    if (adding) {
      if (!newName.trim() || !newRef.trim()) return setError("Enter the new payee's name and account number.");
      payee = { name: newName.trim(), accountRef: newRef.trim() };
    } else {
      const p = payees.data?.payees.find((x) => x.id === payeeId);
      if (!p) return setError("Choose a payee or add a new one.");
      payee = { name: p.name, accountRef: p.accountRef };
    }
    setSending(true);
    try {
      const r = await api.post<{ transactionId: string }>("/v1/payments/evaluate", { customerRef: customer.externalRef, payee, amountPaise: paise });
      setLastTx(r.transactionId);
      if (adding) {
        setAdding(false);
        setNewName("");
        setNewRef("");
      }
      await qc.invalidateQueries();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Payment failed");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="bank-panel">
      <Card title="Sahyadri Bank – mobile banking (simulator)">
        <div className="space-y-3">
          <label className="block">
            <span className="text-sm text-slate-600 dark:text-slate-300">Customer</span>
            <select
              aria-label="Customer"
              data-testid="bank-customer"
              className={inputCls}
              value={props.selectedId ?? ""}
              onChange={(e) => {
                props.onSelect(e.target.value);
                setPayeeId("");
                setLastTx(null);
              }}
            >
              {props.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.ageYears})
                </option>
              ))}
            </select>
          </label>

          {!adding ? (
            <div className="flex items-end gap-2">
              <label className="block flex-1">
                <span className="text-sm text-slate-600 dark:text-slate-300">Pay to</span>
                <select aria-label="Payee" data-testid="bank-payee" className={inputCls} value={payeeId} onChange={(e) => setPayeeId(e.target.value)}>
                  <option value="">Choose payee…</option>
                  {payees.data?.payees.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.accountRef}
                    </option>
                  ))}
                </select>
              </label>
              <Button variant="secondary" label="Add new payee" data-testid="bank-add-payee" onClick={() => setAdding(true)}>
                + New
              </Button>
            </div>
          ) : (
            <div className="space-y-2 rounded-lg bg-slate-50 p-2 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
              <input aria-label="New payee name" data-testid="bank-new-name" placeholder="Payee name" className={inputCls} value={newName} onChange={(e) => setNewName(e.target.value)} />
              <input aria-label="New payee account number" data-testid="bank-new-ref" placeholder="Account number / UPI" className={inputCls} value={newRef} onChange={(e) => setNewRef(e.target.value)} />
              <Button variant="ghost" label="Cancel new payee" onClick={() => setAdding(false)}>
                Use an existing payee
              </Button>
            </div>
          )}

          <label className="block">
            <span className="text-sm text-slate-600 dark:text-slate-300">Amount (₹)</span>
            <input
              aria-label="Amount in rupees"
              data-testid="bank-amount"
              inputMode="decimal"
              placeholder="e.g. 45000"
              className={inputCls}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <Button label="Send payment" data-testid="bank-send" className="w-full" disabled={sending} onClick={() => void send()}>
            {sending ? "Checking…" : "Send payment"}
          </Button>
          {error && <Banner tone="error">{error}</Banner>}
        </div>
      </Card>

      {lastTx && <ResultCard txId={lastTx} />}
      <ClockCard dev={!!me.data?.devRoutes} />
    </div>
  );
}

function ResultCard({ txId }: { txId: string }) {
  const p = usePayment(txId);
  const { now } = useServerClock();
  if (!p.data) return null;
  const d = p.data;
  const remaining = d.holdExpiresAt ? (new Date(d.holdExpiresAt).getTime() - now.getTime()) / 1000 : 0;
  return (
    <Card title="Payment result" className="border-l-4 border-brand">
      <div className="space-y-2" data-testid="bank-result">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xl font-bold">{rupees(d.amountPaise)}</span>
          <span className="text-slate-500">to {d.payee.name}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={d.status} testId="bank-result-status" />
          <RiskChip level={d.riskLevel} testId="bank-result-risk" />
          {d.decidedBy && <span className="text-xs text-slate-500">decided by {d.decidedBy.toLowerCase().replace("_", " ")}</span>}
        </div>
        {d.status === "HELD" && (
          <p className="text-sm font-semibold text-medium" data-testid="bank-result-countdown">
            {d.holdPaused ? `Waiting – family call in progress (${mmss(d.holdRemainingSeconds ?? 0)} left)` : `Waiting for the trusted person · ${mmss(remaining)}`}
          </p>
        )}
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300" data-testid="bank-result-reasons">
          {d.reasons.map((r, i) => (
            <li key={i}>{describeReason(r)}</li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function ClockCard({ dev }: { dev: boolean }) {
  const { now, refetch } = useServerClock();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const advance = async (body: { hours?: number; days?: number }) => {
    setBusy(true);
    try {
      await api.post("/dev/clock/advance", body);
      await refetch();
      await qc.invalidateQueries();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Bank time (Asia/Kolkata)">
      <p className="font-mono text-sm" data-testid="clock">
        {istLong(now)}
      </p>
      {dev && (
        <div className="mt-2 flex gap-2">
          <Button variant="secondary" label="Advance clock by 1 hour" data-testid="clock-hour" disabled={busy} onClick={() => void advance({ hours: 1 })}>
            +1 hour
          </Button>
          <Button variant="secondary" label="Advance clock by 1 day" data-testid="clock-day" disabled={busy} onClick={() => void advance({ days: 1 })}>
            +1 day
          </Button>
        </div>
      )}
    </Card>
  );
}

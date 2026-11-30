import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../lib/api";
import { ist } from "../lib/format";
import { officerPhoneClient, type AlertRow, type PhoneClient } from "../lib/phoneClient";
import { useMe, type CustomerRow } from "../lib/queries";
import { speak } from "../lib/speech";
import { Phone } from "./Phone";
import { Banner, Button, Chip, cx } from "./ui";

// ------------------------------------------------------------------ reusable phone home screens

export function SeniorHome(props: { enrolmentStatus: string; stopSwitchOn: boolean; trustedPersonName: string | null; client: PhoneClient; onChanged?: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const stopLine = async () => {
    setMsg(null);
    try {
      await props.client.stopLine();
      props.onChanged?.();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "Could not start the Stop Line call");
    }
  };
  return (
    <>
      <div className="rounded-xl bg-slate-100 p-3 text-sm dark:bg-slate-800">
        <div className="font-semibold">Saavdhan protection</div>
        <div className="mt-1 flex flex-wrap gap-1">
          <Chip className={props.enrolmentStatus === "ENROLLED" ? "bg-low text-white" : "bg-slate-400 text-white"}>{props.enrolmentStatus}</Chip>
          {props.stopSwitchOn && (
            <Chip className="bg-high text-white" testId="senior-stop-on">
              Payments stopped
            </Chip>
          )}
        </div>
        <div className="mt-2 text-slate-600 dark:text-slate-300">Trusted person: {props.trustedPersonName ?? "none yet"}</div>
      </div>
      <Button variant="danger" label="Saavdhan Stop Line" data-testid="senior-stop-line" className="min-h-16 text-lg" onClick={() => void stopLine()}>
        🛑 Saavdhan Stop Line
      </Button>
      <p className="text-sm text-slate-500">Feeling pressured to pay? Call the Stop Line to stop all online payments. Saavdhan never asks for OTP, PIN or password.</p>
      {msg && <Banner tone="error">{msg}</Banner>}
    </>
  );
}

const ALERT_TITLE: Record<string, string> = {
  WARNING_NOTE: "Payment warning",
  DECISION_RESULT: "Decision result",
  STOP_SWITCH: "Stop switch",
  RECOVERY_LIST: "Recovery list",
  PAYMENT_BLOCKED: "Payment blocked",
  TRUSTED_PERSON_CHANGE: "Trusted-person change",
};

function alertText(a: AlertRow): string {
  if (a.payload.text) return a.payload.text;
  if (a.type === "DECISION_RESULT") return `Payment ${String(a.payload.status ?? "").toLowerCase()} (${String(a.payload.decidedBy ?? "")}).`;
  if (a.type === "STOP_SWITCH") return a.payload.on ? "All online payments were stopped." : "Online payments were turned back on.";
  if (a.type === "TRUSTED_PERSON_CHANGE") return `A change of trusted person was requested (new: ${String(a.payload.newTrustedPersonName ?? "")}).`;
  if (a.type === "WARNING_NOTE") return "Several payments to new accounts – please check on them.";
  return a.type;
}

export function Alerts({ client, cacheKey, language }: { client: PhoneClient; cacheKey: string; language: string }) {
  const q = useQuery({ queryKey: ["alerts", cacheKey], queryFn: () => client.alerts(), refetchInterval: 3_000 });
  const alerts = q.data?.alerts ?? [];
  return (
    <div className="space-y-2" data-testid="trusted-alerts">
      <h3 className="font-semibold">Alerts</h3>
      {alerts.length === 0 && <p className="text-sm text-slate-500">No alerts yet.</p>}
      {alerts.map((a) => (
        <article
          key={a.id}
          data-testid="alert-card"
          data-type={a.type}
          className="rounded-2xl rounded-tl-sm bg-[#dcf8c6] p-3 text-sm text-slate-900 shadow-sm dark:bg-emerald-950 dark:text-emerald-50"
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-semibold">{ALERT_TITLE[a.type] ?? a.type}</span>
            {a.payload.scamLikely && (
              <Chip className="bg-high text-white" testId="possible-scam">
                Possible scam
              </Chip>
            )}
          </div>
          <p>{alertText(a)}</p>
          {a.payload.signals && a.payload.signals.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {a.payload.signals.map((s) => (
                <Chip key={s} className="bg-high/15 text-high">
                  {s}
                </Chip>
              ))}
            </div>
          )}
          <div className="mt-2 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-emerald-200">{ist(a.createdAt)}</span>
            <Button variant="ghost" label="Read alert aloud" onClick={() => speak(alertText(a), `${language}-IN`, 1, false)}>
              ▶
            </Button>
          </div>
        </article>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ simulation panels (officer session)

export function SeniorPanel({ customer, onRinging }: { customer: CustomerRow | undefined; onRinging: (r: boolean) => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const client = useMemo(() => (customer ? officerPhoneClient("senior", customer.id, customer.id) : null), [customer?.id]);
  if (!customer || !client) return <p className="p-4 text-slate-500">Choose a customer in the bank app.</p>;

  return (
    <Phone
      key={customer.id}
      testId="senior"
      personType="senior"
      personId={customer.id}
      client={client}
      sttFake={me.data?.stt === "fake"}
      devMode={!!me.data?.devRoutes}
      name={customer.name}
      subtitle={`Senior · ${customer.ageYears} yrs · ${customer.enrolmentStatus.toLowerCase().replace("_", " ")}`}
      language={customer.preferredLanguage}
      onLanguageChange={(l) => void client.setLanguage(l).then(() => qc.invalidateQueries({ queryKey: ["customers"] }))}
      onRingingChange={onRinging}
      home={
        <SeniorHome
          enrolmentStatus={customer.enrolmentStatus}
          stopSwitchOn={customer.stopSwitchOn}
          trustedPersonName={customer.trustedPerson ? `${customer.trustedPerson.name} (${customer.trustedPerson.relation})` : null}
          client={client}
          onChanged={() => void qc.invalidateQueries()}
        />
      }
    />
  );
}

export function TrustedPanel({ customer, onRinging }: { customer: CustomerRow | undefined; onRinging: (r: boolean) => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const tps = customer?.trustedPersons ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [ringing, setRinging] = useState<Record<string, boolean>>({});
  const active = tps.find((t) => t.id === selected) ?? tps.find((t) => t.status === "ACTIVE") ?? tps[tps.length - 1];
  const anyRinging = Object.entries(ringing).some(([id, r]) => r && tps.some((t) => t.id === id));
  const clients = useMemo(
    () => Object.fromEntries(tps.map((tp) => [tp.id, officerPhoneClient("trusted", tp.id, tp.customerId)])),
    [tps.map((t) => t.id).join(",")],
  );

  useEffect(() => onRinging(anyRinging), [anyRinging, onRinging]);
  // Jump to the trusted person whose phone is ringing.
  useEffect(() => {
    const r = Object.entries(ringing).find(([, v]) => v)?.[0];
    if (r && r !== active?.id) setSelected(r);
  }, [ringing]);

  if (!customer) return <p className="p-4 text-slate-500">Choose a customer in the bank app.</p>;
  if (tps.length === 0)
    return (
      <div className="mx-auto max-w-[360px] p-4 text-center text-slate-500" data-testid="trusted-none">
        {customer.name} has no trusted person yet. Start the enrolment call from the dashboard.
      </div>
    );

  return (
    <div className="space-y-2">
      {tps.length > 1 && (
        <div className="mx-auto flex max-w-[360px] gap-1" role="tablist" aria-label="Trusted persons">
          {tps.map((tp) => (
            <button
              key={tp.id}
              role="tab"
              aria-selected={tp.id === active?.id}
              aria-label={`Show ${tp.name}'s phone`}
              onClick={() => setSelected(tp.id)}
              className={cx(
                "relative min-h-11 flex-1 rounded-lg px-2 text-sm font-semibold",
                tp.id === active?.id ? "bg-brand text-white" : "bg-white ring-1 ring-slate-300 dark:bg-slate-800 dark:ring-slate-700",
              )}
            >
              {tp.name.split(" ")[0]} · {tp.status === "ACTIVE" ? "active" : tp.status === "PENDING_CONSENT" ? "pending" : tp.status.toLowerCase()}
              {ringing[tp.id] && <span className="absolute -top-1 -right-1 h-3 w-3 rounded-full bg-high" aria-label="ringing" />}
            </button>
          ))}
        </div>
      )}
      {tps.map((tp) => {
        const client = clients[tp.id]!;
        return (
          <div key={tp.id} hidden={tp.id !== active?.id}>
            <Phone
              testId="trusted"
              personType="trusted"
              personId={tp.id}
              client={client}
              sttFake={me.data?.stt === "fake"}
              devMode={!!me.data?.devRoutes}
              name={tp.name}
              subtitle={`${tp.relation} of ${customer.name.split(" ")[0]} · ${tp.status === "ACTIVE" ? "trusted person" : "pending consent"}`}
              language={tp.preferredLanguage}
              onLanguageChange={(l) => void client.setLanguage(l).then(() => qc.invalidateQueries({ queryKey: ["customers"] }))}
              onRingingChange={(r) => setRinging((m) => (m[tp.id] === r ? m : { ...m, [tp.id]: r }))}
              home={<Alerts client={client} cacheKey={tp.id} language={tp.preferredLanguage} />}
            />
          </div>
        );
      })}
    </div>
  );
}

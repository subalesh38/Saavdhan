import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { BankPanel } from "./components/BankPanel";
import { Dashboard } from "./components/Dashboard";
import { DeviceApp } from "./components/DeviceApp";
import { BankConsole, PhoneLinksPage } from "./components/LivePages";
import { Login } from "./components/Login";
import { SeniorPanel, TrustedPanel } from "./components/PhonePanels";
import { Banner, Button, cx } from "./components/ui";
import { setSession, useApiDown, useSession } from "./lib/api";
import { useCustomers, useMe } from "./lib/queries";

type Tab = "bank" | "senior" | "trusted" | "dashboard";
const TABS: { id: Tab; label: string }[] = [
  { id: "bank", label: "Bank" },
  { id: "senior", label: "Senior" },
  { id: "trusted", label: "Trusted" },
  { id: "dashboard", label: "Dashboard" },
];

/** `#/phone/{senior|trusted}/{id}?t={token}` → the real phone app (no officer sign-in). */
function parseDeviceRoute(hash: string): { personType: "senior" | "trusted"; personId: string; token: string } | null {
  const m = /^#\/phone\/(senior|trusted)\/([^/?#]+)\?(.*)$/.exec(hash);
  if (!m) return null;
  const token = new URLSearchParams(m[3]).get("t");
  return token ? { personType: m[1] as "senior" | "trusted", personId: decodeURIComponent(m[2]!), token } : null;
}

function useHash(): string {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const session = useSession();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: async () => (await fetch("/health")).json() as Promise<{ mode: "simulation" | "live"; stt: string; tts: string }>,
    staleTime: 60_000,
  });
  const device = parseDeviceRoute(hash);
  if (device) return <DeviceApp {...device} />;
  if (!session) return <Login live={health.data?.mode === "live"} />;
  return health.data?.mode === "live" ? <LiveShell /> : <Shell />;
}

type LiveTab = "dashboard" | "console" | "phones";

/** The real application interface (`pnpm voice wake up`). */
function LiveShell() {
  const me = useMe();
  const apiDown = useApiDown();
  const [tab, setTab] = useState<LiveTab>("dashboard");
  const tabs: { id: LiveTab; label: string }[] = [
    { id: "dashboard", label: "Officer dashboard" },
    { id: "console", label: "Bank connection" },
    { id: "phones", label: "Phone apps" },
  ];
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 bg-brand px-4 py-2 text-white">
        <div className="flex items-center gap-2">
          <span aria-hidden className="text-2xl">
            🛡️
          </span>
          <div>
            <h1 className="flex items-center gap-2 text-lg leading-tight font-bold">
              Saavdhan
              <span data-testid="mode-badge" className="rounded bg-green-500 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-white">
                LIVE
              </span>
            </h1>
            <p className="text-xs opacity-80">{me.data ? `${me.data.bankName} · calls show “${me.data.callerId}”` : "…"}</p>
          </div>
        </div>
        <Button variant="ghost" label="Sign out" className="text-white hover:bg-white/10" onClick={() => setSession(null)}>
          Sign out
        </Button>
      </header>
      {apiDown && (
        <div className="px-3 pt-2">
          <Banner tone="error" testId="api-down">
            Cannot reach the Saavdhan server. Retrying automatically…
          </Banner>
        </div>
      )}
      <nav className="flex gap-1 p-2" role="tablist" aria-label="Sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            aria-label={t.label}
            data-testid={`live-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cx(
              "min-h-11 rounded-lg px-4 font-semibold",
              tab === t.id ? "bg-brand text-white" : "bg-white text-slate-700 ring-1 ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <main className="mx-auto w-full max-w-6xl flex-1 p-3">
        {tab === "dashboard" && <Dashboard onFocusCustomer={() => undefined} />}
        {tab === "console" && <BankConsole />}
        {tab === "phones" && <PhoneLinksPage />}
      </main>
    </div>
  );
}

function Shell() {
  const me = useMe();
  const customers = useCustomers();
  const apiDown = useApiDown();
  const list = customers.data?.customers ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("bank");
  const [ringing, setRinging] = useState<{ senior: boolean; trusted: boolean }>({ senior: false, trusted: false });

  useEffect(() => {
    if (!list.length) return;
    if (!selected || !list.some((c) => c.id === selected)) setSelected(list[0]!.id);
  }, [list, selected]);

  const customer = list.find((c) => c.id === selected);
  const setSeniorRinging = useCallback((r: boolean) => setRinging((s) => (s.senior === r ? s : { ...s, senior: r })), []);
  const setTrustedRinging = useCallback((r: boolean) => setRinging((s) => (s.trusted === r ? s : { ...s, trusted: r })), []);

  const panel = (id: Tab, title: string, body: React.ReactNode, wide = false) => (
    <section
      aria-label={title}
      data-testid={`panel-${id}`}
      className={cx(
        "min-w-0 overflow-y-auto rounded-2xl bg-slate-50 p-3 dark:bg-slate-900/40",
        // Below 1024 px only the selected tab is shown; on desktop all four sit side by side.
        tab === id ? "block" : "hidden",
        "lg:block",
        wide ? "lg:col-span-1" : "",
      )}
    >
      <h2 className="mb-2 hidden text-sm font-bold tracking-wide text-slate-500 uppercase lg:block">{title}</h2>
      {body}
    </section>
  );

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 bg-brand px-4 py-2 text-white">
        <div className="flex items-center gap-2">
          <span aria-hidden className="text-2xl">
            🛡️
          </span>
          <div>
            <h1 className="flex items-center gap-2 text-lg leading-tight font-bold">
              Saavdhan
              <span data-testid="mode-badge" className="rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-slate-900">
                SIMULATION
              </span>
            </h1>
            <p className="text-xs opacity-80">{me.data ? `${me.data.bankName} · calls show “${me.data.callerId}”` : "…"}</p>
          </div>
        </div>
        <Button variant="ghost" label="Sign out" className="text-white hover:bg-white/10" onClick={() => setSession(null)}>
          Sign out
        </Button>
      </header>

      <div className="space-y-2 px-3 pt-2 empty:hidden">
        {apiDown && (
          <Banner tone="error" testId="api-down">
            Cannot reach the Saavdhan server. Retrying automatically…{" "}
            <button type="button" className="min-h-11 underline" aria-label="Retry now" onClick={() => location.reload()}>
              Retry now
            </button>
          </Banner>
        )}
        {me.data?.stt === "fake" && (
          <Banner tone="info" testId="stt-test-mode">
            Voice recognition is in <b>test mode</b> (no OPENAI_API_KEY): spoken audio is not understood. Use “Type instead” or the keypad on the phones.
          </Banner>
        )}
      </div>

      <nav className="sticky top-0 z-10 flex gap-1 bg-slate-100 p-2 lg:hidden dark:bg-slate-950" role="tablist" aria-label="Panels">
        {TABS.map((t) => {
          const dot = (t.id === "senior" && ringing.senior) || (t.id === "trusted" && ringing.trusted);
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              aria-label={`${t.label}${dot ? " – phone ringing" : ""}`}
              data-testid={`tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={cx(
                "relative min-h-11 flex-1 rounded-lg text-base font-semibold",
                tab === t.id ? "bg-brand text-white" : "bg-white text-slate-700 ring-1 ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
              )}
            >
              {t.label}
              {dot && <span data-testid={`tab-${t.id}-ringing`} className="absolute top-1 right-1 h-3 w-3 rounded-full bg-high ring-2 ring-white" />}
            </button>
          );
        })}
      </nav>

      <main className="grid flex-1 gap-3 p-3 lg:grid-cols-[minmax(280px,1fr)_380px_380px_minmax(420px,1.6fr)]">
        {panel("bank", "Bank app (simulator)", <BankPanel customers={list} selectedId={selected} onSelect={setSelected} />)}
        {panel("senior", "Senior's phone", <SeniorPanel customer={customer} onRinging={setSeniorRinging} />)}
        {panel("trusted", "Trusted person's phone", <TrustedPanel customer={customer} onRinging={setTrustedRinging} />)}
        {panel("dashboard", "Bank dashboard", <Dashboard onFocusCustomer={setSelected} />, true)}
      </main>
    </div>
  );
}

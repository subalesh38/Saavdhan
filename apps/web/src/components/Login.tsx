import { useState } from "react";
import { api, ApiError, setSession } from "../lib/api";
import { Banner, Button, inputCls } from "./ui";

export function Login({ live = false }: { live?: boolean }) {
  const [email, setEmail] = useState("officer@sahyadri.test");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ token: string }>("/auth/login", { email, passphrase: secret });
      setSession(r.token);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form
        className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-6 shadow-lg ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center gap-2">
          <span className="text-3xl" aria-hidden>
            🛡️
          </span>
          <div>
            <h1 className="text-xl font-bold text-brand dark:text-blue-200">Saavdhan</h1>
            <p className="text-sm text-slate-500" data-testid="login-mode">{live ? "Bank officer sign-in · LIVE application" : "Bank officer sign-in · simulation"}</p>
          </div>
        </div>
        <label className="block">
          <span className="text-sm">E-mail</span>
          <input aria-label="E-mail" data-testid="login-email" className={inputCls} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm">Password</span>
          <input aria-label="Password" data-testid="login-secret" className={inputCls} type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </label>
        {error && <Banner tone="error">{error}</Banner>}
        <Button type="submit" label="Sign in" data-testid="login-submit" className="w-full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
        <p className="text-xs text-slate-500">The password is OFFICER_PASSPHRASE from the server's .env file.</p>
      </form>
    </main>
  );
}

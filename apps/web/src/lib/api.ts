import { useSyncExternalStore } from "react";

/** Thrown for non-2xx responses, carrying the API's {error: {code, message}}. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "saavdhan.session";

function readToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- tiny stores

type Listener = () => void;
function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    set(v: T) {
      if (v === value) return;
      value = v;
      listeners.forEach((l) => l());
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export const sessionStore = store<string | null>(readToken());
/** True while the API cannot be reached (network error / proxy down). */
export const apiDownStore = store(false);

export function setSession(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage blocked: session lives in memory only
  }
  sessionStore.set(token);
}

export function useSession(): string | null {
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
}

export function useApiDown(): boolean {
  return useSyncExternalStore(apiDownStore.subscribe, apiDownStore.get);
}

export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

// ---------------------------------------------------------------- fetch

async function request<T>(method: string, path: string, init: { body?: unknown; form?: FormData; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...init.headers };
  const token = sessionStore.get();
  if (token) headers.authorization = `Bearer ${token}`;
  if (method !== "GET") headers["idempotency-key"] ??= uuid();
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body });
  } catch {
    apiDownStore.set(true);
    throw new ApiError(0, "API_DOWN", "Cannot reach the Saavdhan server");
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    apiDownStore.set(true);
    throw new ApiError(res.status, "API_DOWN", "The Saavdhan server is not responding");
  }
  apiDownStore.set(false);
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && path !== "/auth/login") setSession(null);
    throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? `Request failed (${res.status})`);
  }
  return json as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>("POST", path, { body: body ?? {}, headers }),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, { body }),
  upload: <T>(path: string, form: FormData, headers?: Record<string, string>) => request<T>("POST", path, { form, headers }),
};

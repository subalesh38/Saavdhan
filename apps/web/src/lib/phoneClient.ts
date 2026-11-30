import { api, ApiError, apiDownStore } from "./api";
import type { CallView, PaymentDto } from "./queries";

/** What a phone needs from the server. Officer mode (simulation) and device mode (real phone app) differ only here. */
export interface PhoneClient {
  token(): Promise<{ token: string; wsPath: string }>;
  call(id: string): Promise<CallView>;
  payment(id: string): Promise<PaymentDto>;
  time(): Promise<{ now: string }>;
  setLanguage(lang: string): Promise<void>;
  stopLine(): Promise<void>;
  alerts(): Promise<{ alerts: AlertRow[] }>;
}

export interface AlertRow {
  id: string;
  type: string;
  createdAt: string;
  payload: {
    text?: string;
    scamLikely?: boolean;
    transcript?: string | null;
    signals?: string[];
    items?: { amountPaise: number; payee: string }[];
    status?: string;
    on?: boolean;
    noAnswer?: boolean;
  } & Record<string, unknown>;
}

/** Inside the officer's web app (simulation): uses the officer session. */
export function officerPhoneClient(personType: "senior" | "trusted", personId: string, customerId: string): PhoneClient {
  return {
    token: () => api.get(`/v1/phones/${personType}/${personId}/token`),
    call: (id) => api.get(`/v1/calls/${id}`),
    payment: (id) => api.get(`/v1/payments/${id}`),
    time: () => api.get("/v1/time"),
    setLanguage: async (lang) => {
      await api.put(personType === "senior" ? `/v1/customers/${personId}/language` : `/v1/trusted-persons/${personId}/language`, { preferredLanguage: lang });
    },
    stopLine: async () => {
      await api.post(`/v1/customers/${customerId}/stop-line`);
    },
    alerts: () => api.get(`/v1/trusted-persons/${personId}/alerts?limit=30`),
  };
}

/** A real phone app opened from a personal device link: only that person's phone token, no officer session. */
export function devicePhoneClient(personType: "senior" | "trusted", personId: string, phoneToken: string): PhoneClient {
  const headers = { "x-phone-type": personType, "x-phone-id": personId, "x-phone-token": phoneToken };
  const req = async <T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      apiDownStore.set(true);
      throw new ApiError(0, "API_DOWN", "Cannot reach Saavdhan");
    }
    apiDownStore.set(false);
    const json = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const e = (json as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(res.status, e?.code ?? "ERROR", e?.message ?? `Request failed (${res.status})`);
    }
    return json as T;
  };
  return {
    token: async () => ({ token: phoneToken, wsPath: `/ws/phone/${personType}/${personId}` }),
    call: (id) => req("GET", `/v1/phone/calls/${id}`),
    payment: (id) => req("GET", `/v1/phone/payments/${id}`),
    time: () => req("GET", "/v1/phone/time"),
    setLanguage: async (lang) => {
      await req("PUT", "/v1/phone/language", { preferredLanguage: lang });
    },
    stopLine: async () => {
      await req("POST", "/v1/phone/stop-line", {});
    },
    alerts: () => req("GET", "/v1/phone/alerts"),
  };
}

export interface DeviceProfile {
  personType: "senior" | "trusted";
  personId: string;
  name: string;
  preferredLanguage: string;
  relation?: string;
  status?: string;
  enrolmentStatus?: string;
  stopSwitchOn?: boolean;
  trustedPersonName?: string | null;
  customerName?: string;
  bank: { name: string; callerId: string };
  mode: "simulation" | "live";
  stt: string;
}

export async function deviceProfile(personType: "senior" | "trusted", personId: string, phoneToken: string): Promise<DeviceProfile> {
  const res = await fetch("/v1/phone/profile", { headers: { "x-phone-type": personType, "x-phone-id": personId, "x-phone-token": phoneToken } });
  const json = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "ERROR", e?.message ?? "This phone link is not valid");
  }
  return json as DeviceProfile;
}

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api";

// ---------------------------------------------------------------- API shapes (subset used by the UI)

export interface TrustedPersonDto {
  id: string;
  customerId: string;
  name: string;
  relation: string;
  preferredLanguage: string;
  status: "PENDING_CONSENT" | "ACTIVE" | "REVOKED";
  activeFrom: string | null;
}
export interface CustomerRow {
  id: string;
  externalRef: string;
  name: string;
  ageYears: number;
  preferredLanguage: string;
  enrolmentStatus: string;
  stopSwitchOn: boolean;
  trustedPerson: TrustedPersonDto | null;
  trustedPersons: TrustedPersonDto[];
  pendingChange: { changeId: string; effectiveAt: string; newTrustedPersonName: string | null } | null;
  contacts: { id: string; name: string; relation: string }[];
}
export interface PaymentRow {
  transactionId: string;
  createdAt: string;
  customerId: string;
  customerName: string;
  payeeName: string;
  amountPaise: number;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "BLOCKED";
  status: "COMPLETED" | "HELD" | "APPROVED" | "DECLINED" | "EXPIRED" | "BLOCKED";
  decidedBy: string | null;
  holdExpiresAt: string | null;
  holdPaused: boolean;
  holdRemainingSeconds: number | null;
  reasons: ({ code: string } & Record<string, unknown>)[];
  reasonTexts: string[];
}
export interface PaymentDto {
  transactionId: string;
  amountPaise: number;
  riskLevel: PaymentRow["riskLevel"];
  status: PaymentRow["status"];
  reasons: ({ code: string } & Record<string, unknown>)[];
  holdExpiresAt: string | null;
  holdPaused: boolean;
  holdRemainingSeconds: number | null;
  decidedBy: string | null;
  payee: { name: string };
}
export interface CallRow {
  id: string;
  flow: string;
  personType: string;
  personName: string;
  customerName: string;
  language: string;
  status: string;
  outcome: string | null;
  createdAt: string;
  durationSec: number | null;
}
export interface CallTurnDto {
  index: number;
  speaker: "SYSTEM" | "PERSON";
  key: string | null;
  text: string;
  language: string;
  method: string | null;
  intent: string | null;
  quality: "OK" | "LOW" | "NOISE" | null;
  fallbackNote: string | null;
  createdAt: string;
}
export interface CallView {
  id: string;
  flow: string;
  status: string;
  outcome: string | null;
  personType: string;
  language: string;
  transactionId: string | null;
  turns: CallTurnDto[];
}
export interface Me {
  bankId: string;
  bankName: string;
  callerId: string;
  stt: string;
  devRoutes: boolean;
}

// ---------------------------------------------------------------- hooks

const POLL = 2_000;

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api.get<Me>("/v1/me"), staleTime: 60_000 });

export const useCustomers = () =>
  useQuery({ queryKey: ["customers"], queryFn: () => api.get<{ customers: CustomerRow[] }>("/v1/customers"), refetchInterval: POLL });

export const usePayments = (customerId?: string, limit = 50) =>
  useQuery({
    queryKey: ["payments", customerId ?? "all", limit],
    queryFn: () => api.get<{ payments: PaymentRow[] }>(`/v1/payments?limit=${limit}${customerId ? `&customerId=${customerId}` : ""}`),
    refetchInterval: POLL,
  });

export const usePayment = (id: string | null | undefined, live = true) =>
  useQuery({
    queryKey: ["payment", id],
    queryFn: () => api.get<PaymentDto>(`/v1/payments/${id}`),
    enabled: !!id,
    refetchInterval: live ? 1_000 : false,
  });

/** Server time (dev clock may be advanced): offset = server − browser. */
export function useServerClock() {
  const q = useQuery({ queryKey: ["time"], queryFn: () => api.get<{ now: string; nowIst: string }>("/v1/time"), refetchInterval: 5_000 });
  const [tick, setTick] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (q.data) setOffset(new Date(q.data.now).getTime() - Date.now());
  }, [q.data]);
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return { now: new Date(tick + offset), refetch: q.refetch };
}

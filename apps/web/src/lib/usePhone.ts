import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import type { PhoneClient } from "./phoneClient";
import type { CallView } from "./queries";
import { playServerSpeech, speak, stopSpeaking } from "./speech";

export type PersonType = "senior" | "trusted";
export type ListenMode = "voice" | "keypad";

export interface Bubble {
  id: string;
  kind: "system" | "person" | "note";
  text: string;
  key?: string | null;
  lang?: string;
  intent?: string | null;
  method?: string;
  quality?: "OK" | "LOW" | "NOISE" | null;
  language?: string;
  signals?: string[];
}

export interface IncomingCall {
  callId: string;
  flow: string;
  from: string;
  callToken: string;
  transactionId: string | null;
}

export interface ActiveCall extends IncomingCall {
  ended: string | null;
  bridgedWith: string | null;
}

export interface AlertEvent {
  alertId: string;
  alertType: string;
  text: string;
  payload: unknown;
}

export interface PhoneState {
  connection: "connecting" | "online" | "reconnecting";
  incoming: IncomingCall | null;
  call: ActiveCall | null;
  listen: { mode: ListenMode; timeoutMs: number } | null;
  bubbles: Bubble[];
  busy: boolean;
  voiceMissing: boolean;
  sttUnavailable: boolean;
  error: string | null;
}

const initial: PhoneState = {
  connection: "connecting",
  incoming: null,
  call: null,
  listen: null,
  bubbles: [],
  busy: false,
  voiceMissing: false,
  sttUnavailable: false,
  error: null,
};

let seq = 0;
const bid = () => `b${++seq}`;

function bubblesFromTurns(turns: CallView["turns"]): Bubble[] {
  return turns.map((t) =>
    t.speaker === "SYSTEM"
      ? t.key === "NOTE"
        ? { id: bid(), kind: "note", text: t.text }
        : { id: bid(), kind: "system", text: t.text, key: t.key, lang: t.language }
      : {
          id: bid(),
          kind: "person",
          text: t.method === "KEYPAD" ? `Pressed ${t.text}` : t.text,
          intent: t.intent,
          method: t.method ?? undefined,
          quality: t.quality,
          language: t.language,
        },
  );
}

/**
 * One simulated phone: WebSocket to /ws/phone/:type/:id with automatic reconnect.
 * On reconnect the server replays any live call; if the call vanished (server restart),
 * the transcript is reloaded from the API and the call shows as ended.
 */
export function usePhone(
  personType: PersonType,
  personId: string | null,
  client: PhoneClient,
  opts: { muted: boolean; onAlert?: (a: AlertEvent) => void },
) {
  const clientRef = useRef(client);
  clientRef.current = client;
  const [state, setState] = useState<PhoneState>(initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const qc = useQueryClient();
  const mutedRef = useRef(opts.muted);
  mutedRef.current = opts.muted;
  const onAlertRef = useRef(opts.onAlert);
  onAlertRef.current = opts.onAlert;
  const wsRef = useRef<WebSocket | null>(null);

  const patch = useCallback((fn: (s: PhoneState) => PhoneState) => setState((s) => fn(s)), []);

  const reloadCall = useCallback(
    async (callId: string, markEnded: boolean) => {
      try {
        const view: CallView = await clientRef.current.call(callId);
        const ended = view.status === "COMPLETED" || view.status === "FAILED" ? (view.outcome ?? view.status) : null;
        patch((s) => ({
          ...s,
          bubbles: bubblesFromTurns(view.turns),
          call: s.call && s.call.callId === callId ? { ...s.call, ended: markEnded ? ended : s.call.ended } : s.call,
          listen: markEnded && ended ? null : s.listen,
        }));
      } catch {
        // keep what we have
      }
    },
    [patch],
  );

  useEffect(() => {
    if (!personId) return;
    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let replayCheck: ReturnType<typeof setTimeout> | undefined;
    setState(initial);

    const handle = (e: Record<string, unknown> & { type: string }) => {
      switch (e.type) {
        case "connected": {
          attempt = 0;
          patch((s) => ({ ...s, connection: "online", error: null }));
          // If we were in a call and the server does not replay it shortly, it was lost (e.g. restart).
          const live = stateRef.current.call;
          if (live && !live.ended) replayCheck = setTimeout(() => void reloadCall(live.callId, true), 1_500);
          return;
        }
        case "incoming_call": {
          const inc: IncomingCall = {
            callId: String(e.callId),
            flow: String(e.flow),
            from: String(e.from),
            callToken: String(e.callToken),
            transactionId: (e.transactionId as string | null) ?? null,
          };
          if (replayCheck && stateRef.current.call?.callId === inc.callId) clearTimeout(replayCheck);
          patch((s) => (s.call?.callId === inc.callId && !s.call.ended ? { ...s, call: { ...s.call, callToken: inc.callToken } } : { ...s, incoming: inc }));
          return;
        }
        case "call_answered": {
          const callId = String(e.callId);
          patch((s) => {
            if (s.call?.callId === callId) return { ...s, incoming: null };
            const inc = s.incoming?.callId === callId ? s.incoming : null;
            if (!inc) return s;
            return { ...s, incoming: null, call: { ...inc, ended: null, bridgedWith: null }, bubbles: [], sttUnavailable: false, voiceMissing: false };
          });
          if (e.replay) void reloadCall(callId, false);
          return;
        }
        case "say": {
          if (e.replay) return;
          const text = String(e.text);
          let exact = true;
          if (typeof e.audioUrl === "string" && e.audioUrl) {
            // Live mode: the server's voice; the browser voice only if that audio fails.
            const lang = String(e.lang);
            const rate = Number(e.rate);
            playServerSpeech(e.audioUrl, () => void speak(text, lang, rate, mutedRef.current), mutedRef.current);
          } else {
            exact = speak(text, String(e.lang), Number(e.rate), mutedRef.current);
          }
          patch((s) => ({
            ...s,
            voiceMissing: s.voiceMissing || !exact,
            bubbles: [...s.bubbles, { id: bid(), kind: "system", text: String(e.display ?? text), key: String(e.key), lang: String(e.lang) }],
          }));
          return;
        }
        case "listen":
          patch((s) => ({ ...s, listen: { mode: e.mode as ListenMode, timeoutMs: Number(e.timeoutMs) } }));
          return;
        case "transcript":
          patch((s) => ({
            ...s,
            bubbles: [
              ...s.bubbles,
              {
                id: bid(),
                kind: "person",
                text: String(e.text) || "(nothing heard)",
                quality: e.quality as Bubble["quality"],
                language: String(e.language),
                signals: (e.signals as string[] | undefined) ?? [],
              },
            ],
          }));
          return;
        case "intent":
          patch((s) => {
            const b = [...s.bubbles];
            for (let i = b.length - 1; i >= 0; i--) {
              if (b[i]!.kind === "person") {
                b[i] = { ...b[i]!, intent: (e.intent as string | null) ?? null, method: String(e.method) };
                break;
              }
            }
            return { ...s, bubbles: b };
          });
          return;
        case "note": {
          const text = String(e.text);
          patch((s) => ({
            ...s,
            sttUnavailable: s.sttUnavailable || text.includes("speech service unavailable"),
            bubbles: [...s.bubbles, { id: bid(), kind: "note", text }],
          }));
          return;
        }
        case "bridge_started":
          patch((s) => (s.call ? { ...s, call: { ...s.call, bridgedWith: String(e.peerName) } } : s));
          return;
        case "bridge_ended":
          patch((s) => (s.call ? { ...s, call: { ...s.call, bridgedWith: null } } : s));
          return;
        case "alert":
          onAlertRef.current?.({ alertId: String(e.alertId), alertType: String(e.alertType), text: String(e.text), payload: e.payload });
          void qc.invalidateQueries({ queryKey: ["alerts"] });
          return;
        case "call_ended": {
          const callId = String(e.callId);
          patch((s) => ({
            ...s,
            incoming: s.incoming?.callId === callId ? null : s.incoming,
            call: s.call?.callId === callId ? { ...s.call, ended: String(e.reason), bridgedWith: null } : s.call,
            listen: s.call?.callId === callId ? null : s.listen,
          }));
          void qc.invalidateQueries();
          return;
        }
        default:
          return;
      }
    };

    const connect = async () => {
      if (closed) return;
      try {
        const { token, wsPath } = await clientRef.current.token();
        if (closed) return;
        const proto = location.protocol === "https:" ? "wss" : "ws";
        ws = new WebSocket(`${proto}://${location.host}${wsPath}?token=${encodeURIComponent(token)}`);
        wsRef.current = ws;
        ws.onmessage = (m) => {
          try {
            handle(JSON.parse(String(m.data)));
          } catch {
            // ignore malformed
          }
        };
        ws.onclose = () => {
          if (closed) return;
          patch((s) => ({ ...s, connection: "reconnecting" }));
          schedule();
        };
      } catch {
        patch((s) => ({ ...s, connection: "reconnecting" }));
        schedule();
      }
    };
    const schedule = () => {
      attempt++;
      retry = setTimeout(() => void connect(), Math.min(5_000, 300 * 2 ** Math.min(attempt, 5)));
    };
    void connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      clearTimeout(replayCheck);
      ws?.close();
      stopSpeaking();
    };
  }, [personType, personId, patch, qc, reloadCall]);

  const turn = useCallback(
    async (path: "text" | "dtmf" | "audio", body: unknown, extraHeaders: Record<string, string> = {}) => {
      const call = stateRef.current.call;
      if (!call || call.ended) return;
      patch((s) => ({ ...s, busy: true, error: null }));
      try {
        const headers = { "x-call-token": call.callToken, ...extraHeaders };
        if (path === "audio") await api.upload(`/v1/calls/${call.callId}/turns/audio`, body as FormData, headers);
        else await api.post(`/v1/calls/${call.callId}/turns/${path}`, body, headers);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : "Could not send";
        patch((s) => ({ ...s, error: msg }));
      } finally {
        patch((s) => ({ ...s, busy: false }));
      }
    },
    [patch],
  );

  return {
    state,
    answer: () => state.incoming && control("answer", state.incoming.callId),
    decline: () => state.incoming && control("decline", state.incoming.callId),
    hangup: () => state.call && !state.call.ended && control("hangup", state.call.callId),
    endBridge: () => state.call && control("end_bridge", state.call.callId),
    sendText: (text: string, noise: boolean) => turn("text", { text }, noise ? { "x-simulate-noise": "1" } : {}),
    sendDigit: (digit: string) => {
      patch((s) => ({ ...s, bubbles: [...s.bubbles, { id: bid(), kind: "person", text: `Pressed ${digit}`, method: "KEYPAD" }] }));
      return turn("dtmf", { digit });
    },
    sendAudio: (blob: Blob, noise: boolean) => {
      const form = new FormData();
      form.append("audio", blob, "turn.webm");
      return turn("audio", form, noise ? { "x-simulate-noise": "1" } : {});
    },
    dismissEnded: () => patch((s) => ({ ...s, call: null, bubbles: [], listen: null })),
  };

  function control(type: "answer" | "decline" | "hangup" | "end_bridge", callId: string) {
    stopSpeaking();
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, callId }));
    else patch((st) => ({ ...st, error: "Phone is reconnecting – try again in a moment" }));
  }
}

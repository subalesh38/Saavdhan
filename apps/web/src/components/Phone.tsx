import { useEffect, useRef, useState, type ReactNode } from "react";
import { LANGS, LANG_NAMES, mmss } from "../lib/format";
import { useQuery } from "@tanstack/react-query";
import type { PhoneClient } from "../lib/phoneClient";
import { usePhone, type AlertEvent, type Bubble, type PersonType } from "../lib/usePhone";
import { Banner, Button, Chip, QualityChip, cx, inputCls } from "./ui";

interface PhoneProps {
  personType: PersonType;
  personId: string;
  name: string;
  subtitle?: string;
  language: string;
  onLanguageChange: (lang: string) => void;
  onRingingChange?: (ringing: boolean) => void;
  onAlert?: (a: AlertEvent) => void;
  home?: ReactNode;
  testId: string;
  client: PhoneClient;
  /** Speech recognition is the fake test-mode provider. */
  sttFake: boolean;
  /** Dev-only aids (Simulate noise). */
  devMode: boolean;
  /** Real phone app: fill the screen instead of drawing a phone frame. */
  device?: boolean;
}

const FLOW_LABEL: Record<string, string> = {
  ENROL_SENIOR: "Enrolment",
  TP_CONSENT: "Trusted-person consent",
  WARNING: "Payment check",
  DECISION: "Payment decision",
  STOP_RECOVER: "Payment stopped",
  STOP_LINE: "Saavdhan Stop Line",
  TP_REACTIVATE: "Turn payments back on",
  BRIDGE_LEG: "Family call",
};

export function Phone(props: PhoneProps) {
  const { testId: t } = props;
  const [muted, setMuted] = useState(false);
  const phone = usePhone(props.personType, props.personId, props.client, { muted, onAlert: props.onAlert });
  const { state } = phone;
  const ringing = !!state.incoming && !(state.call && !state.call.ended);

  const onRinging = useRef(props.onRingingChange);
  onRinging.current = props.onRingingChange;
  useEffect(() => {
    onRinging.current?.(ringing);
  }, [ringing]);

  return (
    <div
      data-testid={t}
      className={cx(
        "mx-auto flex w-full flex-col overflow-hidden bg-white text-base dark:bg-slate-900",
        props.device ? "h-[100dvh] max-w-xl" : "h-[720px] max-w-[360px] rounded-[2.2rem] border-[10px] border-slate-800 shadow-xl dark:border-slate-700",
      )}
    >
      <header className="flex items-center justify-between gap-2 bg-brand px-4 py-2 text-white">
        <div className="min-w-0">
          <div className="truncate font-semibold" data-testid={`${t}-name`}>
            {props.name}
          </div>
          <div className="truncate text-xs opacity-80">{props.subtitle}</div>
        </div>
        <div className="flex items-center gap-1">
          <span
            title={state.connection}
            aria-label={`Phone ${state.connection}`}
            data-testid={`${t}-connection`}
            className={cx("h-2.5 w-2.5 rounded-full", state.connection === "online" ? "bg-green-400" : "bg-amber-400")}
          />
          <button
            type="button"
            aria-label={muted ? "Unmute speaker" : "Mute speaker"}
            onClick={() => setMuted((m) => !m)}
            className="min-h-11 min-w-11 rounded-lg text-lg hover:bg-white/10"
          >
            {muted ? "🔇" : "🔊"}
          </button>
        </div>
      </header>

      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-slate-800">
        <label className="text-sm text-slate-600 dark:text-slate-300" htmlFor={`${t}-lang`}>
          Language
        </label>
        <select
          id={`${t}-lang`}
          aria-label="Call language"
          data-testid={`${t}-lang`}
          value={props.language}
          onChange={(e) => props.onLanguageChange(e.target.value)}
          className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-700 dark:bg-slate-800"
        >
          {LANGS.map((l) => (
            <option key={l} value={l}>
              {LANG_NAMES[l]}
            </option>
          ))}
        </select>
      </div>

      {state.connection === "reconnecting" && (
        <div className="px-3 pt-2">
          <Banner tone="warn" testId={`${t}-reconnecting`}>
            Reconnecting to Saavdhan…
          </Banner>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {ringing && state.incoming ? (
          <Incoming
            testId={t}
            from={state.incoming.from}
            flow={state.incoming.flow}
            onAnswer={() => phone.answer()}
            onDecline={() => phone.decline()}
          />
        ) : state.call ? (
          <InCall phone={phone} testId={t} sttFake={props.sttFake} devMode={props.devMode} client={props.client} />
        ) : (
          <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">{props.home}</div>
        )}
      </div>
    </div>
  );
}

function Incoming(p: { from: string; flow: string; onAnswer: () => void; onDecline: () => void; testId: string }) {
  return (
    <div data-testid={`${p.testId}-incoming`} className="flex h-full flex-col items-center justify-between bg-gradient-to-b from-brand to-slate-900 p-6 text-white">
      <div className="mt-6 text-center">
        <div className="text-sm uppercase tracking-wide opacity-80">Incoming call</div>
        <div className="ringing mt-6 text-6xl" aria-hidden>
          📞
        </div>
        <div className="mt-6 text-xl font-bold" data-testid={`${p.testId}-caller-id`}>
          {p.from}
        </div>
        <div className="mt-1 text-sm opacity-80">✔ Verified bank number · {FLOW_LABEL[p.flow] ?? p.flow}</div>
      </div>
      <div className="mb-6 flex w-full justify-around">
        <Button variant="danger" label="Decline call" data-testid={`${p.testId}-decline`} onClick={p.onDecline} className="h-16 w-16 rounded-full text-2xl">
          ✕
        </Button>
        <Button variant="success" label="Answer call" data-testid={`${p.testId}-answer`} onClick={p.onAnswer} className="h-16 w-16 rounded-full text-2xl">
          ✆
        </Button>
      </div>
    </div>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

function InCall({ phone, testId: t, sttFake, devMode, client }: { phone: ReturnType<typeof usePhone>; testId: string; sttFake: boolean; devMode: boolean; client: PhoneClient }) {
  const { state } = phone;
  const call = state.call!;
  const ended = !!call.ended;
  const [showKeypad, setShowKeypad] = useState(false);
  const [text, setText] = useState("");
  const [noise, setNoise] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.listen?.mode === "keypad") setShowKeypad(true);
  }, [state.listen?.mode]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [state.bubbles.length]);
  // A normally ended call returns to the home screen (alerts, Stop Line) after a few seconds.
  // After a server restart the transcript stays so the person can see what happened.
  const dismissRef = useRef(phone.dismissEnded);
  dismissRef.current = phone.dismissEnded;
  useEffect(() => {
    if (!call.ended || call.ended === "SERVER_RESTART") return;
    const timer = setTimeout(() => dismissRef.current(), 5_000);
    return () => clearTimeout(timer);
  }, [call.ended, call.callId]);

  const submitText = async () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    await phone.sendText(v, noise);
    setNoise(false);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5 text-sm dark:border-slate-800">
        <span className="font-semibold" data-testid={`${t}-flow`}>
          {FLOW_LABEL[call.flow] ?? call.flow}
        </span>
        <span className="truncate text-xs text-slate-500" title={call.from}>
          {call.from}
        </span>
      </div>

      <div className="space-y-1 px-3 pt-2">
        {sttFake && <Banner tone="info">Voice recognition is in test mode (no API key): type or use the keypad.</Banner>}
        {state.sttUnavailable && (
          <Banner tone="warn" testId={`${t}-stt-down`}>
            Speech service unavailable – please use the keypad.
          </Banner>
        )}
        {state.voiceMissing && <p className="text-xs text-slate-500 italic">Voice not installed for this language – reading text on screen.</p>}
        {call.flow === "DECISION" && call.transactionId && !ended && <Countdown txId={call.transactionId} testId={t} client={client} />}
        {call.bridgedWith && !ended && (
          <div data-testid={`${t}-bridge`} className="flex items-center justify-between gap-2 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900 ring-1 ring-green-200 dark:bg-green-950 dark:text-green-100 dark:ring-green-800">
            <span>👪 Family call connected with {call.bridgedWith}</span>
            <Button variant="secondary" label="End family call" data-testid={`${t}-end-bridge`} onClick={() => phone.endBridge()} className="text-sm">
              End family call
            </Button>
          </div>
        )}
      </div>

      <div ref={listRef} data-testid={`${t}-transcript`} aria-live="polite" className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
        {state.bubbles.map((b) => (
          <BubbleView key={b.id} b={b} />
        ))}
      </div>

      {state.error && (
        <div className="px-3">
          <Banner tone="error">{state.error}</Banner>
        </div>
      )}

      {ended ? (
        <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-800" data-testid={`${t}-call-ended`}>
          <p className="text-center text-sm">
            Call ended {call.ended === "SERVER_RESTART" ? "(server restarted)" : `(${call.ended})`}
          </p>
          <Button variant="secondary" label="Close call screen" className="w-full" onClick={() => phone.dismissEnded()} />
        </div>
      ) : (
        <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-800">
          {showKeypad && (
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Keypad">
              {KEYS.map((k) => (
                <Button key={k} variant="secondary" label={`Key ${k}`} data-testid={`${t}-key-${k}`} disabled={state.busy} onClick={() => void phone.sendDigit(k)}>
                  {k}
                </Button>
              ))}
            </div>
          )}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void submitText();
            }}
          >
            <input
              aria-label="Type instead"
              placeholder="Type instead…"
              data-testid={`${t}-type-input`}
              className={inputCls}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Button type="submit" label="Send typed answer" data-testid={`${t}-type-send`} disabled={state.busy || !text.trim()}>
              ➤
            </Button>
          </form>
          <div className="flex items-center gap-2">
            <Button variant="ghost" label={showKeypad ? "Hide keypad" : "Show keypad"} data-testid={`${t}-keypad-toggle`} onClick={() => setShowKeypad((s) => !s)}>
              ⌨
            </Button>
            <MicButton testId={t} busy={state.busy} onRecorded={async (blob) => {
              await phone.sendAudio(blob, noise);
              setNoise(false);
            }} />
            <Button variant="danger" label="Hang up" data-testid={`${t}-hangup`} onClick={() => phone.hangup()}>
              ⏻
            </Button>
          </div>
          {devMode && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" data-testid={`${t}-noise`} checked={noise} onChange={(e) => setNoise(e.target.checked)} className="h-5 w-5" />
              Simulate noise (next answer)
            </label>
          )}
        </div>
      )}
    </div>
  );
}

function BubbleView({ b }: { b: Bubble }) {
  if (b.kind === "note") return <p className="text-center text-xs text-slate-500 italic dark:text-slate-400" data-testid="note">{b.text}</p>;
  if (b.kind === "system")
    return (
      <div className="max-w-[88%] rounded-2xl rounded-tl-sm bg-slate-200 px-3 py-2 text-[15px] leading-snug text-slate-900 dark:bg-slate-800 dark:text-slate-100" data-testid="say" data-key={b.key ?? ""} data-lang={b.lang ?? ""}>
        {b.text}
      </div>
    );
  return (
    <div className="ml-auto flex max-w-[88%] flex-col items-end gap-1" data-testid="person-turn">
      <div className="rounded-2xl rounded-tr-sm bg-blue-600 px-3 py-2 text-[15px] text-white">{b.text}</div>
      <div className="flex flex-wrap justify-end gap-1">
        {b.intent !== undefined && <Chip className="bg-brand/10 text-brand dark:bg-blue-900 dark:text-blue-100" testId="intent-chip">{b.intent ?? "no match"}</Chip>}
        {b.language && b.language !== "other" && <Chip className="bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-100" testId="lang-chip">{b.language}</Chip>}
        {b.quality && <QualityChip q={b.quality} />}
        {b.signals?.map((s) => (
          <Chip key={s} className="bg-high text-white" testId="scam-chip">
            {s}
          </Chip>
        ))}
      </div>
    </div>
  );
}

function Countdown({ txId, testId, client }: { txId: string; testId: string; client: PhoneClient }) {
  const p = useQuery({ queryKey: ["phone-payment", txId], queryFn: () => client.payment(txId), refetchInterval: 1_000 });
  const time = useQuery({ queryKey: ["phone-time"], queryFn: () => client.time(), refetchInterval: 10_000 });
  const [tick, setTick] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (time.data) setOffset(new Date(time.data.now).getTime() - Date.now());
  }, [time.data]);
  useEffect(() => {
    const i = setInterval(() => setTick(Date.now()), 500);
    return () => clearInterval(i);
  }, []);
  const now = new Date(tick + offset);
  if (!p.data) return null;
  if (p.data.status !== "HELD") return null;
  const text = p.data.holdPaused
    ? `Timer paused · ${mmss(p.data.holdRemainingSeconds ?? 0)} left`
    : p.data.holdExpiresAt
      ? `Decide within ${mmss((new Date(p.data.holdExpiresAt).getTime() - now.getTime()) / 1000)}`
      : "";
  return (
    <div data-testid={`${testId}-countdown`} className="rounded-lg bg-amber-50 px-3 py-1.5 text-center text-sm font-semibold text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950 dark:text-amber-100 dark:ring-amber-800">
      ⏳ {text}
    </div>
  );
}

/** Press and hold to record (MediaRecorder webm/opus); release to send. Keyboard: hold Space/Enter. */
function MicButton({ onRecorded, busy, testId }: { onRecorded: (b: Blob) => Promise<void>; busy: boolean; testId: string }) {
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chunks = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const start = async () => {
    if (rec || busy) return;
    setError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("no mic"), { name: "NotSupportedError" });
      streamRef.current ??= await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
      const r = new MediaRecorder(streamRef.current, { mimeType: type });
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => void onRecorded(new Blob(chunks.current, { type: "audio/webm" }));
      r.start();
      setRec(r);
    } catch (e) {
      const name = (e as Error).name;
      setError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "Microphone is blocked. Allow it in the browser's address bar – or use the keypad or 'Type instead'."
          : "No microphone available. Use the keypad or 'Type instead'.",
      );
    }
  };
  const stop = () => {
    if (!rec) return;
    if (rec.state !== "inactive") rec.stop();
    setRec(null);
  };

  return (
    <div className="flex flex-1 flex-col items-center">
      <button
        type="button"
        aria-label={rec ? "Recording – release to send" : "Hold to talk"}
        data-testid={`${testId}-mic`}
        disabled={busy}
        onPointerDown={(e) => {
          e.preventDefault();
          void start();
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onKeyDown={(e) => {
          if ((e.key === " " || e.key === "Enter") && !e.repeat) {
            e.preventDefault();
            void start();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === " " || e.key === "Enter") stop();
        }}
        className={cx(
          "flex h-16 w-16 items-center justify-center rounded-full text-2xl text-white select-none disabled:opacity-60",
          rec ? "recording bg-high" : "bg-brand hover:bg-brand-light",
        )}
      >
        {busy ? <span className="h-6 w-6 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden /> : "🎙"}
      </button>
      <span className="mt-1 text-xs text-slate-500">{busy ? "Understanding…" : rec ? "Listening… release to send" : "Hold to talk"}</span>
      {error && (
        <p role="alert" data-testid={`${testId}-mic-error`} className="mt-1 text-center text-xs text-high">
          {error}
        </p>
      )}
    </div>
  );
}

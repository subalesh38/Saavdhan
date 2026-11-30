import type { TtsOutput } from "./tts.js";

export type PhonePersonType = "senior" | "trusted";
export type ListenMode = "voice" | "keypad";

/** Server → phone events (WebSocket /ws/phone/:personType/:personId). */
export type ServerPhoneEvent =
  | { type: "incoming_call"; callId: string; flow: string; from: string; callToken: string; transactionId?: string | null }
  | { type: "call_answered"; callId: string }
  | { type: "say"; callId: string; key: string; text: string; display: string; lang: string; rate: number; audioUrl?: string }
  | { type: "listen"; callId: string; mode: ListenMode; timeoutMs: number }
  | { type: "transcript"; callId: string; text: string; language: string; quality: "OK" | "LOW" | "NOISE"; signals?: string[] }
  | { type: "intent"; callId: string; intent: string | null; method: "VOICE" | "KEYPAD" }
  | { type: "note"; callId: string; text: string }
  | { type: "bridge_started"; callId: string; peerCallId: string; peerName: string }
  | { type: "bridge_ended"; callId: string }
  | { type: "alert"; alertId: string; alertType: string; text: string; payload: unknown }
  | { type: "call_ended"; callId: string; reason: string };

/** Phone → server events. Speech/keys go through the HTTP turn routes, not the socket. */
export type ClientPhoneEvent =
  | { type: "answer"; callId: string }
  | { type: "decline"; callId: string }
  | { type: "hangup"; callId: string }
  | { type: "end_bridge"; callId: string };

export interface PlaceCallRequest {
  callId: string;
  personType: PhonePersonType;
  personId: string;
  flow: string;
  /** Caller id shown on the phone, e.g. the bank name. */
  from: string;
  /** Per-call secret the phone sends with its turns (X-Call-Token). */
  callToken: string;
  /** The held payment this call is about (DECISION), for the countdown. */
  transactionId?: string | null;
}

export interface TelephonyHandlers {
  onAnswer(callId: string): void;
  onDecline(callId: string): void;
  onHangup(callId: string): void;
  onEndBridge(callId: string): void;
}

/**
 * Telephony abstraction. WebPhoneProvider (apps/api) drives browser phones over WebSocket;
 * a real carrier integration implements the same interface (see PstnTelephonyProvider).
 */
export interface TelephonyProvider {
  readonly name: string;
  setHandlers(h: TelephonyHandlers): void;
  /** Start ringing. Answer/decline arrive through the handlers. */
  placeCall(req: PlaceCallRequest): Promise<void>;
  say(callId: string, out: TtsOutput): Promise<void>;
  listen(callId: string, opts: { mode: ListenMode; timeoutMs: number }): Promise<void>;
  hangup(callId: string, reason: string): Promise<void>;
  /** Connect two live calls so the people can talk directly. */
  bridge(callA: string, callB: string, names: { a: string; b: string }): Promise<void>;
  unbridge(callA: string, callB: string): Promise<void>;
  /** Out-of-band events to a call's phone (transcript, intent, note). */
  notify(callId: string, event: ServerPhoneEvent): Promise<void>;
  /** Push an event to a person's phone outside any call (alerts). */
  push(personType: PhonePersonType, personId: string, event: ServerPhoneEvent): Promise<void>;
}

/**
 * NOT IMPLEMENTED – documented stub for a real telephony provider (PSTN/SIP, hosted in India).
 *
 * Mapping when implementing:
 * - placeCall  → carrier "create call" API with a status-callback URL; answered → handlers.onAnswer,
 *                busy/no-answer/failed → handlers.onDecline (the ring timeout still applies).
 * - say        → play `out.text` with the carrier's TTS in `out.lang` (or an audio URL from a TtsProvider).
 * - listen     → record the caller (or stream media) and POST the audio to /v1/calls/:id/turns/audio;
 *                DTMF digits → /v1/calls/:id/turns/dtmf. Keypad mode: gather digits only.
 * - bridge     → conference both call legs; unbridge → remove them from the conference.
 * - hangup     → carrier "end call".
 * - notify/push→ no-op for PSTN (or SMS for alerts, if the bank allows it).
 * Must never collect OTP, PIN or password; recordings off by default (VoiceSettings.storeAudio=false).
 */
export class PstnTelephonyProvider implements TelephonyProvider {
  readonly name = "pstn-stub";
  private fail(): never {
    throw new Error("PstnTelephonyProvider is a documented stub and is not implemented");
  }
  setHandlers(): void {}
  placeCall(): Promise<void> {
    this.fail();
  }
  say(): Promise<void> {
    this.fail();
  }
  listen(): Promise<void> {
    this.fail();
  }
  hangup(): Promise<void> {
    this.fail();
  }
  bridge(): Promise<void> {
    this.fail();
  }
  unbridge(): Promise<void> {
    this.fail();
  }
  notify(): Promise<void> {
    this.fail();
  }
  push(): Promise<void> {
    this.fail();
  }
}

import type {
  ClientPhoneEvent,
  ListenMode,
  PhonePersonType,
  PlaceCallRequest,
  ServerPhoneEvent,
  TelephonyHandlers,
  TelephonyProvider,
  TtsOutput,
} from "@saavdhan/voice";

export interface PhoneConnection {
  send(data: string): void;
}

const CLIENT_TYPES = new Set(["answer", "decline", "hangup", "end_bridge"]);

/**
 * Simulated phones in the browser, connected over WebSocket (/ws/phone/:personType/:personId).
 * A person may have several tabs open; every event goes to all of them.
 */
export class WebPhoneProvider implements TelephonyProvider {
  readonly name = "web-phone";
  private readonly connections = new Map<string, Set<PhoneConnection>>();
  /** Live calls and the state needed to replay them to a phone that (re)connects. */
  private readonly calls = new Map<
    string,
    {
      personType: PhonePersonType;
      personId: string;
      incoming: ServerPhoneEvent;
      answered: boolean;
      lastListen: ServerPhoneEvent | null;
      bridge: ServerPhoneEvent | null;
    }
  >();
  private handlers: TelephonyHandlers | null = null;
  /** Every event sent, in order (bounded). Used by tests and the voice demo. */
  readonly history: { personType: PhonePersonType; personId: string; event: ServerPhoneEvent }[] = [];

  constructor(private readonly historyLimit = 5_000) {}

  setHandlers(h: TelephonyHandlers): void {
    this.handlers = h;
  }

  connect(personType: PhonePersonType, personId: string, conn: PhoneConnection): () => void {
    const key = `${personType}:${personId}`;
    const set = this.connections.get(key) ?? new Set();
    set.add(conn);
    this.connections.set(key, set);
    this.replay(personType, personId, conn);
    return () => {
      set.delete(conn);
      if (set.size === 0) this.connections.delete(key);
    };
  }

  /** Resend the live call state to one connection (page reload, reconnect after a network or server blip). */
  private replay(personType: PhonePersonType, personId: string, conn: PhoneConnection): void {
    for (const [callId, c] of this.calls) {
      if (c.personType !== personType || c.personId !== personId) continue;
      const events: ServerPhoneEvent[] = [c.incoming];
      if (c.answered) events.push({ type: "call_answered", callId });
      if (c.bridge) events.push(c.bridge);
      if (c.lastListen) events.push(c.lastListen);
      for (const e of events) {
        try {
          conn.send(JSON.stringify({ ...e, replay: true }));
        } catch {
          // ignore
        }
      }
    }
  }

  isConnected(personType: PhonePersonType, personId: string): boolean {
    return (this.connections.get(`${personType}:${personId}`)?.size ?? 0) > 0;
  }

  /** Handle a message from a phone. Only the phone a call belongs to may act on it. */
  handleClientMessage(personType: PhonePersonType, personId: string, msg: unknown): { ok: boolean; error?: string } {
    if (!msg || typeof msg !== "object") return { ok: false, error: "invalid message" };
    const m = msg as Partial<ClientPhoneEvent>;
    if (typeof m.type !== "string" || !CLIENT_TYPES.has(m.type) || typeof m.callId !== "string") {
      return { ok: false, error: "invalid message" };
    }
    const owner = this.calls.get(m.callId);
    if (!owner || owner.personType !== personType || owner.personId !== personId) return { ok: false, error: "unknown call" };
    const h = this.handlers;
    if (!h) return { ok: false, error: "not ready" };
    if (m.type === "answer") h.onAnswer(m.callId);
    else if (m.type === "decline") h.onDecline(m.callId);
    else if (m.type === "hangup") h.onHangup(m.callId);
    else h.onEndBridge(m.callId);
    return { ok: true };
  }

  private send(personType: PhonePersonType, personId: string, event: ServerPhoneEvent): void {
    this.history.push({ personType, personId, event });
    if (this.history.length > this.historyLimit) this.history.splice(0, this.history.length - this.historyLimit);
    const payload = JSON.stringify(event);
    for (const c of this.connections.get(`${personType}:${personId}`) ?? []) {
      try {
        c.send(payload);
      } catch {
        // A dead socket is cleaned up on close.
      }
    }
  }

  private toCall(callId: string, event: ServerPhoneEvent): void {
    const owner = this.calls.get(callId);
    if (!owner) return;
    if (event.type === "call_answered") owner.answered = true;
    if (event.type === "listen") owner.lastListen = event;
    if (event.type === "bridge_started") owner.bridge = event;
    if (event.type === "bridge_ended") owner.bridge = null;
    this.send(owner.personType, owner.personId, event);
  }

  async placeCall(req: PlaceCallRequest): Promise<void> {
    const incoming: ServerPhoneEvent = { type: "incoming_call", callId: req.callId, flow: req.flow, from: req.from, callToken: req.callToken, transactionId: req.transactionId ?? null };
    this.calls.set(req.callId, { personType: req.personType, personId: req.personId, incoming, answered: false, lastListen: null, bridge: null });
    this.send(req.personType, req.personId, incoming);
  }

  async say(callId: string, out: TtsOutput): Promise<void> {
    this.toCall(callId, { type: "say", callId, key: out.key, text: out.text, display: out.display, lang: out.lang, rate: out.rate, ...(out.audioUrl ? { audioUrl: out.audioUrl } : {}) });
  }

  async listen(callId: string, opts: { mode: ListenMode; timeoutMs: number }): Promise<void> {
    this.toCall(callId, { type: "listen", callId, mode: opts.mode, timeoutMs: opts.timeoutMs });
  }

  async hangup(callId: string, reason: string): Promise<void> {
    this.toCall(callId, { type: "call_ended", callId, reason });
    this.calls.delete(callId);
  }

  async bridge(callA: string, callB: string, names: { a: string; b: string }): Promise<void> {
    this.toCall(callA, { type: "bridge_started", callId: callA, peerCallId: callB, peerName: names.b });
    this.toCall(callB, { type: "bridge_started", callId: callB, peerCallId: callA, peerName: names.a });
  }

  async unbridge(callA: string, callB: string): Promise<void> {
    this.toCall(callA, { type: "bridge_ended", callId: callA });
    this.toCall(callB, { type: "bridge_ended", callId: callB });
  }

  async notify(callId: string, event: ServerPhoneEvent): Promise<void> {
    this.toCall(callId, event);
  }

  async push(personType: PhonePersonType, personId: string, event: ServerPhoneEvent): Promise<void> {
    this.send(personType, personId, event);
  }
}

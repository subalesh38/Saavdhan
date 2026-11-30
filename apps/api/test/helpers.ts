import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { TestClock, type DomainEventName, type DomainEvents } from "@saavdhan/core";
import { FakeSttProvider, Lexicon, loadVoiceSettings, type PhonePersonType, type ServerPhoneEvent, type SttFixture } from "@saavdhan/voice";
import { buildApp } from "../src/app.js";
import { loadEnv, type Env } from "../src/config.js";
import type { Deps, WebhookSender } from "../src/deps.js";
import { InMemoryJobQueue } from "../src/jobs/queue.js";
import type { OpenRouterAudioClient } from "../src/voice/openrouter.js";
import { seed, truncateAll, type SeedResult } from "../src/seed-data.js";
import { ManualTimers } from "../src/voice/timers.js";
import type { VoiceService } from "../src/voice/voice-service.js";
import { WebPhoneProvider } from "../src/voice/web-phone.js";

export const WEBHOOK_URL = "https://bank.example.test/saavdhan/webhooks";
export const rs = (rupees: number) => rupees * 100;
/** 2 Nov 2026, 10:30 IST. */
export const TEST_START = new Date(Date.UTC(2026, 10, 2, 5, 0, 0));

export interface RecordedWebhook {
  url: string;
  body: string;
  headers: Record<string, string>;
  event: string;
  payload: { id: string; type: string; createdAt: string; data: Record<string, unknown> };
}

export class RecordingWebhookSender implements WebhookSender {
  readonly received: RecordedWebhook[] = [];
  /** Number of upcoming calls that should fail with HTTP 503. */
  failNext = 0;
  attempts = 0;

  async post(url: string, body: string, headers: Record<string, string>) {
    this.attempts++;
    if (this.failNext > 0) {
      this.failNext--;
      return { status: 503 };
    }
    this.received.push({ url, body, headers, event: headers["x-saavdhan-event"] ?? "", payload: JSON.parse(body) });
    return { status: 200 };
  }

  events(): string[] {
    return this.received.map((r) => r.event);
  }
}

export interface TestContext {
  app: FastifyInstance;
  deps: Deps;
  env: Env;
  prisma: PrismaClient;
  clock: TestClock;
  queue: InMemoryJobQueue;
  timers: ManualTimers;
  phones: WebPhoneProvider;
  stt: FakeSttProvider;
  voice: VoiceService;
  webhooks: RecordingWebhookSender;
  seed: SeedResult;
  events: { name: DomainEventName; payload: unknown }[];
  /** Call the API with the seeded bank's key. Writes get a fresh Idempotency-Key unless one is given. */
  api(
    method: "GET" | "POST" | "PUT",
    url: string,
    body?: unknown,
    opts?: { idempotencyKey?: string | null; apiKey?: string | null; headers?: Record<string, string> },
  ): Promise<{ status: number; body: any; headers: Record<string, unknown> }>;
  /** Advance the test clock, running every timer and job in time order. */
  advance(ms: number): Promise<void>;
  /** Run everything due now and wait for voice work to finish. */
  settle(): Promise<void>;
  close(): Promise<void>;
}

let sharedPrisma: PrismaClient | undefined;

export async function createTestContext(
  opts: {
    devRoutes?: boolean;
    envOverrides?: Partial<Record<keyof Env, string>>;
    fixtures?: Record<string, SttFixture>;
    /** Fake OpenRouter client: real OpenRouter STT/TTS providers are used instead of the fake STT. */
    openRouter?: OpenRouterAudioClient;
  } = {},
): Promise<TestContext> {
  const base = loadEnv();
  if (!base.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL missing");
  const env = loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: base.TEST_DATABASE_URL,
    RATE_LIMIT_PER_MINUTE: "10000",
    WEBHOOK_BACKOFF_BASE_MS: "1000",
    OPENAI_API_KEY: "",
    DEV_API_KEY: "sk_test_sahyadri",
    OFFICER_PASSPHRASE: "test-passphrase",
    ...opts.envOverrides,
  });
  sharedPrisma ??= new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  const prisma = sharedPrisma;
  const clock = new TestClock(TEST_START);
  const queue = new InMemoryJobQueue(clock);
  const timers = new ManualTimers(clock);
  const phones = new WebPhoneProvider();
  const lexicon = new Lexicon(loadVoiceSettings({}));
  const stt = new FakeSttProvider(structuredClone(opts.fixtures ?? {}), (t) => lexicon.detectLanguage(t));
  const webhooks = new RecordingWebhookSender();
  const { app, deps, voice } = await buildApp({
    env,
    prisma,
    clock,
    queue,
    webhookSender: webhooks,
    devRoutes: opts.devRoutes ?? false,
    voice: { ...(opts.openRouter ? { openRouter: opts.openRouter } : { stt }), phones, timers, settings: loadVoiceSettings({}) },
  });
  await app.ready();

  await truncateAll(prisma);
  const seeded = await seed(prisma, deps.cipher, clock, { apiKey: "sk_test_sahyadri", webhookUrl: WEBHOOK_URL });

  const events: TestContext["events"] = [];
  const names: DomainEventName[] = [
    "WARNING_REQUIRED",
    "DECISION_REQUIRED",
    "BLOCKED_BY_STOP_SWITCH",
    "PAYMENT_DECIDED",
    "STOP_RECOVER_REQUIRED",
    "ENROLMENT_REQUESTED",
    "TRUSTED_PERSON_CONSENT_REQUIRED",
    "TRUSTED_PERSON_CHANGE_REQUESTED",
    "TRUSTED_PERSON_CHANGED",
    "STOP_SWITCH_CHANGED",
  ];
  for (const name of names) deps.bus.on(name, (payload: DomainEvents[typeof name]) => void events.push({ name, payload }));

  async function settle(): Promise<void> {
    for (let i = 0; i < 1000; i++) {
      await voice.idle();
      const ran = (await timers.runDue()) + (await queue.runDue());
      await voice.idle();
      if (ran === 0) return;
    }
    throw new Error("settle: did not converge");
  }

  const ctx: TestContext = {
    app,
    deps,
    env,
    prisma,
    clock,
    queue,
    timers,
    phones,
    stt,
    voice,
    webhooks,
    seed: seeded,
    events,
    async api(method, url, body, o = {}) {
      const headers: Record<string, string> = { ...o.headers };
      const key = o.apiKey === undefined ? seeded.apiKey : o.apiKey;
      if (key) headers["x-api-key"] = key;
      if (method !== "GET") {
        const idem = o.idempotencyKey === undefined ? randomUUID() : o.idempotencyKey;
        if (idem) headers["idempotency-key"] = idem;
      }
      const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as object } : {}) });
      await settle();
      return { status: res.statusCode, body: res.body ? res.json() : null, headers: res.headers };
    },
    async advance(ms) {
      const target = clock.now().getTime() + ms;
      await settle();
      for (let i = 0; i < 100_000; i++) {
        const candidates = [timers.nextDueAt(), ...queue.pending().map((j) => j.runAt.getTime())].filter((t): t is number => t !== null && t <= target);
        if (candidates.length === 0) break;
        clock.set(new Date(Math.max(clock.now().getTime(), Math.min(...candidates))));
        await settle();
      }
      clock.set(new Date(target));
      await settle();
    },
    settle,
    async close() {
      await settle();
      await app.close();
    },
  };
  return ctx;
}

export async function disconnectShared(): Promise<void> {
  await sharedPrisma?.$disconnect();
  sharedPrisma = undefined;
}

export function pay(ctx: TestContext, payee: { name: string; accountRef: string }, amountPaise: number, idempotencyKey?: string, customerRef = "SAH-CUST-0001") {
  return ctx.api("POST", "/v1/payments/evaluate", { customerRef, payee, amountPaise }, { idempotencyKey });
}

export async function auditActions(ctx: TestContext, entityId: string): Promise<string[]> {
  const res = await ctx.api("GET", `/v1/audit?entityId=${entityId}`);
  return (res.body.entries as { action: string }[]).map((e) => e.action);
}

// ------------------------------------------------------------------ simulated phones

export type Person = { type: PhonePersonType; id: string };
export const senior = (ctx: TestContext): Person => ({ type: "senior", id: ctx.seed.customers.suresh });
export const neha = (ctx: TestContext): Person => ({ type: "trusted", id: ctx.seed.trustedPersons.neha });

/** Events sent to a person's phone (optionally only those for one call). */
export function phoneEvents(ctx: TestContext, p: Person, callId?: string): ServerPhoneEvent[] {
  return ctx.phones.history
    .filter((h) => h.personType === p.type && h.personId === p.id)
    .map((h) => h.event)
    .filter((e) => !callId || ("callId" in e && e.callId === callId));
}

/** The latest incoming call on a person's phone. */
export function ringing(ctx: TestContext, p: Person): { callId: string; flow: string; callToken: string } {
  const calls = phoneEvents(ctx, p).filter((e): e is Extract<ServerPhoneEvent, { type: "incoming_call" }> => e.type === "incoming_call");
  const last = calls[calls.length - 1];
  if (!last) throw new Error(`no incoming call for ${p.type}:${p.id}`);
  return last;
}

export async function answer(ctx: TestContext, p: Person, callId = ringing(ctx, p).callId): Promise<string> {
  const r = ctx.phones.handleClientMessage(p.type, p.id, { type: "answer", callId });
  if (!r.ok) throw new Error(r.error);
  await ctx.settle();
  return callId;
}

export async function phoneSend(ctx: TestContext, p: Person, type: "decline" | "hangup" | "end_bridge", callId: string): Promise<void> {
  const r = ctx.phones.handleClientMessage(p.type, p.id, { type, callId });
  if (!r.ok) throw new Error(r.error);
  await ctx.settle();
}

/** Spoken lines (keys) on a call, in order. */
export function saidKeys(ctx: TestContext, p: Person, callId: string): string[] {
  return phoneEvents(ctx, p, callId)
    .filter((e): e is Extract<ServerPhoneEvent, { type: "say" }> => e.type === "say")
    .map((e) => e.key);
}

export function said(ctx: TestContext, p: Person, callId: string): Extract<ServerPhoneEvent, { type: "say" }>[] {
  return phoneEvents(ctx, p, callId).filter((e): e is Extract<ServerPhoneEvent, { type: "say" }> => e.type === "say");
}

export function notes(ctx: TestContext, p: Person, callId: string): string[] {
  return phoneEvents(ctx, p, callId)
    .filter((e): e is Extract<ServerPhoneEvent, { type: "note" }> => e.type === "note")
    .map((e) => e.text);
}

/** Send audio (the fixture id as bytes) through the multipart route, authenticated by the call token. */
export async function speak(ctx: TestContext, callId: string, fixtureId: string): Promise<any> {
  const boundary = "----saavdhan" + randomUUID();
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="turn.webm"\r\nContent-Type: audio/webm\r\n\r\n`),
    Buffer.from(fixtureId, "utf8"),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const token = (ctx.phones.history.map((h) => h.event).find((e) => e.type === "incoming_call" && e.callId === callId) as { callToken: string }).callToken;
  const res = await ctx.app.inject({
    method: "POST",
    url: `/v1/calls/${callId}/turns/audio`,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "x-call-token": token },
    payload: body,
  });
  await ctx.settle();
  if (res.statusCode !== 200) throw new Error(`audio turn failed: ${res.statusCode} ${res.body}`);
  return res.json();
}

export async function typeText(ctx: TestContext, callId: string, text: string): Promise<any> {
  const res = await ctx.api("POST", `/v1/calls/${callId}/turns/text`, { text });
  if (res.status !== 200) throw new Error(`text turn failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function press(ctx: TestContext, callId: string, digit: string): Promise<any> {
  const res = await ctx.api("POST", `/v1/calls/${callId}/turns/dtmf`, { digit });
  if (res.status !== 200) throw new Error(`dtmf turn failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

/** A Whisper-like fixture. */
export function fx(text: string, language: string, o: { nsp?: number; lp?: number; dur?: number } = {}): SttFixture {
  return {
    text,
    language: language as "hi",
    durationSec: o.dur ?? 1.5,
    segments: [{ noSpeechProb: o.nsp ?? 0.02, avgLogprob: o.lp ?? -0.25 }],
  };
}

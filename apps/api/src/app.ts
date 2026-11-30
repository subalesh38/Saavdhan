import "./http/types.js";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type { PrismaClient } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";
import { createEventBus, type Clock } from "@saavdhan/core";
import {
  BrowserTtsProvider,
  FakeSttProvider,
  Lexicon,
  WhisperSttProvider,
  loadVoiceSettings,
  type SttProvider,
  type TtsProvider,
  type VoiceSettings,
} from "@saavdhan/voice";
import type { Env } from "./config.js";
import { FieldCipher } from "./crypto.js";
import { createFetchWebhookSender, type Deps, type WebhookSender } from "./deps.js";
import { rateLimitKey } from "./http/auth.js";
import { installErrorHandling } from "./http/errors.js";
import type { JobQueue } from "./jobs/queue.js";
import { registerJobHandlers } from "./jobs/register.js";
import { authRoutes } from "./routes/auth.js";
import { callTurnRoutes } from "./routes/calls.js";
import { devRoutes } from "./routes/dev.js";
import { v1Routes } from "./routes/v1.js";
import { phoneDeviceRoutes } from "./routes/phone.js";
import { phoneSocketRoutes } from "./routes/ws.js";
import { AudioStore, OpenRouterSttProvider, OpenRouterTtsProvider, createOpenRouterClient, type OpenRouterAudioClient } from "./voice/openrouter.js";
import { ScenarioRunner, type AdjustableClock } from "./scenarios/runner.js";
import { RealTimers, type Timers } from "./voice/timers.js";
import { VoiceService } from "./voice/voice-service.js";
import { WebPhoneProvider } from "./voice/web-phone.js";

export interface BuildAppOptions {
  env: Env;
  prisma: PrismaClient;
  clock: Clock;
  queue: JobQueue;
  webhookSender?: WebhookSender;
  /** Defaults to NODE_ENV === "development". */
  devRoutes?: boolean;
  voice?: {
    stt?: SttProvider;
    tts?: TtsProvider;
    /** Fake OpenRouter client for tests. */
    openRouter?: OpenRouterAudioClient;
    phones?: WebPhoneProvider;
    timers?: Timers;
    settings?: Partial<VoiceSettings>;
  };
}

export async function buildApp(opts: BuildAppOptions): Promise<{ app: FastifyInstance; deps: Deps; voice: VoiceService; phones: WebPhoneProvider }> {
  const app = Fastify({
    logger: {
      level: opts.env.LOG_LEVEL,
      redact: {
        paths: ['req.headers["x-api-key"]', 'req.headers["x-call-token"]', "req.headers.authorization", "*.phone", "phone", "*.phoneEncrypted"],
        censor: "[redacted]",
      },
    },
    bodyLimit: 64 * 1024,
  });

  const bus = createEventBus((name, err) =>
    app.log.error({ event: name, err: err instanceof Error ? err.message : String(err) }, "domain event handler failed"),
  );
  const deps: Deps = {
    env: opts.env,
    prisma: opts.prisma,
    clock: opts.clock,
    queue: opts.queue,
    bus,
    cipher: new FieldCipher(opts.env.ENCRYPTION_KEY),
    logger: app.log,
    webhookSender: opts.webhookSender ?? createFetchWebhookSender(opts.env.WEBHOOK_TIMEOUT_MS),
  };
  app.decorate("deps", deps);

  // ---- voice layer
  // Speech-to-text: OpenRouter (live mode always; simulation when OPENROUTER_API_KEY is set),
  // else OpenAI Whisper (OPENAI_API_KEY), else the fake provider (typed text and keypad only).
  // Text-to-speech: OpenRouter in live mode; the browser voice in the simulation.
  const settings = loadVoiceSettings(process.env, opts.voice?.settings);
  const lexicon = new Lexicon(settings);
  const env = opts.env;
  const openRouter =
    opts.voice?.openRouter ?? (env.OPENROUTER_API_KEY ? createOpenRouterClient(env.OPENROUTER_API_KEY, settings.sttTimeoutMs, env.OPENROUTER_BASE_URL) : null);
  const audioStore = new AudioStore();
  let stt = opts.voice?.stt;
  if (!stt) {
    if (openRouter) {
      stt = new OpenRouterSttProvider(openRouter, {
        model: env.OPENROUTER_STT_MODEL,
        retries: settings.sttRetries,
        maxBytes: settings.sttMaxBytes,
        zdr: env.OPENROUTER_ZDR,
      });
    } else if (env.OPENAI_API_KEY) {
      stt = new WhisperSttProvider({
        apiKey: env.OPENAI_API_KEY,
        timeoutMs: settings.sttTimeoutMs,
        retries: settings.sttRetries,
        maxBytes: settings.sttMaxBytes,
      });
    } else {
      stt = new FakeSttProvider({}, (t) => lexicon.detectLanguage(t));
      app.log.warn("No speech key set (OPENROUTER_API_KEY / OPENAI_API_KEY): using FakeSttProvider. Spoken audio will NOT be understood; use typed turns or the keypad.");
    }
  }
  const tts: TtsProvider =
    opts.voice?.tts ??
    (env.APP_MODE === "live" && openRouter
      ? new OpenRouterTtsProvider(
          openRouter,
          { model: env.OPENROUTER_TTS_MODEL, voice: env.OPENROUTER_TTS_VOICE, sampleRate: env.OPENROUTER_TTS_SAMPLE_RATE, zdr: env.OPENROUTER_ZDR },
          audioStore,
          app.log,
        )
      : new BrowserTtsProvider());
  if (settings.storeAudio) app.log.warn("VOICE_STORE_AUDIO=true is not supported in this prototype; audio is never stored.");
  const phones = opts.voice?.phones ?? new WebPhoneProvider();
  const timers = opts.voice?.timers ?? new RealTimers((key, err) => app.log.error({ key, err: err instanceof Error ? err.message : String(err) }, "voice timer failed"));
  const voice = new VoiceService(deps, { telephony: phones, stt, tts, timers, settings });
  voice.register();
  app.decorate("voice", voice);
  app.addHook("onClose", async () => voice.close());

  registerJobHandlers(deps);
  installErrorHandling(app);
  const devMode = opts.devRoutes ?? opts.env.NODE_ENV === "development";

  // Security headers (JSON API: strict defaults) and CORS for the web app origin only.
  await app.register(helmet, { global: true });
  await app.register(cors, { origin: [opts.env.WEB_ORIGIN], credentials: false, methods: ["GET", "POST", "PUT"] });
  await app.register(rateLimit, {
    global: true,
    max: opts.env.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    keyGenerator: rateLimitKey,
  });
  await app.register(multipart, { limits: { fileSize: settings.sttMaxBytes, files: 1, fields: 5 } });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  app.get("/health", async () => ({ ok: true, mode: env.APP_MODE, stt: stt.name, tts: tts.name }));
  await app.register(authRoutes);
  await app.register(v1Routes, { prefix: "/v1" });
  await app.register(callTurnRoutes, { prefix: "/v1", voice, allowSimulatedNoise: devMode, audioStore });
  await app.register(phoneDeviceRoutes, { prefix: "/v1/phone", voice });
  await app.register(phoneSocketRoutes, { voice, phones });
  if (devMode) {
    if (typeof (opts.clock as AdjustableClock).advance !== "function") throw new Error("dev routes need an adjustable clock");
    const runner = new ScenarioRunner(deps, voice, phones, opts.clock as AdjustableClock, opts.env.DEV_API_KEY);
    await app.register(devRoutes, { prefix: "/dev", runner });
  }
  return { app, deps, voice, phones };
}

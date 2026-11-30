import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashApiKey } from "../crypto.js";
import { AppError } from "../errors.js";
import { API_KEY_HEADER } from "../http/auth.js";
import { verifySession } from "../http/session.js";
import type { AudioStore } from "../voice/openrouter.js";
import type { VoiceService } from "../voice/voice-service.js";

const CALL_TOKEN_HEADER = "x-call-token";
const NOISE_HEADER = "x-simulate-noise";
const textTurn = z.object({ text: z.string().trim().min(1).max(500) }).strict();
const dtmfTurn = z.object({ digit: z.string().regex(/^[0-9*#]$/, "digit must be 0-9, * or #") }).strict();
const callParams = z.object({ id: z.string().min(1).max(64) }).strict();
const AUDIO_TYPES = /^audio\/webm(;|$)/i;

/**
 * Turn input from the phones: POST /v1/calls/:id/turns/{audio|text|dtmf}.
 * Auth: the per-call token from `incoming_call` (X-Call-Token), the owning bank's X-Api-Key, or an officer session.
 * Turns are processed in order per call; no Idempotency-Key is needed.
 */
export async function callTurnRoutes(
  app: FastifyInstance,
  opts: { voice: VoiceService; allowSimulatedNoise: boolean; audioStore?: AudioStore },
): Promise<void> {
  const { voice } = opts;

  function header(req: FastifyRequest, name: string): string | undefined {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  }

  async function authorise(req: FastifyRequest): Promise<string> {
    const { id } = callParams.parse(req.params);
    const callToken = header(req, CALL_TOKEN_HEADER);
    const apiKey = header(req, API_KEY_HEADER);
    const auth = header(req, "authorization");
    let bankId: string | undefined;
    if (apiKey) {
      const bank = await app.deps.prisma.bank.findUnique({ where: { apiKeyHash: hashApiKey(apiKey) } });
      bankId = bank?.id;
    } else if (auth?.startsWith("Bearer ")) {
      const s = verifySession(auth.slice(7), app.deps.env.ENCRYPTION_KEY, Date.now());
      if (s) bankId = (await app.deps.prisma.officer.findUnique({ where: { email: s.email } }))?.bankId;
    }
    if (!callToken && !bankId) throw new AppError(401, "UNAUTHENTICATED", "Missing X-Call-Token, X-Api-Key or officer session");
    if (!voice.canAccessCall(id, { bankId, callToken })) throw new AppError(404, "NOT_FOUND", "Active call not found");
    return id;
  }

  /** "Simulate noise" is a demo aid: honoured only when NODE_ENV=development, ignored otherwise. */
  const noise = (req: FastifyRequest) => opts.allowSimulatedNoise && header(req, NOISE_HEADER) === "1";

  app.post("/calls/:id/turns/text", async (req) => {
    const id = await authorise(req);
    return voice.submitTurn(id, { kind: "text", text: textTurn.parse(req.body).text }, { simulateNoise: noise(req) });
  });

  app.post("/calls/:id/turns/dtmf", async (req) => {
    const id = await authorise(req);
    return voice.submitTurn(id, { kind: "dtmf", digit: dtmfTurn.parse(req.body).digit });
  });

  app.post("/calls/:id/turns/audio", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const id = await authorise(req);
    if (!req.isMultipart()) throw new AppError(400, "BAD_REQUEST", "Send the audio as multipart/form-data (field 'audio')");
    const maxBytes = Math.min(voice.settings.sttMaxBytes, 2 * 1024 * 1024);
    const file = await req.file({ limits: { fileSize: maxBytes, files: 1, fields: 0 } });
    if (!file) throw new AppError(400, "BAD_REQUEST", "Missing audio file");
    if (file.fieldname !== "audio") throw new AppError(400, "BAD_REQUEST", "The file field must be named 'audio'");
    if (!AUDIO_TYPES.test(file.mimetype)) {
      file.file.resume();
      throw new AppError(415, "UNSUPPORTED_AUDIO", "Audio must be audio/webm (opus)");
    }
    const bytes = await file.toBuffer().catch((err: unknown) => {
      if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw new AppError(413, "AUDIO_TOO_LARGE", "Audio is too large (max 2 MB)");
      throw err;
    });
    if (file.file.truncated) throw new AppError(413, "AUDIO_TOO_LARGE", "Audio is too large (max 2 MB)");
    // Raw audio is transcribed and discarded; only the transcript is stored (VoiceSettings.storeAudio=false).
    return voice.submitTurn(id, { kind: "audio", bytes: new Uint8Array(bytes) }, { simulateNoise: noise(req) });
  });

  /**
   * Server-generated speech for one spoken line (live mode). The id is random and short-lived (10 min);
   * audio is kept in memory only. 502 → the phone falls back to the browser voice.
   */
  app.get("/tts/:file", async (req, reply) => {
    const { file } = z.object({ file: z.string().max(64) }).strict().parse(req.params);
    const m = /^([0-9a-f-]{36})\.wav$/.exec(file);
    const audio = m && opts.audioStore ? opts.audioStore.get(m[1]!) : undefined;
    if (!audio) throw new AppError(404, "NOT_FOUND", "Audio not found or expired");
    let wav: Buffer;
    try {
      wav = await audio;
    } catch {
      throw new AppError(502, "TTS_FAILED", "Speech could not be generated; read the text on screen");
    }
    return reply.header("content-type", "audio/wav").header("cache-control", "no-store").send(wav);
  });
}

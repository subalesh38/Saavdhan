import { fileURLToPath } from "node:url";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: z.string().url().optional(),
  ENCRYPTION_KEY: z
    .string()
    .refine((s) => Buffer.from(s, "base64").length === 32, "ENCRYPTION_KEY must be 32 bytes, base64-encoded"),
  DEV_API_KEY: z.string().optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  /** Officer sign-in attempts per minute (per IP). */
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  WEBHOOK_BACKOFF_BASE_MS: z.coerce.number().int().min(1).default(2000),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(100).default(5000),
  /** Optional. Without it the app uses FakeSttProvider (typed text only) and logs a warning. */
  OPENAI_API_KEY: z.string().optional(),
  /** Dashboard sign-in secret for seeded officers. Empty = officer sign-in disabled. */
  OFFICER_PASSPHRASE: z.string().optional(),
  /** Officer session lifetime. */
  OFFICER_SESSION_HOURS: z.coerce.number().int().min(1).max(72).default(8),
  /** The web app origin allowed by CORS. */
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
  /**
   * simulation = demo (`pnpm simulation run`): simulated bank, seeded people, scenarios.
   * live = real application interface (`pnpm voice wake up`): requires OPENROUTER_API_KEY.
   */
  APP_MODE: z.enum(["simulation", "live"]).default("simulation"),
  /** OpenRouter: one key for speech-to-text and text-to-speech. */
  OPENROUTER_API_KEY: z.string().optional(),
  /** Optional API base (default https://openrouter.ai/api/v1) – e.g. a corporate proxy or a local test double. */
  OPENROUTER_BASE_URL: z.string().url().optional(),
  OPENROUTER_STT_MODEL: z.string().default("openai/whisper-large-v3"),
  OPENROUTER_TTS_MODEL: z.string().default("heygen/heygen-voice-1-turbo:free"),
  OPENROUTER_TTS_VOICE: z.string().default("nadine"),
  /** PCM sample rate of the TTS model (HeyGen: 44.1 kHz mono 16-bit). */
  OPENROUTER_TTS_SAMPLE_RATE: z.coerce.number().int().min(8_000).max(96_000).default(44_100),
  /** Route only to zero-data-retention providers. */
  OPENROUTER_ZDR: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
})
  .refine((e) => e.APP_MODE !== "live" || (e.OPENROUTER_API_KEY ?? "").trim().length > 0, {
    message: "APP_MODE=live (pnpm voice wake up) requires OPENROUTER_API_KEY for real speech recognition and voice",
    path: ["OPENROUTER_API_KEY"],
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(overrides: Partial<Record<keyof Env, string>> = {}): Env {
  const parsed = envSchema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${problems}`);
  }
  return parsed.data;
}

export const REPO_ROOT = repoRoot;

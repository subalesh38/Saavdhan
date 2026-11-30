/**
 * Runs the real API for E2E tests (NODE_ENV=development, FakeSttProvider, E2E database) and exposes a
 * tiny control port so a test can restart it: POST http://localhost:3199/restart.
 */
import { execSync, spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = path.join(root, "apps", "api");
dotenv.config({ path: path.join(root, ".env") });

export const E2E_API_PORT = 3100;
export const E2E_CONTROL_PORT = 3199;

const dbUrl = process.env.E2E_DATABASE_URL;
if (!dbUrl) throw new Error("E2E_DATABASE_URL is not set (see .env.example)");
if (dbUrl === process.env.DATABASE_URL) throw new Error("E2E_DATABASE_URL must differ from DATABASE_URL: E2E wipes it");

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: "development",
  PORT: String(E2E_API_PORT),
  DATABASE_URL: dbUrl,
  OFFICER_PASSPHRASE: "e2e-passphrase",
  DEV_API_KEY: "sk_e2e_local_only",
  OPENAI_API_KEY: "",
  LOG_LEVEL: "warn",
  WEB_ORIGIN: "http://localhost:5174",
  RATE_LIMIT_PER_MINUTE: "5000",
  // Every E2E test signs in; keep the production default (10/min) out of the way of the suite.
  AUTH_RATE_LIMIT_PER_MINUTE: "500",
};

execSync("npx prisma migrate deploy", { cwd: apiDir, env, stdio: "inherit" });
execSync("npx tsx prisma/seed.ts", { cwd: apiDir, env, stdio: "inherit" });

let child: ChildProcess | null = null;

function start(): void {
  child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: apiDir, env, stdio: "inherit" });
  child.on("exit", (code) => {
    if (code && code !== 0) console.error(`[e2e] API exited with ${code}`);
  });
}

function stop(): Promise<void> {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  });
}

async function healthy(timeoutMs = 60_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`http://localhost:${E2E_API_PORT}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error("API did not become healthy");
    await new Promise((r) => setTimeout(r, 300));
  }
}

start();

http
  .createServer((req, res) => {
    if (req.method === "POST" && req.url === "/restart") {
      void (async () => {
        await stop();
        start();
        await healthy();
        res.writeHead(200).end("restarted");
      })().catch((err: unknown) => res.writeHead(500).end(String(err)));
      return;
    }
    res.writeHead(404).end();
  })
  .listen(E2E_CONTROL_PORT, "127.0.0.1");

const shutdown = () => {
  void stop().then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

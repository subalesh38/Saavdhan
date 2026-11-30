/**
 * Saavdhan launcher – two words, two modes:
 *
 *   pnpm simulation run   → the demo: simulated bank app + simulated phones + scenarios S1–S10 (demo database)
 *   pnpm voice wake up    → the real application interface: officer dashboard, bank connection console and the
 *                           senior / trusted-person phone apps, with real voice (OpenRouter). Separate live database.
 *
 * Starts PostgreSQL if needed (portable D:\pgsql16 on the dev PC), migrates, prepares data, starts the API and
 * the web app, opens the browser. Ctrl+C stops everything.
 */
import { execSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = path.join(root, "apps", "api");
const webDir = path.join(root, "apps", "web");
dotenv.config({ path: path.join(root, ".env") });

const API_PORT = Number(process.env.PORT ?? 3000);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const WEB_URL = `http://localhost:${WEB_PORT}`;
const children: ChildProcess[] = [];

type Mode = "simulation" | "live";

export function parseWords(argv: string[]): Mode | null {
  const words = argv.join(" ").trim().toLowerCase().replace(/\s+/g, " ");
  if (words === "simulation run") return "simulation";
  if (words === "voice wake up") return "live";
  return null;
}

function usage(): never {
  console.log(`
Saavdhan – choose a mode:

  pnpm simulation run    Run the simulation (demo bank app, simulated phones, scenarios S1–S10)
  pnpm voice wake up     Run the real application interface (real voice; needs OPENROUTER_API_KEY in .env)
`);
  process.exit(1);
}

function log(msg: string): void {
  console.log(`\x1b[36m[saavdhan]\x1b[0m ${msg}`);
}

function fail(msg: string): never {
  console.error(`\x1b[31m[saavdhan] ${msg}\x1b[0m`);
  process.exit(1);
}

function portOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    s.setTimeout(1500);
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("timeout", () => {
      s.destroy();
      resolve(false);
    });
    s.once("error", () => resolve(false));
  });
}

async function ensurePostgres(dbUrl: string): Promise<void> {
  const u = new URL(dbUrl);
  const host = u.hostname || "localhost";
  const port = Number(u.port || 5432);
  if (await portOpen(host, port)) return;
  const pgHome = process.env.SAAVDHAN_PG_HOME ?? "D:\\pgsql16";
  const pgCtl = path.join(pgHome, "pgsql", "bin", process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
  if (existsSync(pgCtl)) {
    log(`PostgreSQL is not running – starting ${pgHome}`);
    execSync(`"${pgCtl}" -D "${path.join(pgHome, "data")}" -l "${path.join(pgHome, "postgres.log")}" -w start`, { stdio: "inherit" });
    if (await portOpen(host, port)) return;
  }
  fail(`PostgreSQL is not reachable at ${host}:${port}. Start it (docker compose up postgres, or your local server) and try again.`);
}

function run(cmd: string, cwd: string, env: NodeJS.ProcessEnv): void {
  execSync(cmd, { cwd, env, stdio: "inherit" });
}

function start(name: string, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" && cmd !== process.execPath });
  child.on("exit", (code) => {
    if (!stopping) fail(`${name} stopped unexpectedly (exit ${code ?? "?"}). See the messages above.`);
  });
  children.push(child);
  return child;
}

async function waitFor(url: string, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // not yet
    }
    if (Date.now() > until) fail(`Timed out waiting for ${url}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

function openBrowser(url: string): void {
  if (process.env.SAAVDHAN_NO_BROWSER) return;
  const cmd = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  try {
    execSync(cmd, { stdio: "ignore" });
  } catch {
    // the URL is printed anyway
  }
}

let stopping = false;
function stopAll(): void {
  if (stopping) return;
  stopping = true;
  log("Stopping…");
  for (const c of children) {
    if (c.pid && c.exitCode === null) {
      try {
        if (process.platform === "win32") execSync(`taskkill /PID ${c.pid} /T /F`, { stdio: "ignore" });
        else c.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
  }
  process.exit(0);
}
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);

function banner(lines: string[]): void {
  const width = Math.max(...lines.map((l) => l.length)) + 4;
  console.log(`\n  ┌${"─".repeat(width)}┐`);
  for (const l of lines) console.log(`  │  ${l.padEnd(width - 2)}│`);
  console.log(`  └${"─".repeat(width)}┘\n`);
}

async function simulation(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) fail("DATABASE_URL is missing in .env (copy .env.example to .env).");
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development", APP_MODE: "simulation", DATABASE_URL: dbUrl, PORT: String(API_PORT) };
  log("Mode: SIMULATION (demo bank, simulated phones, scenarios)");
  await ensurePostgres(dbUrl);
  log("Preparing the demo database…");
  run("npx prisma migrate deploy", apiDir, env);
  run("npx tsx prisma/seed.ts", apiDir, env);
  log("Starting the API and the web app…");
  start("API", process.execPath, ["--import", "tsx", "src/server.ts"], apiDir, env);
  await waitFor(`http://localhost:${API_PORT}/health`);
  start("Web app", "pnpm", ["exec", "vite", "--port", String(WEB_PORT), "--strictPort"], webDir, { ...env, API_TARGET: `http://localhost:${API_PORT}` });
  await waitFor(WEB_URL);
  banner([
    "SAAVDHAN – SIMULATION RUN",
    `Open:      ${WEB_URL}`,
    "Officer:   officer@sahyadri.test",
    `Password:  ${process.env.OFFICER_PASSPHRASE ? "OFFICER_PASSPHRASE from .env" : "(set OFFICER_PASSPHRASE in .env)"}`,
    "Scenarios: Bank dashboard → Demo controls",
    "Stop:      Ctrl+C",
  ]);
  openBrowser(WEB_URL);
}

async function live(): Promise<void> {
  if (!process.env.OPENROUTER_API_KEY?.trim()) {
    fail("voice wake up needs real voice: set OPENROUTER_API_KEY in .env (https://openrouter.ai/keys), then run again.");
  }
  const base = process.env.DATABASE_URL;
  const dbUrl = process.env.LIVE_DATABASE_URL ?? (base ? base.replace(/\/([^/?]+)(\?|$)/, "/saavdhan_live$2") : undefined);
  if (!dbUrl) fail("LIVE_DATABASE_URL (or DATABASE_URL) is missing in .env.");
  if (dbUrl === process.env.DATABASE_URL) fail("LIVE_DATABASE_URL must be a different database from the simulation's DATABASE_URL.");
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", APP_MODE: "live", DATABASE_URL: dbUrl, PORT: String(API_PORT), WEB_ORIGIN: WEB_URL };
  log("Mode: VOICE WAKE UP – real application interface (real voice via OpenRouter)");
  await ensurePostgres(dbUrl);
  log("Preparing the live database (separate from the simulation)…");
  run("npx prisma migrate deploy", apiDir, env);
  run("npx tsx scripts/live-setup.ts", apiDir, env);
  log("Building the web app…");
  run("pnpm exec vite build", webDir, env);
  log("Starting the API and the web app…");
  start("API", process.execPath, ["--import", "tsx", "src/server.ts"], apiDir, env);
  await waitFor(`http://localhost:${API_PORT}/health`);
  start("Web app", "pnpm", ["exec", "vite", "preview", "--port", String(WEB_PORT), "--strictPort"], webDir, { ...env, API_TARGET: `http://localhost:${API_PORT}` });
  await waitFor(WEB_URL);
  banner([
    "SAAVDHAN – VOICE WAKE UP (real application)",
    `Open:     ${WEB_URL}`,
    `Officer:  ${process.env.LIVE_OFFICER_EMAIL ?? "officer@sahyadri.test"} / OFFICER_PASSPHRASE from .env`,
    "Phones:   open each person's link from the 'Phone apps' page",
    "Voice:    OpenRouter (outside India – test with your own voice only)",
    "Stop:     Ctrl+C",
  ]);
  openBrowser(WEB_URL);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = parseWords(process.argv.slice(2));
  if (!mode) usage();
  void (mode === "simulation" ? simulation() : live()).catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
}

import { PrismaClient } from "@prisma/client";
import { OffsetClock, SystemClock } from "@saavdhan/core";
import { buildApp } from "./app.js";
import { loadEnv } from "./config.js";
import { PgBossJobQueue } from "./jobs/queue.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const prisma = new PrismaClient();
  // Development uses an adjustable clock for /dev/clock/advance.
  const clock = env.NODE_ENV === "development" ? new OffsetClock() : new SystemClock();
  const logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {} };
  const queue = new PgBossJobQueue(env.DATABASE_URL, logger);

  const { app, voice } = await buildApp({ env, prisma, clock, queue });
  await queue.start();
  // Calls live in memory: anything left from a previous process is closed, and paused holds resume (safe default).
  await voice.recoverAfterRestart();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await queue.stop();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  if (env.NODE_ENV === "development") app.log.info("dev routes enabled: POST /dev/clock/advance, POST /dev/reset");
}

main().catch((err: unknown) => {
  console.error("fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});

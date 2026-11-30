import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../src/config.js";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Apply all migrations to TEST_DATABASE_URL. */
export function prepareTestDatabase(): string {
  const env = loadEnv();
  const url = env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set (see .env.example)");
  if (url === env.DATABASE_URL) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL: tests wipe the database");
  execSync("npx prisma migrate deploy", {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
  return url;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  prepareTestDatabase();
  console.log("Test database migrated");
}

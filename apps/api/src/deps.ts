import type { PrismaClient } from "@prisma/client";
import type { Clock, EventBus } from "@saavdhan/core";
import type { Env } from "./config.js";
import type { FieldCipher } from "./crypto.js";
import type { JobQueue } from "./jobs/queue.js";

/** pino-compatible subset. */
export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
  debug(obj: object, msg?: string): void;
}

export interface WebhookSender {
  post(url: string, body: string, headers: Record<string, string>): Promise<{ status: number }>;
}

export interface Deps {
  env: Env;
  prisma: PrismaClient;
  clock: Clock;
  queue: JobQueue;
  bus: EventBus;
  cipher: FieldCipher;
  logger: Logger;
  webhookSender: WebhookSender;
}

export function createFetchWebhookSender(timeoutMs: number): WebhookSender {
  return {
    async post(url, body, headers) {
      const res = await fetch(url, {
        method: "POST",
        body,
        headers: { "content-type": "application/json", ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: res.status };
    },
  };
}

import type { Bank } from "@prisma/client";
import type { Deps } from "../deps.js";
import type { VoiceService } from "../voice/voice-service.js";

export interface IdempotencyState {
  recordId: string;
  key: string;
  replayed: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    deps: Deps;
    voice: VoiceService;
  }
  interface FastifyRequest {
    bank: Bank | null;
    idempotency: IdempotencyState | null;
  }
}

export {};

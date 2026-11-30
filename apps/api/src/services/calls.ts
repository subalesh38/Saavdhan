import type { Deps } from "../deps.js";
import { notFound } from "../errors.js";

/** A call with its turns (transcripts only), scoped to the bank. */
export async function getCallView(deps: Deps, bankId: string, callId: string) {
  const call = await deps.prisma.call.findFirst({
    where: { id: callId, customer: { bankId } },
    include: { turns: { orderBy: { index: "asc" } } },
  });
  if (!call) throw notFound("Call");
  return {
    id: call.id,
    customerId: call.customerId,
    transactionId: call.transactionId,
    trustedPersonId: call.trustedPersonId,
    personType: call.personType,
    flow: call.flow,
    status: call.status,
    outcome: call.outcome,
    language: call.language,
    createdAt: call.createdAt.toISOString(),
    startedAt: call.startedAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    turns: call.turns.map((t) => ({
      index: t.index,
      speaker: t.speaker,
      key: t.key,
      stepKey: t.stepKey,
      text: t.text,
      language: t.language,
      method: t.method,
      intent: t.intent,
      quality: t.quality,
      noSpeechProb: t.noSpeechProb,
      avgLogprob: t.avgLogprob,
      durationSec: t.durationSec,
      fallbackNote: t.fallbackNote,
      createdAt: t.createdAt.toISOString(),
    })),
  };
}

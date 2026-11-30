/**
 * pnpm voice:demo — plays voice test story 1 (the full scam story) in the terminal and prints every turn.
 * Uses TEST_DATABASE_URL (it is wiped), a simulated clock, simulated phones and fixture transcripts.
 */
import type { ServerPhoneEvent } from "@saavdhan/voice";
import { prepareTestDatabase } from "../test/prepare-db.js";
import { answer, createTestContext, disconnectShared, fx, neha, pay, phoneSend, ringing, rs, senior, speak, type TestContext } from "../test/helpers.js";

const DAY = 86_400_000;
const C = { dim: "\x1b[2m", bold: "\x1b[1m", cyan: "\x1b[36m", yellow: "\x1b[33m", green: "\x1b[32m", magenta: "\x1b[35m", reset: "\x1b[0m" };

let cursor = 0;
function flush(ctx: TestContext, names: Record<string, string>): void {
  for (const h of ctx.phones.history.slice(cursor)) {
    const who = names[`${h.personType}:${h.personId}`] ?? h.personType;
    const e: ServerPhoneEvent = h.event;
    const tag = `${C.dim}[${who}]${C.reset}`;
    switch (e.type) {
      case "incoming_call":
        console.log(`${tag} ${C.bold}☎ incoming ${e.flow} call${C.reset}`);
        break;
      case "say":
        console.log(`${tag} ${C.cyan}SAAVDHAN (${e.key}, ${e.lang}):${C.reset} ${e.display}`);
        break;
      case "transcript":
        console.log(`${tag} ${C.green}PERSON:${C.reset} "${e.text}" ${C.dim}(${e.language}, ${e.quality})${C.reset}`);
        break;
      case "intent":
        console.log(`${tag} ${C.dim}  → intent ${e.intent ?? "none"} via ${e.method}${C.reset}`);
        break;
      case "note":
        console.log(`${tag} ${C.yellow}${e.text}${C.reset}`);
        break;
      case "bridge_started":
      case "bridge_ended":
        console.log(`${tag} ${C.magenta}${e.type.replace("_", " ")}${C.reset}`);
        break;
      case "alert":
        console.log(`${tag} ${C.magenta}🔔 ${e.alertType}: ${e.text}${C.reset}`);
        break;
      case "call_ended":
        console.log(`${tag} ${C.dim}call ended (${e.reason})${C.reset}\n`);
        break;
      default:
        break;
    }
  }
  cursor = ctx.phones.history.length;
}

async function main(): Promise<void> {
  prepareTestDatabase();
  const ctx = await createTestContext({
    fixtures: {
      warn: fx("ग्रुप मध्ये trading tips मिळतात", "mr"),
      talk: fx("baat karao", "hi"),
      roko: fx("roko", "hi"),
      stop: fx("band kara", "mr"),
    },
  });
  const names = { [`senior:${ctx.seed.customers.suresh}`]: "Suresh (senior)", [`trusted:${ctx.seed.trustedPersons.neha}`]: "Neha (daughter)" };
  const step = (t: string) => console.log(`\n${C.bold}=== ${t}${C.reset}`);
  try {
    step("Day 0: Rs 40,000 to new payee A");
    console.log((await pay(ctx, { name: "Payee A", accountRef: "A-0001" }, rs(40_000))).body.riskLevel);
    await ctx.advance(2 * DAY);

    step("Day 2: Rs 45,000 to new payee B → MEDIUM → warning call to Suresh");
    console.log((await pay(ctx, { name: "Payee B", accountRef: "B-0002" }, rs(45_000))).body.riskLevel);
    const warn = await answer(ctx, senior(ctx));
    await speak(ctx, warn, "warn");
    flush(ctx, names);

    await ctx.advance(3 * DAY);
    step("Day 5: Rs 2,00,000 to payee A → HIGH → held, decision call to Neha");
    const high = await pay(ctx, { name: "Payee A", accountRef: "A-0001" }, rs(200_000));
    console.log(high.body.riskLevel, high.body.status);
    const tp = await answer(ctx, neha(ctx));
    await speak(ctx, tp, "talk");
    const leg = ringing(ctx, senior(ctx)).callId;
    await answer(ctx, senior(ctx), leg);
    flush(ctx, names);
    console.log(`${C.dim}... Neha and Suresh talk (hold paused) ...${C.reset}`);
    await phoneSend(ctx, neha(ctx), "end_bridge", tp);
    await speak(ctx, tp, "roko");
    flush(ctx, names);

    step("Stop & recover call to Suresh");
    const stop = await answer(ctx, senior(ctx));
    await speak(ctx, stop, "stop");
    await ctx.advance(10_000);
    flush(ctx, names);

    const payment = await ctx.api("GET", `/v1/payments/${high.body.transactionId}`);
    const customer = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: ctx.seed.customers.suresh } });
    step("Result");
    console.log(`Payment ${payment.body.status} (decided by ${payment.body.decidedBy}); stop switch ${customer.stopSwitchOn ? "ON" : "off"}.`);
  } finally {
    await ctx.close();
    await disconnectShared();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});

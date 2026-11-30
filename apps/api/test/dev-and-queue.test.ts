import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "../src/config.js";
import { PgBossJobQueue } from "../src/jobs/queue.js";
import { createTestContext, disconnectShared, pay, rs } from "./helpers.js";

afterAll(disconnectShared);

describe("dev routes", () => {
  it("are not registered unless enabled", async () => {
    const ctx = await createTestContext();
    try {
      expect((await ctx.app.inject({ method: "POST", url: "/dev/reset" })).statusCode).toBe(404);
    } finally {
      await ctx.close();
    }
  });

  it("clock advance expires due holds; reset reseeds", async () => {
    const ctx = await createTestContext({ devRoutes: true });
    try {
      const held = await pay(ctx, { name: "Ruby Hall Clinic", accountRef: "RUBY-9" }, rs(60_000));
      // Inject does not run queued jobs, so this proves the sweep inside /dev/clock/advance expires the hold.
      const adv = await ctx.app.inject({ method: "POST", url: "/dev/clock/advance", payload: { seconds: 61 } });
      expect(adv.json().sweep.expiredHolds).toBe(1);
      expect((await ctx.api("GET", `/v1/payments/${held.body.transactionId}`)).body.status).toBe("EXPIRED");

      const reset = await ctx.app.inject({ method: "POST", url: "/dev/reset" });
      expect(reset.statusCode).toBe(200);
      expect(await ctx.prisma.transaction.count()).toBe(0);
      expect(await ctx.prisma.customer.count()).toBe(3);
    } finally {
      await ctx.close();
    }
  });
});

describe("PgBossJobQueue", () => {
  it("delivers a delayed job through Postgres", async () => {
    const env = loadEnv();
    const logs: object[] = [];
    const logger = { info: () => {}, warn: () => {}, debug: () => {}, error: (o: object) => void logs.push(o) };
    const queue = new PgBossJobQueue(env.TEST_DATABASE_URL!, logger, { sweepCron: null });
    const received: string[] = [];
    let done: () => void = () => {};
    const got = new Promise<void>((r) => (done = r));
    queue.register("hold-expiry", async ({ transactionId }) => {
      received.push(transactionId);
      done();
    });
    await queue.start();
    try {
      await queue.send("hold-expiry", { transactionId: "tx-pgboss-1" }, { delayMs: 1_000 });
      await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 20_000))]);
      expect(received).toEqual(["tx-pgboss-1"]);
      expect(logs).toEqual([]);
    } finally {
      await queue.stop();
    }
  });
});

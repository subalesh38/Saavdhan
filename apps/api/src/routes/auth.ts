import type { FastifyInstance } from "fastify";
import { officerLoginRequest } from "@saavdhan/shared";
import { AppError } from "../errors.js";
import { secretsEqual, signSession } from "../http/session.js";

/** Officer sign-in for the web app. Returns a short-lived bearer session. */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/auth/login",
    { config: { rateLimit: { max: app.deps.env.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } },
    async (req) => {
      const { prisma, env } = app.deps;
      const body = officerLoginRequest.parse(req.body);
      const expected = env.OFFICER_PASSPHRASE;
      if (!expected) throw new AppError(503, "SIGN_IN_DISABLED", "Officer sign-in is not configured (OFFICER_PASSPHRASE)");
      const officer = await prisma.officer.findUnique({ where: { email: body.email.toLowerCase() }, include: { bank: true } });
      // Same error for unknown e-mail and wrong secret.
      if (!officer || !secretsEqual(body.passphrase, expected)) throw new AppError(401, "INVALID_CREDENTIALS", "E-mail or passphrase is wrong");
      // Real time: advancing the demo bank clock must not sign the officer out.
      const exp = Date.now() + env.OFFICER_SESSION_HOURS * 3_600_000;
      return {
        token: signSession({ email: officer.email, exp }, env.ENCRYPTION_KEY),
        expiresAt: new Date(exp).toISOString(),
        officer: { name: officer.name, email: officer.email },
        bank: { id: officer.bank.id, name: officer.bank.name, callerId: officer.bank.callerId },
      };
    },
  );
}

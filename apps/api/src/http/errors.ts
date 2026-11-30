import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { ApiError } from "@saavdhan/shared";
import { AppError } from "../errors.js";

function body(code: string, message: string, details?: ApiError["error"]["details"]): ApiError {
  return { error: details ? { code, message, details } : { code, message } };
}

/** One error shape for everything. Never leaks stack traces, SQL, or request values. */
export function installErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, request, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send(body(err.code, err.message));
    }
    if (err instanceof ZodError) {
      const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      return reply.code(400).send(body("VALIDATION_ERROR", "Request validation failed", details));
    }
    const status = (err as FastifyError).statusCode;
    if (status === 429) {
      return reply.code(429).send(body("RATE_LIMITED", "Too many requests; slow down"));
    }
    if (typeof status === "number" && status >= 400 && status < 500) {
      // Framework errors (bad JSON, wrong content type, body too large). Messages may echo input, so keep generic.
      request.log.info({ code: (err as FastifyError).code ?? null }, "request rejected by framework");
      return reply.code(status).send(body("BAD_REQUEST", "Malformed request"));
    }
    request.log.error({ err: { name: err.name, message: err.message, stack: err.stack } }, "unhandled error");
    return reply.code(500).send(body("INTERNAL_ERROR", "Something went wrong"));
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send(body("NOT_FOUND", "Route not found"));
  });
}

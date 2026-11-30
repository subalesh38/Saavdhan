import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { VoiceService } from "../voice/voice-service.js";
import type { WebPhoneProvider } from "../voice/web-phone.js";

const params = z.object({ personType: z.enum(["senior", "trusted"]), personId: z.string().min(1).max(64) }).strict();
const query = z.object({ token: z.string().min(1).max(256) }).strict();
const id = z.string().min(1).max(64);
/** Every phone → server message, strictly validated (unknown fields rejected). */
const clientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("answer"), callId: id }).strict(),
  z.object({ type: z.literal("decline"), callId: id }).strict(),
  z.object({ type: z.literal("hangup"), callId: id }).strict(),
  z.object({ type: z.literal("end_bridge"), callId: id }).strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);

/**
 * Simulated phone: GET /ws/phone/:personType/:personId?token=...
 * The token comes from GET /v1/phones/:personType/:personId/token (bank API key or officer session).
 * On connect the server replays any live call of that person, so a reconnecting phone resumes the call view.
 */
export async function phoneSocketRoutes(app: FastifyInstance, opts: { voice: VoiceService; phones: WebPhoneProvider }): Promise<void> {
  app.get("/ws/phone/:personType/:personId", { websocket: true }, (socket, req) => {
    const p = params.safeParse(req.params);
    const q = query.safeParse(req.query);
    if (!p.success || !q.success || !opts.voice.verifyPhoneToken(p.data.personType, p.data.personId, q.data.token)) {
      socket.send(JSON.stringify({ type: "error", error: "UNAUTHENTICATED" }));
      socket.close(4401, "unauthenticated");
      return;
    }
    const { personType, personId } = p.data;
    socket.send(JSON.stringify({ type: "connected", personType, personId }));
    const disconnect = opts.phones.connect(personType, personId, { send: (d) => socket.send(d) });
    socket.on("message", (raw: Buffer) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString("utf8"));
      } catch {
        socket.send(JSON.stringify({ type: "error", error: "INVALID_JSON" }));
        return;
      }
      const msg = clientMessage.safeParse(json);
      if (!msg.success) {
        socket.send(JSON.stringify({ type: "error", error: "INVALID_MESSAGE" }));
        return;
      }
      if (msg.data.type === "ping") {
        socket.send(JSON.stringify({ type: "pong" }));
        return;
      }
      const r = opts.phones.handleClientMessage(personType, personId, msg.data);
      if (!r.ok) socket.send(JSON.stringify({ type: "error", error: r.error }));
    });
    socket.on("close", disconnect);
  });
}

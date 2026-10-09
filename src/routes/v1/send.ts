import { createFileRoute } from "@tanstack/react-router";
import { MAX_BODY_BYTES, RelayError, handler, json, parseBody } from "#/api/http";
import { MAX_MESSAGES_PER_REQUEST, SendRequestEnvelope } from "#/api/schemas";
import { providers } from "#/providers";
import { burstLimiter } from "#/services/burst";
import { sendBatch } from "#/services/send";
import { postgresSendStore } from "#/services/send-store";
import { limitsFor, requireServer } from "#/services/servers";

export const Route = createFileRoute("/v1/send")({
  server: {
    handlers: {
      POST: handler(async (request) => {
        const server = await requireServer(request);
        const body = await parseBody(request, SendRequestEnvelope, MAX_BODY_BYTES);
        if (body.messages.length > MAX_MESSAGES_PER_REQUEST) {
          throw new RelayError(
            413,
            "too_many_messages",
            `At most ${MAX_MESSAGES_PER_REQUEST} messages per request.`,
          );
        }
        const results = await sendBatch(
          { id: server.id, limits: await limitsFor(server) },
          body.messages,
          { store: postgresSendStore, providers: providers(), burst: burstLimiter() },
        );
        return json({ results });
      }),
    },
  },
});

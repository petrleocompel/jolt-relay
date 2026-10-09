import { createFileRoute } from "@tanstack/react-router";
import { handler, json, parseBody } from "#/api/http";
import { ServerRegistration } from "#/api/schemas";
import { limitsFor, registerServer } from "#/services/servers";

export const Route = createFileRoute("/v1/servers")({
  server: {
    handlers: {
      POST: handler(async (request) => {
        const body = await parseBody(request, ServerRegistration);
        const { created, row } = await registerServer(request, body);
        return json(
          { serverId: row.id, status: "active", limits: await limitsFor(row) },
          created ? 201 : 200,
        );
      }),
    },
  },
});

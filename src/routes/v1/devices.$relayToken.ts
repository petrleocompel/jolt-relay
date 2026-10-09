import { createFileRoute } from "@tanstack/react-router";
import { handler, noContent } from "#/api/http";
import { revokeRegistration } from "#/services/devices";

export const Route = createFileRoute("/v1/devices/$relayToken")({
  server: {
    handlers: {
      // 204 whether or not the token existed: the answer must not tell a
      // caller which tokens are live.
      DELETE: handler(async (_request, params) => {
        await revokeRegistration(params.relayToken ?? "");
        return noContent();
      }),
    },
  },
});

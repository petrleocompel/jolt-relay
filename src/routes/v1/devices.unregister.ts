import { createFileRoute } from "@tanstack/react-router";
import { handler, noContent, parseBody } from "#/api/http";
import { DeviceUnregistration } from "#/api/schemas";
import { revokeRegistration } from "#/services/devices";
import { limitByIp } from "#/services/ip-limits";

export const Route = createFileRoute("/v1/devices/unregister")({
  server: {
    handlers: {
      // The token travels in the body so it stays out of access logs (C5).
      // 204 whether or not it existed: the answer must not tell a caller
      // which tokens are live.
      POST: handler(async (request) => {
        limitByIp(request, "devices");
        const body = await parseBody(request, DeviceUnregistration);
        await revokeRegistration(body.relayToken);
        return noContent();
      }),
    },
  },
});

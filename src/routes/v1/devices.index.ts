import { createFileRoute } from "@tanstack/react-router";
import { handler, json, parseBody } from "#/api/http";
import { DeviceRegistration } from "#/api/schemas";
import { registerDevice } from "#/services/devices";
import { limitByIp } from "#/services/ip-limits";

export const Route = createFileRoute("/v1/devices/")({
  server: {
    handlers: {
      POST: handler(async (request) => {
        limitByIp(request, "devices");
        const body = await parseBody(request, DeviceRegistration);
        return json(await registerDevice(body), 201);
      }),
    },
  },
});

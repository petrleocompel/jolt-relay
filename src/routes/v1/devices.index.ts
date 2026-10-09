import { createFileRoute } from "@tanstack/react-router";
import { handler, json, parseBody } from "#/api/http";
import { DeviceRegistration } from "#/api/schemas";
import { registerDevice } from "#/services/devices";

export const Route = createFileRoute("/v1/devices/")({
  server: {
    handlers: {
      POST: handler(async (request) => {
        const body = await parseBody(request, DeviceRegistration);
        return json(await registerDevice(body), 201);
      }),
    },
  },
});

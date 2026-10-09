import { createFileRoute } from "@tanstack/react-router";
import { handler, json } from "#/api/http";
import { env } from "#/env";
import { challengeKey, issueChallenge } from "#/services/challenge";
import { limitByIp } from "#/services/ip-limits";

const key = challengeKey(env.BETTER_AUTH_SECRET);

export const Route = createFileRoute("/v1/challenge")({
  server: {
    handlers: {
      GET: handler(async (request) => {
        limitByIp(request, "challenge");
        const { challenge, expiresAt } = issueChallenge(key);
        return json({ challenge, expiresAt: expiresAt.toISOString() });
      }),
    },
  },
});

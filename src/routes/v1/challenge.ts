import { createFileRoute } from "@tanstack/react-router";
import { handler, json } from "#/api/http";
import { env } from "#/env";
import { challengeKey, issueChallenge } from "#/services/challenge";

const key = challengeKey(env.BETTER_AUTH_SECRET);

export const Route = createFileRoute("/v1/challenge")({
  server: {
    handlers: {
      GET: handler(async () => {
        const { challenge, expiresAt } = issueChallenge(key);
        return json({ challenge, expiresAt: expiresAt.toISOString() });
      }),
    },
  },
});

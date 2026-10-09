import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { randomUUID } from "node:crypto";
import { buildTrustedOrigins } from "#/auth/origins";
import { db } from "#/db";
import * as schema from "#/db/schema";
import { env } from "#/env";

/**
 * Accounts exist only for the admin UI. Nobody signs up: the first admin is
 * seeded from the environment (`pnpm db:seed-admin`), and devices and
 * servers authenticate by other means entirely. The seed script builds its
 * own instance with sign-up allowed, so it goes through Better Auth's public
 * API rather than its internals; the one the app serves never allows it.
 */
export function buildAuth({ allowSignUp }: { allowSignUp: boolean }) {
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),

    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: buildTrustedOrigins({
      baseURL: env.BETTER_AUTH_URL,
      extra: env.TRUSTED_ORIGINS,
      isDevelopment: env.NODE_ENV !== "production",
    }),

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      disableSignUp: !allowSignUp,
    },

    user: {
      additionalFields: {
        role: { type: "string", required: false, input: false, defaultValue: "user" },
      },
    },

    advanced: {
      database: {
        generateId: () => randomUUID(),
      },
    },
  });
}

export const auth = buildAuth({ allowSignUp: false });

export type Auth = typeof auth;

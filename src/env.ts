import { z } from "zod";
import { parseBooleanish } from "#/lib/booleanish";
import "#/lib/zod-locale";

/**
 * Server-only environment. Never import this from a component that ships to
 * the browser — parsing happens at module load and would leak variable names
 * into the client bundle.
 */

/**
 * An optional yes/no variable. Unset and empty (`VAR=` in a .env file) both
 * mean "not set"; anything else must read as a boolean or the relay refuses
 * to start — a typo here must not silently pick a side.
 */
const optionalBooleanish = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw.trim() === "") return undefined;
    const parsed = parseBooleanish(raw);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: "must be true/false, 1/0, yes/no or on/off" });
      return z.NEVER;
    }
    return parsed;
  });

/** An optional positive integer where empty means unset, as with the booleans. */
const optionalPositiveInt = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw.trim() === "") return undefined;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      ctx.addIssue({ code: "custom", message: "must be a positive whole number" });
      return z.NEVER;
    }
    return parsed;
  });

/** Empty string means unset, so `VAR=` in a compose file does not count as a value. */
const optionalString = z
  .string()
  .optional()
  .transform((raw) => (raw?.trim() ? raw : undefined));

export const AttestationMode = z.enum(["off", "log", "enforce"]);
export type AttestationMode = z.infer<typeof AttestationMode>;

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  DATABASE_URL: z.url(),

  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url().default("http://127.0.0.1:3000"),
  /** Extra origins the admin UI may be signed in from, comma-separated. */
  TRUSTED_ORIGINS: z.string().optional(),

  /**
   * Bundle IDs and Android packages devices may register for,
   * comma-separated. Anything else is refused with `app_not_allowed`.
   */
  ALLOWED_APP_IDS: z
    .string()
    .default("cz.peelco.jolt")
    .transform((raw) =>
      raw
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),

  /**
   * How device attestation is treated: `off` skips it, `log` checks and
   * records the outcome but never refuses a registration, `enforce` refuses
   * a missing or invalid one with 403 `attestation_failed`.
   */
  ATTESTATION_MODE: AttestationMode.default("log"),
  /** Apple team the app is signed by, for App Attest. Defaults to APNS_TEAM_ID. */
  APP_ATTEST_TEAM_ID: optionalString,

  // APNs token auth. Without all three, iOS registrations go to the console
  // provider outside production and are refused as provider_unavailable in it.
  APNS_KEY_ID: optionalString,
  APNS_TEAM_ID: optionalString,
  APNS_KEY_P8: optionalString,

  /** Firebase service account JSON (raw or base64) for FCM HTTP v1. Optional. */
  FCM_SERVICE_ACCOUNT: optionalString,
  /** Overrides the project id read from the service account. */
  FCM_PROJECT_ID: optionalString,

  /** Service account JSON (raw or base64) for Play Integrity. Defaults to FCM's. */
  PLAY_INTEGRITY_SERVICE_ACCOUNT: optionalString,
  /** Allowed SHA-256 digests of the app signing certificate, comma-separated. */
  PLAY_INTEGRITY_CERT_SHA256: optionalString,

  /**
   * Daily limits. Unset: an admin sets them at /admin/settings (defaults
   * 500 and 20 000). Set: they win, and the admin page shows them locked.
   */
  LIMIT_PER_REGISTRATION_PER_DAY: optionalPositiveInt,
  LIMIT_PER_SERVER_PER_DAY: optionalPositiveInt,
  /** Whether unknown servers may register themselves. Unset: an admin decides. */
  SERVER_REGISTRATION_OPEN: optionalBooleanish,

  // In-memory burst limits, per process.
  BURST_SERVER_CAPACITY: z.coerce.number().positive().default(200),
  BURST_SERVER_REFILL_PER_SECOND: z.coerce.number().positive().default(20),
  BURST_REGISTRATION_CAPACITY: z.coerce.number().positive().default(20),
  BURST_REGISTRATION_REFILL_PER_SECOND: z.coerce.number().positive().default(0.2),

  /**
   * How many reverse proxies the operator runs in front of the relay. 0 (the
   * default): X-Forwarded-For is ignored and the socket's address counts.
   * N: the address N entries from the right of X-Forwarded-For counts. Set it
   * to the real number — too high lets a client choose its own address.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  // Per-IP limits on the endpoints apps call without credentials.
  RATE_LIMIT_CHALLENGE_CAPACITY: z.coerce.number().positive().default(60),
  RATE_LIMIT_CHALLENGE_REFILL_PER_SECOND: z.coerce.number().positive().default(1),
  RATE_LIMIT_DEVICES_CAPACITY: z.coerce.number().positive().default(30),
  RATE_LIMIT_DEVICES_REFILL_PER_SECOND: z.coerce.number().positive().default(0.5),

  // Retention windows for the cron worker.
  DEAD_REGISTRATION_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  STATS_HOURLY_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  STATS_DAILY_RETENTION_DAYS: z.coerce.number().int().positive().default(730),
  AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(365),

  SENTRY_DSN: optionalString,

  ADMIN_EMAIL: z.email().optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  ADMIN_NAME: z.string().optional(),
});

export const env = envSchema.parse(process.env);

/** True when real Apple credentials are configured. */
export const hasApnsCredentials =
  Boolean(env.APNS_KEY_ID) && Boolean(env.APNS_TEAM_ID) && Boolean(env.APNS_KEY_P8);

/** The team App Attest checks against, if any is configured. */
export const appAttestTeamId = env.APP_ATTEST_TEAM_ID ?? env.APNS_TEAM_ID;

/** The service account Play Integrity uses, if any. */
export const playIntegrityServiceAccount =
  env.PLAY_INTEGRITY_SERVICE_ACCOUNT ?? env.FCM_SERVICE_ACCOUNT;

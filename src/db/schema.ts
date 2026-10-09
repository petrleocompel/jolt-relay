import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const userRole = pgEnum("user_role", ["user", "admin"]);

export const serverStatus = pgEnum("server_status", ["active", "blocked"]);

export const pushProvider = pgEnum("push_provider", ["apns", "fcm"]);

export const devicePlatform = pgEnum("device_platform", ["ios", "android"]);

export const apnsEnvironment = pgEnum("apns_environment", ["production", "sandbox"]);

/**
 * What the relay concluded about an iOS device's App Attest at its latest
 * registration. `unverified` means it could not check (no team configured);
 * `skipped` means ATTESTATION_MODE was `off`. Android devices have no
 * attestation at all (protocol C22), so their column is null.
 */
export const attestationResult = pgEnum("attestation_result", [
  "verified",
  "failed",
  "missing",
  "unverified",
  "skipped",
]);

/**
 * Why a registration stopped working. `replaced`: the same device registered
 * with the same server again. `deleted`: the app called
 * `POST /v1/devices/unregister`. `unregistered`: the provider reported
 * the token gone.
 */
export const revokeReason = pgEnum("revoke_reason", ["replaced", "deleted", "unregistered"]);

/**
 * `MessageKind` in openapi/relay-v1.yaml, plus `invalid` for a message whose
 * kind was missing or unknown — it is still counted, as a rejection.
 */
export const statsKind = pgEnum("stats_kind", ["poke", "test", "invalid"]);

/** Mirrors `SendStatus` in openapi/relay-v1.yaml. */
export const sendOutcome = pgEnum("send_outcome", [
  "ok",
  "unregistered",
  "rate_limited",
  "transient",
  "rejected",
]);

/** The provider a message was counted under; `none` when no registration matched. */
export const statsProvider = pgEnum("stats_provider", ["apns", "fcm", "none"]);

// ---------------------------------------------------------------------------
// Better Auth tables
//
// Property names must match Better Auth's model fields exactly — its Drizzle
// adapter resolves by TS key, not by DB column name. Only the admin UI signs
// in; devices and servers never have accounts.
// ---------------------------------------------------------------------------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  role: userRole("role").notNull().default("user"),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  /** Required by Better Auth >= 1.7, which fills it in on every account it creates. */
  issuer: text("issuer"),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Relay tables
// ---------------------------------------------------------------------------

/**
 * A self-hosted jolt-server, identified by its Ed25519 key. The id is derived
 * from the key (spec §2), so one key is one row forever. `name` and
 * `publicUrl` are only known when the server opted in to sending them.
 */
export const server = pgTable(
  "server",
  {
    id: text("id").primaryKey(),
    /** Base64url of the raw 32-byte Ed25519 public key. */
    publicKey: text("public_key").notNull().unique(),
    name: text("name"),
    publicUrl: text("public_url"),
    version: text("version"),
    status: serverStatus("status").notNull().default("active"),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    blockedReason: text("blocked_reason"),
    /** Free-form admin note, never shown to the server. */
    note: text("note"),
    /** Per-server overrides of the global daily limits. Null follows the global value. */
    limitPerRegistrationPerDay: integer("limit_per_registration_per_day"),
    limitPerServerPerDay: integer("limit_per_server_per_day"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Coarse: only written when it moves by more than a minute. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("server_id_format", sql`${t.id} ~ '^srv_[a-z2-7]{26}$'`),
    check(
      "server_limit_overrides_positive",
      sql`(${t.limitPerRegistrationPerDay} IS NULL OR ${t.limitPerRegistrationPerDay} > 0)
        AND (${t.limitPerServerPerDay} IS NULL OR ${t.limitPerServerPerDay} > 0)`,
    ),
  ],
);

/**
 * One provider token: one app install on one phone. Shared by every server
 * the app registered with, so a token the provider reports gone is retired
 * once, for all of them.
 */
export const device = pgTable(
  "device",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: pushProvider("provider").notNull(),
    platform: devicePlatform("platform").notNull(),
    /** The raw APNs or FCM token. Needed to send; never leaves the relay. */
    token: text("token").notNull(),
    /** APNs only. Null for FCM. */
    environment: apnsEnvironment("environment"),
    appId: text("app_id").notNull(),
    attestationType: text("attestation_type"),
    /** Null for Android, which is never attested. */
    attestationResult: attestationResult("attestation_result"),
    /** Why attestation failed or could not be checked. Never contains the token. */
    attestationDetail: text("attestation_detail"),
    attestedAt: timestamp("attested_at", { withTimezone: true }),
    /** The App Attest key this device last proved itself with. */
    appAttestKeyId: text("app_attest_key_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastRegisteredAt: timestamp("last_registered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Set when the provider reported the token gone. Culled later by cron. */
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("device_provider_token_key").on(t.provider, t.token),
    index("device_invalidated_idx").on(t.invalidatedAt),
  ],
);

/**
 * An App Attest key, after its attestation object checked out. Assertions
 * on later registrations are verified against `publicKey`, and `signCount`
 * must grow every time, which is what makes a replayed assertion useless.
 */
export const appAttestKey = pgTable("app_attest_key", {
  /** Base64 of SHA-256 over the key's public point, as the app reports it. */
  keyId: text("key_id").primaryKey(),
  /** SPKI PEM of the credential certificate's public key. */
  publicKey: text("public_key").notNull(),
  signCount: bigint("sign_count", { mode: "number" }).notNull().default(0),
  appId: text("app_id").notNull(),
  /** `development` or `production`, from the attestation's aaguid. */
  environment: text("environment").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One (device, server) pair, addressed by a `relayToken` of which only the
 * hash is stored. At most one active row per pair: registering again
 * revokes the old one.
 */
export const registration = pgTable(
  "registration",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Hex SHA-256 of the `rt_…` token. */
    tokenHash: text("token_hash").notNull().unique(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => device.id, { onDelete: "cascade" }),
    serverId: text("server_id")
      .notNull()
      .references(() => server.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Coarse: written at most once a minute. */
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: revokeReason("revoked_reason"),
  },
  (t) => [
    uniqueIndex("registration_active_pair_key")
      .on(t.deviceId, t.serverId)
      .where(sql`${t.revokedAt} IS NULL`),
    index("registration_server_idx").on(t.serverId, t.revokedAt),
    index("registration_revoked_idx").on(t.revokedAt),
  ],
);

/**
 * Challenges that have been spent. The challenge itself is stateless (it
 * carries its own expiry and an HMAC, see src/services/challenge.ts), so
 * `GET /v1/challenge` writes nothing; only using one does, which is what
 * makes it single-use. Rows go once they would have expired anyway.
 */
export const usedChallenge = pgTable("used_challenge", {
  challenge: text("challenge").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * The daily counters the per-registration and per-server limits are
 * enforced against. `subject` is `srv:<serverId>` or `reg:<registrationId>`;
 * `day` is the UTC date.
 */
export const usageDaily = pgTable(
  "usage_daily",
  {
    subject: text("subject").notNull(),
    day: date("day").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.subject, t.day] }), index("usage_daily_day_idx").on(t.day)],
);

/**
 * Message counts, never messages. One row per server, hour, kind, provider
 * and outcome; there is deliberately nowhere to put a relay token, a device
 * or an envelope.
 */
export const sendStatsHourly = pgTable(
  "send_stats_hourly",
  {
    serverId: text("server_id")
      .notNull()
      .references(() => server.id, { onDelete: "cascade" }),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    kind: statsKind("kind").notNull(),
    provider: statsProvider("provider").notNull(),
    outcome: sendOutcome("outcome").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.serverId, t.hour, t.kind, t.provider, t.outcome] }),
    index("send_stats_hourly_hour_idx").on(t.hour),
  ],
);

/** The hourly counts rolled up per UTC day, kept long after the hours are gone. */
export const sendStatsDaily = pgTable(
  "send_stats_daily",
  {
    serverId: text("server_id")
      .notNull()
      .references(() => server.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    kind: statsKind("kind").notNull(),
    provider: statsProvider("provider").notNull(),
    outcome: sendOutcome("outcome").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.serverId, t.day, t.kind, t.provider, t.outcome] }),
    index("send_stats_daily_day_idx").on(t.day),
  ],
);

/**
 * Relay-wide settings an admin can change at runtime, one row per key. Read
 * through src/services/settings.ts, which lets an environment variable
 * override — and lock — any of them.
 */
export const relaySetting = pgTable("relay_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
});

/** Every change an admin made, and to what. Kept when the admin is deleted. */
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    adminId: text("admin_id").references(() => user.id, { onDelete: "set null" }),
    /** Copied at write time so the entry still reads after the account is gone. */
    adminEmail: text("admin_email").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    detail: jsonb("detail"),
  },
  (t) => [index("admin_audit_log_at_idx").on(t.at.desc())],
);

export type User = typeof user.$inferSelect;
export type ServerRow = typeof server.$inferSelect;
export type DeviceRow = typeof device.$inferSelect;
export type RegistrationRow = typeof registration.$inferSelect;
export type AppAttestKeyRow = typeof appAttestKey.$inferSelect;
export type AuditLogRow = typeof adminAuditLog.$inferSelect;

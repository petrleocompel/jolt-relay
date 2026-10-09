import { z } from "zod";
import "#/lib/zod-locale";

/**
 * Runtime mirror of openapi/relay-v1.yaml. The YAML is the canonical contract;
 * `pnpm openapi:check` compares these schemas against it and fails CI when
 * the two drift apart.
 */

// --- Components -------------------------------------------------------------

export const ErrorBody = z.object({
  /** Machine-readable, e.g. `server_blocked`. Stable across releases. */
  error: z.string(),
  /** Human-readable detail, for logs. Not stable. */
  message: z.string().optional(),
});

const Base64UrlString = z.string().regex(/^[A-Za-z0-9_-]+$/, "must be unpadded base64url");

export const ServerRegistration = z.object({
  publicKey: Base64UrlString,
  /** Opt-in on the server side. */
  name: z.string().trim().min(1).max(80).optional(),
  /** Opt-in on the server side. */
  publicUrl: z
    .url({ protocol: /^https$/, error: "must be an https URL" })
    .max(2048)
    .optional(),
  version: z.string().trim().min(1).max(64).optional(),
});

export const Limits = z.object({
  perRegistrationPerDay: z.int().positive(),
  perServerPerDay: z.int().positive(),
});

export const ServerStatus = z.enum(["active"]);

export const ServerRegistrationResponse = z.object({
  serverId: z.string(),
  status: ServerStatus,
  limits: Limits,
});

export const Challenge = z.object({
  challenge: z.string(),
  expiresAt: z.iso.datetime(),
});

export const Platform = z.enum(["ios", "android"]);
export const Provider = z.enum(["apns", "fcm"]);
export const ApnsEnvironment = z.enum(["production", "sandbox"]);

export const AppAttestAttestation = z.object({
  type: z.literal("apple-app-attest"),
  challenge: z.string().max(128),
  keyId: z.string().min(1).max(128),
  /** Base64. Only on the first registration with this `keyId`. */
  attestationObject: z.string().max(16_384).optional(),
  /** Base64. On later registrations. */
  assertion: z.string().max(4096).optional(),
});

export const PlayIntegrityAttestation = z.object({
  type: z.literal("play-integrity"),
  challenge: z.string().max(128),
  token: z.string().min(1).max(16_384),
});

export const Attestation = z.discriminatedUnion("type", [
  AppAttestAttestation,
  PlayIntegrityAttestation,
]);

export const DeviceRegistration = z
  .object({
    platform: Platform,
    provider: Provider,
    token: z.string().min(1).max(4096),
    /** Required for `apns`, ignored for `fcm`. */
    environment: ApnsEnvironment.optional(),
    appId: z.string().min(1).max(255),
    serverId: z.string(),
    attestation: Attestation.optional(),
  })
  .superRefine((body, ctx) => {
    if (body.provider === "apns" && !body.environment) {
      ctx.addIssue({ code: "custom", path: ["environment"], message: "is required for apns" });
    }
    // The relay builds an APNs alert pair for iOS and an Android data
    // message for FCM; any other pairing would be accepted and never arrive.
    const expected = body.platform === "ios" ? "apns" : "fcm";
    if (body.provider !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["provider"],
        message: `must be ${expected} for ${body.platform}`,
      });
    }
    if (body.provider === "apns" && !/^[0-9a-fA-F]{32,200}$/.test(body.token)) {
      ctx.addIssue({ code: "custom", path: ["token"], message: "must be a hex APNs token" });
    }
  });

export const DeviceRegistrationResponse = z.object({
  relayToken: z.string(),
});

/**
 * `POST /v1/devices/unregister` (C5). Any string is accepted: a token that
 * is malformed, unknown or already revoked gets the same 204 as a live one.
 */
export const DeviceUnregistration = z.object({
  relayToken: z.string().max(256),
});

export const Envelope = z.object({
  v: z.literal(1),
  kid: z.string(),
  n: z.string(),
  ct: z.string(),
});

export const MessageKind = z.enum(["poke", "test"]);

export const SendMessage = z.object({
  relayToken: z.string(),
  kind: MessageKind,
  envelope: Envelope,
  ttlSeconds: z.int().min(0).max(86_400).optional(),
  collapseId: z.string().min(1).max(64).optional(),
});

/** Most messages one `POST /v1/send` may carry. */
export const MAX_MESSAGES_PER_REQUEST = 100;

export const SendRequest = z.object({
  messages: z.array(SendMessage),
});

/**
 * What `POST /v1/send` actually parses at request level. Each message only
 * has to name its `relayToken`; everything else is checked per message, so
 * one malformed message comes back `rejected` instead of failing its batch.
 */
export const SendRequestEnvelope = z.object({
  messages: z.array(z.looseObject({ relayToken: z.string().max(256) })),
});

export const SendStatus = z.enum(["ok", "unregistered", "rate_limited", "transient", "rejected"]);

export const SendResult = z.object({
  relayToken: z.string(),
  status: SendStatus,
});

export const SendResponse = z.object({
  results: z.array(SendResult),
});

export const Health = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.enum(["up", "down"]),
});

/**
 * Every named component, keyed by its name in the spec. This is what
 * `pnpm openapi:check` walks.
 */
export const components = {
  Error: ErrorBody,
  ServerRegistration,
  Limits,
  ServerStatus,
  ServerRegistrationResponse,
  Challenge,
  Platform,
  Provider,
  ApnsEnvironment,
  AppAttestAttestation,
  PlayIntegrityAttestation,
  Attestation,
  DeviceRegistration,
  DeviceRegistrationResponse,
  DeviceUnregistration,
  Envelope,
  MessageKind,
  SendMessage,
  SendRequest,
  SendStatus,
  SendResult,
  SendResponse,
  Health,
} as const;

export type DeviceRegistrationBody = z.infer<typeof DeviceRegistration>;
export type ServerRegistrationBody = z.infer<typeof ServerRegistration>;
export type SendResultBody = z.infer<typeof SendResult>;

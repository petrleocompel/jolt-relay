import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "#/db";
import { device, registration, server } from "#/db/schema";
import { RelayError } from "#/api/http";
import { attestRegistration, refusesRegistration } from "#/attestation";
import { PlayIntegrityClient } from "#/attestation/play-integrity";
import { appAttestTeamId, env, playIntegrityServiceAccount } from "#/env";
import { parseServiceAccount } from "#/lib/google-auth";
import { generateRelayToken, hashRelayToken, RELAY_TOKEN_PATTERN } from "#/protocol/ids";
import { providers } from "#/providers";
import { postgresAttestationStore } from "#/services/attestation-store";
import { challengeKey } from "#/services/challenge";
import type { AttestationDeps } from "#/attestation";
import type { DeviceRegistrationBody } from "#/api/schemas";

let attestationDeps: Omit<AttestationDeps, "now"> | null = null;

function attestation(): Omit<AttestationDeps, "now"> {
  if (attestationDeps) return attestationDeps;
  const integrity = playIntegrityServiceAccount
    ? new PlayIntegrityClient(
        parseServiceAccount(
          playIntegrityServiceAccount,
          env.PLAY_INTEGRITY_SERVICE_ACCOUNT ? "PLAY_INTEGRITY_SERVICE_ACCOUNT" : "FCM_SERVICE_ACCOUNT",
        ),
      )
    : null;
  attestationDeps = {
    mode: env.ATTESTATION_MODE,
    challengeKey: challengeKey(env.BETTER_AUTH_SECRET),
    store: postgresAttestationStore,
    teamId: appAttestTeamId,
    decodeIntegrity: integrity ? (pkg, token) => integrity.decode(pkg, token) : null,
    certificateDigests: (env.PLAY_INTEGRITY_CERT_SHA256 ?? "")
      .split(",")
      .map((digest) => digest.trim())
      .filter(Boolean),
  };
  return attestationDeps;
}

/**
 * `POST /v1/devices`. Checks, in order: the app is on the allow-list, the
 * server is known and not blocked, the provider is configured, and the
 * attestation (per ATTESTATION_MODE). Then upserts the device by provider
 * token, revokes any earlier registration of it with the same server, and
 * issues a fresh `relayToken` — returned once, stored only as a hash.
 */
export async function registerDevice(body: DeviceRegistrationBody): Promise<{ relayToken: string }> {
  if (!env.ALLOWED_APP_IDS.includes(body.appId)) {
    throw new RelayError(403, "app_not_allowed", "This relay does not serve that app.");
  }

  const [target] = await db
    .select({ id: server.id, status: server.status })
    .from(server)
    .where(eq(server.id, body.serverId))
    .limit(1);
  if (!target) throw RelayError.unknownServer();
  if (target.status === "blocked") throw RelayError.serverBlocked();

  if (!providers()[body.provider]) {
    throw new RelayError(
      503,
      "provider_unavailable",
      `This relay cannot deliver through ${body.provider}.`,
    );
  }

  const outcome = await attestRegistration(body, attestation());
  if (outcome.result === "failed") {
    console.warn(`[attest] ${body.platform} ${outcome.type}: ${outcome.detail} (${env.ATTESTATION_MODE})`);
  }
  if (refusesRegistration(env.ATTESTATION_MODE, outcome)) {
    throw new RelayError(403, "attestation_failed", outcome.detail ?? `Attestation ${outcome.result}.`);
  }

  const environment = body.provider === "apns" ? (body.environment ?? null) : null;
  const relayToken = generateRelayToken();
  const now = new Date();
  const attested = {
    platform: body.platform,
    environment,
    appId: body.appId,
    attestationType: outcome.type,
    attestationResult: outcome.result,
    attestationDetail: outcome.detail ?? null,
    attestedAt: outcome.result === "skipped" || outcome.result === "missing" ? null : now,
    appAttestKeyId: outcome.appAttestKeyId ?? null,
    lastRegisteredAt: now,
    // An app that registers its token again has a working token, whatever
    // the provider said about it before.
    invalidatedAt: null,
  };

  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(device)
      .values({ provider: body.provider, token: body.token, ...attested })
      .onConflictDoUpdate({ target: [device.provider, device.token], set: attested })
      .returning({ id: device.id });
    await tx
      .update(registration)
      .set({ revokedAt: now, revokedReason: "replaced" })
      .where(
        and(
          eq(registration.deviceId, row!.id),
          eq(registration.serverId, body.serverId),
          isNull(registration.revokedAt),
        ),
      );
    await tx.insert(registration).values({
      tokenHash: hashRelayToken(relayToken),
      deviceId: row!.id,
      serverId: body.serverId,
      createdAt: now,
    });
  });

  return { relayToken };
}

/**
 * `DELETE /v1/devices/{relayToken}`. Possession of the token is the
 * authorization; an unknown or already revoked token is not an error, so
 * the answer never says whether a token existed.
 */
export async function revokeRegistration(relayToken: string): Promise<void> {
  if (!RELAY_TOKEN_PATTERN.test(relayToken)) return;
  await db
    .update(registration)
    .set({ revokedAt: sql`now()`, revokedReason: "deleted" })
    .where(and(eq(registration.tokenHash, hashRelayToken(relayToken)), isNull(registration.revokedAt)));
}

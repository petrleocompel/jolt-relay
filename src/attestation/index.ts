import {
  AppAttestError,
  appAttestClientData,
  verifyAssertion,
  verifyAttestation,
} from "#/attestation/app-attest";
import { evaluateVerdict } from "#/attestation/play-integrity";
import { fromBase64 } from "#/protocol/encoding";
import { checkChallenge } from "#/services/challenge";
import type { AppAttestEnvironment } from "#/attestation/app-attest";
import type { IntegrityPayload } from "#/attestation/play-integrity";
import type { DeviceRegistrationBody } from "#/api/schemas";
import type { AttestationMode } from "#/env";

/**
 * Turns a registration's `attestation` into one recorded outcome, per
 * ATTESTATION_MODE. Whether the registration then goes ahead is
 * `refusesRegistration`'s call; this only says what was found.
 */

export type AttestationResult = "verified" | "failed" | "missing" | "unverified" | "skipped";

export interface AttestationOutcome {
  result: AttestationResult;
  type: string | null;
  /** Why it failed or could not be checked. Never contains a token. */
  detail?: string;
  /** The App Attest key the device proved itself with. */
  appAttestKeyId?: string;
}

export interface StoredAppAttestKey {
  publicKeyPem: string;
  signCount: number;
  appId: string;
}

export interface AttestationStore {
  /** Marks a challenge spent. False when it already was. */
  spendChallenge: (challenge: string, expiresAt: Date) => Promise<boolean>;
  findAppAttestKey: (keyId: string) => Promise<StoredAppAttestKey | null>;
  saveAppAttestKey: (key: {
    keyId: string;
    publicKeyPem: string;
    appId: string;
    environment: AppAttestEnvironment;
  }) => Promise<void>;
  /** Moves the counter forward. False when another request got there first. */
  advanceSignCount: (keyId: string, from: number, to: number) => Promise<boolean>;
}

export interface AttestationDeps {
  mode: AttestationMode;
  challengeKey: Buffer;
  store: AttestationStore;
  /** Apple team id. Without it App Attest results are `unverified`. */
  teamId?: string;
  /** Decodes a Play Integrity token. Null without a service account. */
  decodeIntegrity: ((packageName: string, token: string) => Promise<IntegrityPayload>) | null;
  certificateDigests: Array<string>;
  now?: Date;
  /** Test seam for App Attest's root certificate and clock. */
  verifyAttestationObject?: typeof verifyAttestation;
}

/** In `enforce` mode, what refuses a registration. `unverified` does not: the relay could not check. */
export function refusesRegistration(mode: AttestationMode, outcome: AttestationOutcome): boolean {
  return mode === "enforce" && (outcome.result === "failed" || outcome.result === "missing");
}

export async function attestRegistration(
  body: DeviceRegistrationBody,
  deps: AttestationDeps,
): Promise<AttestationOutcome> {
  if (deps.mode === "off") return { result: "skipped", type: body.attestation?.type ?? null };
  const attestation = body.attestation;
  if (!attestation) return { result: "missing", type: null };

  const type = attestation.type;
  const failed = (detail: string): AttestationOutcome => ({ result: "failed", type, detail });

  const expected = body.platform === "ios" ? "apple-app-attest" : "play-integrity";
  if (type !== expected) return failed(`${type} is not valid for ${body.platform}`);

  const now = deps.now ?? new Date();
  const challenge = checkChallenge(deps.challengeKey, attestation.challenge, now);
  if (!challenge.ok) return failed(`challenge is ${challenge.reason}`);
  if (!(await deps.store.spendChallenge(attestation.challenge, challenge.expiresAt))) {
    return failed("challenge was already used");
  }

  const clientData = appAttestClientData(attestation.challenge, body.token, body.serverId);

  if (attestation.type === "play-integrity") {
    if (!deps.decodeIntegrity) {
      return { result: "unverified", type, detail: "Play Integrity is not configured" };
    }
    let payload: IntegrityPayload;
    try {
      payload = await deps.decodeIntegrity(body.appId, attestation.token);
    } catch (error) {
      // Google being unreachable says nothing about the device.
      return { result: "unverified", type, detail: (error as Error).message };
    }
    const verdict = evaluateVerdict(payload, {
      packageName: body.appId,
      clientData,
      now,
      certificateDigests: deps.certificateDigests,
    });
    return verdict.ok ? { result: "verified", type } : failed(verdict.reason);
  }

  if (!deps.teamId) {
    return { result: "unverified", type, detail: "APP_ATTEST_TEAM_ID is not configured" };
  }
  const appId = `${deps.teamId}.${body.appId}`;
  const keyIdBytes = fromBase64(attestation.keyId);
  if (keyIdBytes?.length !== 32) return failed("keyId is not base64 of 32 bytes");
  // The key is stored and looked up under its canonical form, standard
  // base64 with padding (C11), so a client that drops the padding on one
  // registration still finds the key it attested on another.
  const keyId = keyIdBytes.toString("base64");

  try {
    if (attestation.attestationObject) {
      const attestationObject = fromBase64(attestation.attestationObject);
      if (!attestationObject) return failed("attestationObject is not base64");
      const attested = (deps.verifyAttestationObject ?? verifyAttestation)({
        attestationObject,
        keyId: keyIdBytes,
        clientData,
        appId,
        now,
      });
      // A development key comes from a debug build, which talks to the APNs
      // sandbox. One claiming a production token is not a build we shipped.
      if (attested.environment === "development" && body.environment === "production") {
        return failed("development App Attest key with a production APNs token");
      }
      await deps.store.saveAppAttestKey({
        keyId,
        publicKeyPem: attested.publicKeyPem,
        appId: body.appId,
        environment: attested.environment,
      });
      return { result: "verified", type, appAttestKeyId: keyId };
    }

    if (attestation.assertion) {
      const assertion = fromBase64(attestation.assertion);
      if (!assertion) return failed("assertion is not base64");
      const key = await deps.store.findAppAttestKey(keyId);
      if (!key) return failed("keyId has never been attested");
      if (key.appId !== body.appId) return failed("keyId was attested for another app");
      const { signCount } = verifyAssertion({
        assertion,
        clientData,
        publicKeyPem: key.publicKeyPem,
        previousSignCount: key.signCount,
        appId,
      });
      if (!(await deps.store.advanceSignCount(keyId, key.signCount, signCount))) {
        return failed("assertion counter was already used");
      }
      return { result: "verified", type, appAttestKeyId: keyId };
    }
  } catch (error) {
    if (error instanceof AppAttestError) return failed(error.message);
    throw error;
  }

  return failed("neither attestationObject nor assertion was sent");
}

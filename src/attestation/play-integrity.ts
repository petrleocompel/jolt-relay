import { createHash } from "node:crypto";
import { GoogleAccessToken } from "#/lib/google-auth";
import type { FetchLike, ServiceAccount } from "#/lib/google-auth";

/**
 * Play Integrity, server side. The app requests an integrity token bound to
 * the same client data App Attest uses, and the relay asks Google to decode
 * it (`decodeIntegrityToken`) and checks the verdict. Without a service
 * account the relay cannot decode anything, and the outcome is
 * `unverified` rather than a guess.
 */

const PLAY_INTEGRITY_SCOPE = "https://www.googleapis.com/auth/playintegrity";

/** How old an integrity token's request may be when it reaches the relay. */
const MAX_TOKEN_AGE_MS = 10 * 60 * 1000;

/** The parts of `tokenPayloadExternal` the relay reads. */
export interface IntegrityPayload {
  requestDetails?: {
    requestPackageName?: string;
    requestHash?: string;
    nonce?: string;
    timestampMillis?: string | number;
  };
  appIntegrity?: {
    appRecognitionVerdict?: string;
    packageName?: string;
    certificateSha256Digest?: Array<string>;
  };
  deviceIntegrity?: {
    deviceRecognitionVerdict?: Array<string>;
  };
}

/**
 * The encodings of SHA-256(client data) the relay accepts as the request
 * hash (standard requests) or nonce (classic requests): base64url, standard
 * base64 and hex. They are all the same 32 bytes; accepting each spares the
 * app a guess the contract does not settle.
 */
export function expectedRequestHashes(clientData: Buffer): Set<string> {
  const digest = createHash("sha256").update(clientData).digest();
  return new Set([
    digest.toString("base64url"),
    digest.toString("base64"),
    digest.toString("base64").replace(/=+$/, ""),
    digest.toString("hex"),
  ]);
}

export type VerdictCheck = { ok: true } | { ok: false; reason: string };

/** Judges a decoded verdict. Pure, so every rule is testable without Google. */
export function evaluateVerdict(
  payload: IntegrityPayload,
  expected: {
    packageName: string;
    clientData: Buffer;
    now: Date;
    /** Allowed signing certificate digests; empty accepts any Play-recognized build. */
    certificateDigests: Array<string>;
  },
): VerdictCheck {
  const request = payload.requestDetails;
  if (request?.requestPackageName !== expected.packageName) {
    return { ok: false, reason: "token was requested by a different package" };
  }
  const hashes = expectedRequestHashes(expected.clientData);
  const presented = request.requestHash ?? request.nonce;
  if (!presented || !hashes.has(presented)) {
    return { ok: false, reason: "request hash does not match the challenge" };
  }
  const requestedAt = Number(request.timestampMillis);
  if (!Number.isFinite(requestedAt) || Math.abs(expected.now.getTime() - requestedAt) > MAX_TOKEN_AGE_MS) {
    return { ok: false, reason: "token is too old or from the future" };
  }

  const app = payload.appIntegrity;
  if (app?.appRecognitionVerdict !== "PLAY_RECOGNIZED") {
    return { ok: false, reason: `app verdict ${app?.appRecognitionVerdict ?? "missing"}` };
  }
  if (app.packageName !== expected.packageName) {
    return { ok: false, reason: "app verdict is for a different package" };
  }
  if (
    expected.certificateDigests.length > 0 &&
    !(app.certificateSha256Digest ?? []).some((digest) => expected.certificateDigests.includes(digest))
  ) {
    return { ok: false, reason: "app is signed with an unexpected certificate" };
  }

  const device = payload.deviceIntegrity?.deviceRecognitionVerdict ?? [];
  if (!device.includes("MEETS_DEVICE_INTEGRITY") && !device.includes("MEETS_STRONG_INTEGRITY")) {
    return { ok: false, reason: `device verdict ${device.join(",") || "missing"}` };
  }
  return { ok: true };
}

export class PlayIntegrityClient {
  private readonly accessToken: GoogleAccessToken;

  constructor(
    account: ServiceAccount,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.accessToken = new GoogleAccessToken(account, PLAY_INTEGRITY_SCOPE, fetchImpl);
  }

  /** Asks Google to decrypt and verify an integrity token. Throws on any transport or API error. */
  async decode(packageName: string, integrityToken: string): Promise<IntegrityPayload> {
    const response = await this.fetchImpl(
      `https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${await this.accessToken.get()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ integrity_token: integrityToken }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) throw new Error(`Play Integrity answered ${response.status}`);
    const body = (await response.json()) as { tokenPayloadExternal?: IntegrityPayload };
    if (!body.tokenPayloadExternal) throw new Error("Play Integrity returned no payload");
    return body.tokenPayloadExternal;
  }
}

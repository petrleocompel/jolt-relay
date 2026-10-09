import { createPublicKey } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, errors, jwtVerify } from "jose";
import type { KeyObject } from "node:crypto";
import { toBase64Url } from "#/protocol/encoding";
import { SERVER_ID_PATTERN } from "#/protocol/ids";

/** `aud` every server JWT must carry (spec §3). */
export const RELAY_AUDIENCE = "jolt-relay";

/** Longest a token may live, `exp - iat`, in seconds. */
export const MAX_TOKEN_LIFETIME_SECONDS = 300;

/** Clock skew the relay forgives in either direction, in seconds. */
export const CLOCK_SKEW_SECONDS = 60;

/** Why a token was refused. All of them are a 401 to the caller. */
export class ServerJwtError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerJwtError";
  }
}

/** The raw 32-byte Ed25519 public key as a Node key object. */
export function ed25519PublicKey(raw: Uint8Array): KeyObject {
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: toBase64Url(raw) },
    format: "jwk",
  });
}

/**
 * Which server a token claims to be from, read *before* the signature is
 * checked: the relay needs the id to find the key to check it with. Nothing
 * here is trusted until `verifyServerJwt` has run.
 */
export function claimedServerId(token: string): string {
  let issuer: unknown;
  let kid: unknown;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg !== "EdDSA") throw new ServerJwtError("Token must be signed with EdDSA.");
    kid = header.kid;
    issuer = decodeJwt(token).iss;
  } catch (error) {
    if (error instanceof ServerJwtError) throw error;
    throw new ServerJwtError("Token is not a JWT.");
  }
  if (typeof issuer !== "string" || !SERVER_ID_PATTERN.test(issuer)) {
    throw new ServerJwtError("Token iss must be a server id.");
  }
  // The header `kid` is the same id; a token that names two servers is not
  // something any honest client produces.
  if (kid !== undefined && kid !== issuer) {
    throw new ServerJwtError("Token kid and iss name different servers.");
  }
  return issuer;
}

/**
 * Checks a server JWT against the key on record for `serverId`: signature,
 * `aud`, `iss`, expiry with 60 seconds of skew, and a lifetime of at most
 * 300 seconds. Throws `ServerJwtError` on any failure.
 */
export async function verifyServerJwt(
  token: string,
  publicKey: Uint8Array,
  serverId: string,
  now: Date = new Date(),
): Promise<void> {
  let payload: { iat?: number; exp?: number };
  try {
    ({ payload } = await jwtVerify(token, ed25519PublicKey(publicKey), {
      algorithms: ["EdDSA"],
      audience: RELAY_AUDIENCE,
      issuer: serverId,
      clockTolerance: CLOCK_SKEW_SECONDS,
      currentDate: now,
      requiredClaims: ["iat", "exp"],
    }));
  } catch (error) {
    if (error instanceof errors.JWTExpired) throw new ServerJwtError("Token has expired.");
    if (error instanceof errors.JWSSignatureVerificationFailed) {
      throw new ServerJwtError("Token signature does not match the server's key.");
    }
    if (error instanceof errors.JWTClaimValidationFailed) {
      throw new ServerJwtError(`Token claim ${error.claim} is invalid.`);
    }
    throw new ServerJwtError("Token could not be verified.");
  }

  const { iat, exp } = payload;
  if (typeof iat !== "number" || typeof exp !== "number") {
    throw new ServerJwtError("Token must carry numeric iat and exp.");
  }
  if (exp - iat > MAX_TOKEN_LIFETIME_SECONDS) {
    throw new ServerJwtError(`Token lifetime exceeds ${MAX_TOKEN_LIFETIME_SECONDS} seconds.`);
  }
  // A token minted in the future is either a broken clock or one made to
  // outlive the lifetime cap; either way it is refused past the skew.
  if (iat > now.getTime() / 1000 + CLOCK_SKEW_SECONDS) {
    throw new ServerJwtError("Token iat is in the future.");
  }
}

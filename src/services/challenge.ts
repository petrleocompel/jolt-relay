import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { fromBase64Url, toBase64Url } from "#/protocol/encoding";

/**
 * Attestation challenges (spec §4): 32 bytes, single-use, valid 5 minutes.
 *
 * They are stateless until spent. The 32 bytes are a 4-byte expiry (Unix
 * seconds, big-endian), 12 random bytes, and the first 16 bytes of an
 * HMAC-SHA256 over those 16 — so `GET /v1/challenge`, which anyone may call,
 * writes nothing to the database. Spending one records it in
 * `used_challenge`, which is what makes it single-use; that table only ever
 * holds challenges somebody presented with a registration.
 */

export const CHALLENGE_TTL_SECONDS = 300;

/** The challenge HMAC key, derived from the auth secret so there is nothing more to configure. */
export function challengeKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "jolt-relay", "attestation-challenge-v1", 32));
}

export function issueChallenge(key: Buffer, now: Date = new Date()): { challenge: string; expiresAt: Date } {
  const expiresAtSeconds = Math.floor(now.getTime() / 1000) + CHALLENGE_TTL_SECONDS;
  const body = Buffer.alloc(16);
  body.writeUInt32BE(expiresAtSeconds, 0);
  randomBytes(12).copy(body, 4);
  const mac = createHmac("sha256", key).update(body).digest().subarray(0, 16);
  return {
    challenge: toBase64Url(Buffer.concat([body, mac])),
    expiresAt: new Date(expiresAtSeconds * 1000),
  };
}

export type ChallengeCheck =
  | { ok: true; expiresAt: Date }
  | { ok: false; reason: "malformed" | "forged" | "expired" };

/** Checks a challenge is one this relay issued and still valid. Does not spend it. */
export function checkChallenge(key: Buffer, challenge: string, now: Date = new Date()): ChallengeCheck {
  const bytes = fromBase64Url(challenge);
  if (bytes?.length !== 32) return { ok: false, reason: "malformed" };
  const body = bytes.subarray(0, 16);
  const expected = createHmac("sha256", key).update(body).digest().subarray(0, 16);
  if (!timingSafeEqual(expected, bytes.subarray(16))) return { ok: false, reason: "forged" };
  const expiresAt = new Date(body.readUInt32BE(0) * 1000);
  if (expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, expiresAt };
}

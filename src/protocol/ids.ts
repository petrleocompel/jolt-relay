import { createHash, randomBytes } from "node:crypto";
import { fromBase64Url, toBase32, toBase64Url } from "#/protocol/encoding";

/** `srv_` + 26 base32 characters: 30 in total (spec §2). */
export const SERVER_ID_PATTERN = /^srv_[a-z2-7]{26}$/;

/** `rt_` + base64url of 32 bytes, which is 43 characters. */
export const RELAY_TOKEN_PATTERN = /^rt_[A-Za-z0-9_-]{43}$/;

/**
 * `srv_` + lowercase base32 of the first 16 bytes of SHA-256 over the raw
 * 32-byte Ed25519 public key. Both sides derive it, so a server can never
 * claim an id it does not hold the key for.
 */
export function deriveServerId(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) {
    throw new Error("An Ed25519 public key is exactly 32 bytes.");
  }
  const digest = createHash("sha256").update(publicKey).digest();
  return `srv_${toBase32(digest.subarray(0, 16))}`;
}

/**
 * The raw public key from its base64url form, or null when it is not 32
 * bytes. Used on `POST /v1/servers`, where the key arrives in the body.
 */
export function parsePublicKey(value: string): Buffer | null {
  const bytes = fromBase64Url(value);
  return bytes?.length === 32 ? bytes : null;
}

/** A fresh `rt_…` token. Shown to the app once; the relay keeps only its hash. */
export function generateRelayToken(): string {
  return `rt_${toBase64Url(randomBytes(32))}`;
}

/**
 * What the relay stores and looks registrations up by: hex SHA-256 of the
 * whole token string, prefix included. A leaked database gives hashes, not
 * tokens a server could send with.
 */
export function hashRelayToken(relayToken: string): string {
  return createHash("sha256").update(relayToken, "utf8").digest("hex");
}

/** A registration token's last characters, for the logs and the admin UI. */
export function tokenSuffix(token: string, length = 6): string {
  return token.length <= length ? token : `…${token.slice(-length)}`;
}

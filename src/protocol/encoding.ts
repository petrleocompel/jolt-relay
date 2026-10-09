/**
 * The byte encodings spec/protocol-v1.md uses. "Base64url everywhere means
 * RFC 4648 §5 without padding", and the server id is lowercase RFC 4648
 * base32 without padding. Pure, so the vectors can pin them down.
 */

const BASE64URL = /^[A-Za-z0-9_-]*$/;

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/**
 * Strict decode: null for anything that is not unpadded base64url, rather
 * than Node's lenient "skip what you do not understand". A length that
 * cannot come from whole bytes (4n + 1) is refused too.
 */
export function fromBase64Url(value: string): Buffer | null {
  if (!BASE64URL.test(value) || value.length % 4 === 1) return null;
  return Buffer.from(value, "base64url");
}

/**
 * Standard base64. C11 says App Attest values carry padding; it is accepted
 * without it too, since the bytes are the same either way.
 */
export function fromBase64(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  return Buffer.from(value, "base64");
}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** Lowercase RFC 4648 base32, no padding. */
export function toBase32(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

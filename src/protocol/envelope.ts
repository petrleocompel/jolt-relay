import { fromBase64Url } from "#/protocol/encoding";

/**
 * Envelope v1 (spec §6). The relay never holds a `payloadKey` and never
 * decrypts, but it does check the envelope's shape: a malformed one would
 * be dropped by every app anyway, and refusing it here turns a silent
 * failure on the phone into a `rejected` status the sending server can see.
 */
export interface EnvelopeV1 {
  v: 1;
  kid: string;
  n: string;
  ct: string;
}

/** AES-GCM tag length: a ciphertext shorter than this cannot be valid. */
const GCM_TAG_BYTES = 16;

/**
 * Upper bound on the serialized envelope. APNs and FCM both cap a payload at
 * 4096 bytes, and the alert push wraps the envelope in about 250 bytes of
 * `aps` and routing keys, so 3 KiB leaves room for both providers.
 */
export const MAX_ENVELOPE_BYTES = 3072;

export type EnvelopeCheck = { ok: true; envelope: EnvelopeV1 } | { ok: false; reason: string };

function decodedLength(value: unknown): number | null {
  if (typeof value !== "string") return null;
  return fromBase64Url(value)?.length ?? null;
}

/**
 * Validates the shape and returns a copy with exactly the four spec keys,
 * so anything extra a server put in never reaches a device.
 */
export function checkEnvelope(input: unknown): EnvelopeCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "envelope must be an object" };
  }
  const raw = input as Record<string, unknown>;
  if (raw.v !== 1) return { ok: false, reason: "envelope.v must be 1" };
  if (decodedLength(raw.kid) !== 8) {
    return { ok: false, reason: "envelope.kid must be base64url of 8 bytes" };
  }
  if (decodedLength(raw.n) !== 12) {
    return { ok: false, reason: "envelope.n must be base64url of a 12-byte nonce" };
  }
  const ctLength = decodedLength(raw.ct);
  if (ctLength === null || ctLength < GCM_TAG_BYTES) {
    return { ok: false, reason: "envelope.ct must be base64url of ciphertext and a 16-byte tag" };
  }
  const envelope: EnvelopeV1 = {
    v: 1,
    kid: raw.kid as string,
    n: raw.n as string,
    ct: raw.ct as string,
  };
  if (Buffer.byteLength(JSON.stringify(envelope)) > MAX_ENVELOPE_BYTES) {
    return { ok: false, reason: `envelope exceeds ${MAX_ENVELOPE_BYTES} bytes` };
  }
  return { ok: true, envelope };
}

import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkEnvelope } from "#/protocol/envelope";
import { fromBase64Url } from "#/protocol/encoding";
import { deriveServerId, parsePublicKey } from "#/protocol/ids";
import { ed25519FromSeed } from "./helpers/keys";
import serverIdVector from "../vectors/server-id.json";
import envelopeVector from "../vectors/envelope-v1.json";

describe("the vector copies", () => {
  it.each(["server-id.json", "envelope-v1.json"])("match spec/vectors/%s", (name) => {
    const spec = JSON.parse(readFileSync(`spec/vectors/${name}`, "utf8"));
    const copy = JSON.parse(readFileSync(`tests/vectors/${name}`, "utf8"));
    delete copy.source;
    expect(copy).toEqual(spec);
  });
});

describe("serverId (spec §2, vectors/server-id.json)", () => {
  it("derives the public key from the seed", () => {
    const { publicKey } = ed25519FromSeed(Buffer.from(serverIdVector.ed25519SeedHex, "hex"));
    expect(publicKey.toString("base64url")).toBe(serverIdVector.publicKey);
  });

  it("derives the server id from the public key", () => {
    const publicKey = parsePublicKey(serverIdVector.publicKey);
    expect(publicKey).not.toBeNull();
    const serverId = deriveServerId(publicKey!);
    expect(serverId).toBe(serverIdVector.serverId);
    expect(serverId).toHaveLength(30);
  });
});

/**
 * The relay never decrypts, but these tests do, to prove the shape check
 * accepts exactly what a conforming server produces and that the vectors
 * mean what the relay assumes they mean.
 */
function decrypt(envelope: { n: string; ct: string }, serverId: string, kind: string): string {
  const key = fromBase64Url(envelopeVector.keyB64u)!;
  const sealed = fromBase64Url(envelope.ct)!;
  const decipher = createDecipheriv("aes-256-gcm", key, fromBase64Url(envelope.n)!);
  decipher.setAAD(Buffer.from(`jolt-push-v1|${serverId}|${kind}`, "utf8"));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString(
    "utf8",
  );
}

describe("envelope v1 (spec §6, vectors/envelope-v1.json)", () => {
  it.each(envelopeVector.cases)("accepts the $name envelope as well-formed", (vector) => {
    const check = checkEnvelope(vector.envelope);
    expect(check).toEqual({ ok: true, envelope: vector.envelope });
  });

  it.each(envelopeVector.cases)("decrypts $name to the vector plaintext", (vector) => {
    expect(decrypt(vector.envelope, vector.serverId, vector.kind)).toBe(vector.plaintext);
  });

  it.each(envelopeVector.negative)("$name: $expect", (negative) => {
    const source = envelopeVector.cases.find((c) => c.name === negative.envelopeOf)!;
    const serverId = negative.serverId ?? source.serverId;
    const kind = negative.kind ?? source.kind;
    expect(() => decrypt(source.envelope, serverId, kind)).toThrow();
    // Still well-formed: binding to server and kind is the receiver's check,
    // which the relay cannot do without the key.
    expect(checkEnvelope(source.envelope).ok).toBe(true);
  });

  it("uses the kid the vector derives from the key", () => {
    for (const vector of envelopeVector.cases) expect(vector.envelope.kid).toBe(envelopeVector.kid);
  });
});

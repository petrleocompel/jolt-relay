import { describe, expect, it } from "vitest";
import { MAX_ENVELOPE_BYTES, checkEnvelope } from "#/protocol/envelope";
import { fromBase64Url, toBase32 } from "#/protocol/encoding";
import {
  RELAY_TOKEN_PATTERN,
  SERVER_ID_PATTERN,
  deriveServerId,
  generateRelayToken,
  hashRelayToken,
  parsePublicKey,
  tokenSuffix,
} from "#/protocol/ids";

const b64u = (length: number, fill = 1) => Buffer.alloc(length, fill).toString("base64url");
const valid = { v: 1, kid: b64u(8), n: b64u(12), ct: b64u(40) };

describe("toBase32", () => {
  it.each([
    ["", ""],
    ["f", "my"],
    ["fo", "mzxq"],
    ["foo", "mzxw6"],
    ["foob", "mzxw6yq"],
    ["fooba", "mzxw6ytb"],
    ["foobar", "mzxw6ytboi"],
  ])("encodes the RFC 4648 test vector %j as %j", (input, expected) => {
    expect(toBase32(Buffer.from(input))).toBe(expected);
  });
});

describe("fromBase64Url", () => {
  it("refuses padding, standard-alphabet characters and impossible lengths", () => {
    expect(fromBase64Url("AAAA")).toEqual(Buffer.alloc(3));
    expect(fromBase64Url("AA==")).toBeNull();
    expect(fromBase64Url("A+/A")).toBeNull();
    expect(fromBase64Url("AAAAA")).toBeNull();
  });
});

describe("server ids", () => {
  it("are 30 characters of srv_ and base32", () => {
    const id = deriveServerId(Buffer.alloc(32, 7));
    expect(id).toMatch(SERVER_ID_PATTERN);
  });

  it("refuse a key that is not 32 bytes", () => {
    expect(() => deriveServerId(Buffer.alloc(31))).toThrow();
    expect(parsePublicKey(b64u(31))).toBeNull();
    expect(parsePublicKey(b64u(32))).toHaveLength(32);
  });
});

describe("relay tokens", () => {
  it("are rt_ and 32 random bytes of base64url, different every time", () => {
    const a = generateRelayToken();
    const b = generateRelayToken();
    expect(a).toMatch(RELAY_TOKEN_PATTERN);
    expect(a).not.toBe(b);
    expect(fromBase64Url(a.slice(3))).toHaveLength(32);
  });

  it("are stored as the hex SHA-256 of the whole token", () => {
    const token = generateRelayToken();
    const hash = hashRelayToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token.slice(3));
    expect(hashRelayToken(token)).toBe(hash);
  });

  it("show only their last characters in logs", () => {
    expect(tokenSuffix("abcdef0123456789")).toBe("…456789");
  });
});

describe("checkEnvelope", () => {
  it("accepts a well-formed envelope and strips unknown keys", () => {
    expect(checkEnvelope({ ...valid, extra: "dropped" })).toEqual({ ok: true, envelope: valid });
  });

  it.each([
    ["not an object", "x"],
    ["an array", []],
    ["the wrong version", { ...valid, v: 2 }],
    ["a 7-byte kid", { ...valid, kid: b64u(7) }],
    ["a padded kid", { ...valid, kid: `${b64u(8)}=` }],
    ["an 11-byte nonce", { ...valid, n: b64u(11) }],
    ["a ciphertext shorter than the tag", { ...valid, ct: b64u(15) }],
    ["a non-base64url ciphertext", { ...valid, ct: "a+b/" }],
    ["a missing ciphertext", { v: 1, kid: valid.kid, n: valid.n }],
    ["an oversized ciphertext", { ...valid, ct: b64u(MAX_ENVELOPE_BYTES) }],
  ])("rejects %s", (_label, envelope) => {
    expect(checkEnvelope(envelope).ok).toBe(false);
  });
});

import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import type { KeyObject } from "node:crypto";
import { deriveServerId } from "#/protocol/ids";

/** PKCS#8 DER prefix of an Ed25519 private key; the 32-byte seed follows it. */
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function ed25519FromSeed(seed: Buffer): { privateKey: KeyObject; publicKey: Buffer } {
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  return { privateKey, publicKey: Buffer.from(jwk.x!, "base64url") };
}

export interface TestServer {
  id: string;
  publicKey: Buffer;
  privateKey: KeyObject;
}

export function newServer(): TestServer {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  return { id: deriveServerId(raw), publicKey: raw, privateKey };
}

/** A server JWT as spec §3 describes it, with every field overridable for negative tests. */
export function serverJwt(
  server: TestServer,
  options: {
    iat?: number;
    exp?: number;
    aud?: string;
    iss?: string;
    kid?: string;
    key?: KeyObject;
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const iat = options.iat ?? now;
  return new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: options.kid ?? server.id })
    .setIssuer(options.iss ?? server.id)
    .setAudience(options.aud ?? "jolt-relay")
    .setIssuedAt(iat)
    .setExpirationTime(options.exp ?? iat + 120)
    .sign(options.key ?? server.privateKey);
}

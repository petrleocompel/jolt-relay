/**
 * Walks the relay's API end to end against a running instance, as a
 * jolt-server and an app would:
 *
 *   RELAY_URL=http://localhost:3000 pnpm smoke
 *
 * Registers a throwaway server, registers a made-up iOS device for it,
 * sends it an encrypted test message, checks that a second server cannot
 * reach that registration, revokes it and checks it is gone. Without APNs
 * credentials (development) the console provider logs the push instead.
 * Leaves one server and one device behind; cron cleans the device up.
 */
import { createCipheriv, createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import type { KeyObject } from "node:crypto";

const RELAY_URL = (process.env.RELAY_URL ?? "http://localhost:3000").replace(/\/$/, "");
const APP_ID = process.env.SMOKE_APP_ID ?? "cz.peelco.jolt";

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

function base32(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
}

/** A server identity, derived the way spec §2 says, independently of src/. */
function newServer(): { id: string; publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const id = `srv_${base32(createHash("sha256").update(raw).digest().subarray(0, 16))}`;
  return { id, publicKey: b64u(raw), privateKey };
}

function jwtFor(server: { id: string; privateKey: KeyObject }): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: server.id })
    .setIssuer(server.id)
    .setAudience("jolt-relay")
    .setIssuedAt()
    .setExpirationTime("120s")
    .sign(server.privateKey);
}

/** Envelope v1 (spec §6) around a test payload, with a key only this script knows. */
function envelope(serverId: string): { v: 1; kid: string; n: string; ct: string } {
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`jolt-push-v1|${serverId}|test`, "utf8"));
  const plaintext = JSON.stringify({ type: "test", test: { testID: "smoke", serverId } });
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    v: 1,
    kid: b64u(createHash("sha256").update(key).digest().subarray(0, 8)),
    n: b64u(nonce),
    ct: b64u(ct),
  };
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${RELAY_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✓" : "✗"} ${label}${ok ? "" : ` — got ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}

const health = await call("GET", "/healthz");
check("GET /healthz is ok", health.status === 200 && health.body.status === "ok", health);

const server = newServer();
const registered = await call(
  "POST",
  "/v1/servers",
  { publicKey: server.publicKey, name: "smoke test", version: "smoke" },
  await jwtFor(server),
);
check(
  "POST /v1/servers registers a new server",
  registered.status === 201 && registered.body.serverId === server.id,
  registered,
);
const again = await call("POST", "/v1/servers", { publicKey: server.publicKey }, await jwtFor(server));
check("re-registering answers 200", again.status === 200, again);

const challenge = await call("GET", "/v1/challenge");
check("GET /v1/challenge returns a challenge", challenge.status === 200 && Boolean(challenge.body.challenge), challenge);

const deviceToken = randomBytes(32).toString("hex");
const device = await call("POST", "/v1/devices", {
  platform: "ios",
  provider: "apns",
  token: deviceToken,
  environment: "sandbox",
  appId: APP_ID,
  serverId: server.id,
  attestation: {
    type: "apple-app-attest",
    challenge: challenge.body.challenge,
    keyId: randomBytes(32).toString("base64"),
    assertion: randomBytes(64).toString("base64"),
  },
});
check(
  "POST /v1/devices issues a relay token (attestation fails, but the default mode only logs it)",
  device.status === 201 && /^rt_/.test(device.body?.relayToken),
  device,
);
const relayToken: string = device.body?.relayToken ?? "rt_missing";

const message = { relayToken, kind: "test", envelope: envelope(server.id), ttlSeconds: 60 };
const sent = await call("POST", "/v1/send", { messages: [message] }, await jwtFor(server));
check("POST /v1/send delivers to the registration", sent.body?.results?.[0]?.status === "ok", sent);

const other = newServer();
await call("POST", "/v1/servers", { publicKey: other.publicKey }, await jwtFor(other));
const stolen = await call("POST", "/v1/send", { messages: [message] }, await jwtFor(other));
check(
  "another server sending to it gets unregistered",
  stolen.body?.results?.[0]?.status === "unregistered",
  stolen,
);

const malformed = await call(
  "POST",
  "/v1/send",
  { messages: [{ ...message, envelope: { v: 1, kid: "x", n: "y", ct: "z" } }] },
  await jwtFor(server),
);
check("a malformed envelope is rejected", malformed.body?.results?.[0]?.status === "rejected", malformed);

const unsigned = await call("POST", "/v1/send", { messages: [] });
check("sending without a JWT is 401", unsigned.status === 401, unsigned);

const revoked = await call("POST", "/v1/devices/unregister", { relayToken });
check("POST /v1/devices/unregister answers 204", revoked.status === 204, revoked);
const again204 = await call("POST", "/v1/devices/unregister", { relayToken });
check("unregistering it again still answers 204", again204.status === 204, again204);
const afterRevoke = await call("POST", "/v1/send", { messages: [message] }, await jwtFor(server));
check(
  "a revoked registration is unregistered",
  afterRevoke.body?.results?.[0]?.status === "unregistered",
  afterRevoke,
);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);

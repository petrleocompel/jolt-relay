import { generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { ServerJwtError, claimedServerId, verifyServerJwt } from "#/protocol/jwt";
import { newServer, serverJwt } from "./helpers/keys";

const server = newServer();
const now = Math.floor(Date.now() / 1000);

async function verify(token: string, at = new Date(now * 1000)) {
  await verifyServerJwt(token, server.publicKey, claimedServerId(token), at);
}

describe("server JWTs (spec §3)", () => {
  it("accepts a token signed by the server's key", async () => {
    const token = await serverJwt(server, { iat: now, exp: now + 300 });
    expect(claimedServerId(token)).toBe(server.id);
    await expect(verify(token)).resolves.toBeUndefined();
  });

  it("refuses a lifetime over 300 seconds", async () => {
    const token = await serverJwt(server, { iat: now, exp: now + 301 });
    await expect(verify(token)).rejects.toThrow(/lifetime/);
  });

  it("forgives 60 seconds of skew on expiry, and no more", async () => {
    const token = await serverJwt(server, { iat: now - 200, exp: now - 50 });
    await expect(verify(token)).resolves.toBeUndefined();
    const stale = await serverJwt(server, { iat: now - 200, exp: now - 61 });
    await expect(verify(stale)).rejects.toThrow(ServerJwtError);
  });

  it("refuses a token issued in the future beyond the skew", async () => {
    await expect(verify(await serverJwt(server, { iat: now + 30, exp: now + 90 }))).resolves.toBeUndefined();
    await expect(verify(await serverJwt(server, { iat: now + 120, exp: now + 180 }))).rejects.toThrow(
      ServerJwtError,
    );
  });

  it("refuses the wrong audience", async () => {
    await expect(verify(await serverJwt(server, { aud: "jolt-server" }))).rejects.toThrow(/aud/);
  });

  it("refuses a token signed by another key", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    await expect(verify(await serverJwt(server, { key: privateKey }))).rejects.toThrow(/signature/);
  });

  it("refuses a token whose iss is another server's id", async () => {
    const other = newServer();
    const token = await serverJwt(server, { iss: other.id, kid: other.id });
    // The claimed id is the other server's, so its key is the one checked.
    await expect(verifyServerJwt(token, other.publicKey, claimedServerId(token))).rejects.toThrow(
      /signature/,
    );
  });

  it("refuses a kid that disagrees with iss", async () => {
    const token = await serverJwt(server, { kid: newServer().id });
    expect(() => claimedServerId(token)).toThrow(/kid/);
  });

  it("refuses an iss that is not a server id", async () => {
    expect(() => claimedServerId("not.a.jwt")).toThrow(ServerJwtError);
    const token = await serverJwt(server, { iss: "srv_short", kid: "srv_short" });
    expect(() => claimedServerId(token)).toThrow(/iss/);
  });

  it("refuses anything but EdDSA", async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(server.id)
      .setAudience("jolt-relay")
      .setIssuedAt()
      .setExpirationTime("1m")
      .sign(new TextEncoder().encode("a shared secret that is long enough"));
    expect(() => claimedServerId(token)).toThrow(/EdDSA/);
  });

  it("requires iat and exp", async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: server.id })
      .setIssuer(server.id)
      .setAudience("jolt-relay")
      .setExpirationTime(now + 60)
      .sign(server.privateKey);
    await expect(verify(token)).rejects.toThrow(/iat/);
  });
});

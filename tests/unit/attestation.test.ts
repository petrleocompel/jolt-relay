import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { attestRegistration, refusesRegistration } from "#/attestation";
import { appAttestClientData, verifyAttestation } from "#/attestation/app-attest";
import { evaluateVerdict, expectedRequestHashes } from "#/attestation/play-integrity";
import { challengeKey, checkChallenge, issueChallenge } from "#/services/challenge";
import { AAGUID, makeAssertion, makeAttestation } from "./helpers/app-attest";
import type { AttestationDeps, AttestationStore, StoredAppAttestKey } from "#/attestation";
import type { IntegrityPayload } from "#/attestation/play-integrity";
import type { DeviceRegistrationBody } from "#/api/schemas";

const key = challengeKey("test-secret-that-is-at-least-32-characters");
const TEAM = "TEAMID1234";
const SERVER = "srv_kzdvvj2umnduyauf35o36k6kw4";
const TOKEN = "ab".repeat(32);

describe("challenges", () => {
  it("are 32 bytes, valid for five minutes and only from this relay", () => {
    const now = new Date("2026-10-09T12:00:00Z");
    const { challenge, expiresAt } = issueChallenge(key, now);
    expect(Buffer.from(challenge, "base64url")).toHaveLength(32);
    expect(expiresAt.toISOString()).toBe("2026-10-09T12:05:00.000Z");
    expect(checkChallenge(key, challenge, now)).toEqual({ ok: true, expiresAt });
    expect(checkChallenge(key, challenge, new Date("2026-10-09T12:05:00Z"))).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(checkChallenge(challengeKey("another-secret-of-at-least-32-chars!"), challenge, now)).toEqual({
      ok: false,
      reason: "forged",
    });
    expect(checkChallenge(key, "short", now)).toEqual({ ok: false, reason: "malformed" });
  });
});

class MemoryAttestationStore implements AttestationStore {
  spent = new Set<string>();
  keys = new Map<string, StoredAppAttestKey>();

  async spendChallenge(challenge: string) {
    if (this.spent.has(challenge)) return false;
    this.spent.add(challenge);
    return true;
  }
  async findAppAttestKey(keyId: string) {
    return this.keys.get(keyId) ?? null;
  }
  async saveAppAttestKey(saved: { keyId: string; publicKeyPem: string; appId: string }) {
    this.keys.set(saved.keyId, { publicKeyPem: saved.publicKeyPem, appId: saved.appId, signCount: 0 });
  }
  async advanceSignCount(keyId: string, from: number, to: number) {
    const stored = this.keys.get(keyId);
    if (stored?.signCount !== from) return false;
    stored.signCount = to;
    return true;
  }
}

function setup(mode: AttestationDeps["mode"] = "log") {
  const store = new MemoryAttestationStore();
  const deps: AttestationDeps = {
    mode,
    challengeKey: key,
    store,
    teamId: TEAM,
    decodeIntegrity: null,
    certificateDigests: [],
  };
  return { store, deps };
}

function iosBody(attestation?: DeviceRegistrationBody["attestation"]): DeviceRegistrationBody {
  return {
    platform: "ios",
    provider: "apns",
    token: TOKEN,
    environment: "production",
    appId: "cz.peelco.jolt",
    serverId: SERVER,
    attestation,
  };
}

/** A real-shaped first registration: attestation over this relay's challenge. */
function firstRegistration(aaguid = AAGUID.production) {
  const { challenge } = issueChallenge(key);
  const fake = makeAttestation({
    appId: `${TEAM}.cz.peelco.jolt`,
    clientData: appAttestClientData(challenge, TOKEN, SERVER),
    aaguid,
  });
  const body = iosBody({
    type: "apple-app-attest",
    challenge,
    keyId: fake.keyId.toString("base64"),
    attestationObject: fake.attestationObject.toString("base64"),
  });
  // The test chain has its own root; everything else is the real verifier.
  const verifyAttestationObject: typeof verifyAttestation = (input) =>
    verifyAttestation({ ...input, root: fake.root });
  return { fake, body, verifyAttestationObject };
}

describe("attestRegistration", () => {
  it("skips everything when the mode is off", async () => {
    const { deps } = setup("off");
    expect(await attestRegistration(iosBody(), deps)).toEqual({ result: "skipped", type: null });
  });

  it("records a missing attestation as missing", async () => {
    const { deps } = setup();
    expect((await attestRegistration(iosBody(), deps)).result).toBe("missing");
  });

  it("verifies a first registration and stores the key", async () => {
    const { deps, store } = setup();
    const { body, fake, verifyAttestationObject } = firstRegistration();
    const outcome = await attestRegistration(body, { ...deps, verifyAttestationObject });
    expect(outcome).toEqual({
      result: "verified",
      type: "apple-app-attest",
      appAttestKeyId: fake.keyId.toString("base64"),
    });
    expect(store.keys.size).toBe(1);
  });

  it("verifies a later assertion against the stored key, once", async () => {
    const { deps } = setup();
    const first = firstRegistration();
    await attestRegistration(first.body, { ...deps, verifyAttestationObject: first.verifyAttestationObject });

    const { challenge } = issueChallenge(key);
    const assertion = makeAssertion({
      privateKey: first.fake.credential.privateKey,
      appId: `${TEAM}.cz.peelco.jolt`,
      clientData: appAttestClientData(challenge, TOKEN, SERVER),
      counter: 1,
    });
    const body = iosBody({
      type: "apple-app-attest",
      challenge,
      keyId: first.fake.keyId.toString("base64"),
      assertion: assertion.toString("base64"),
    });
    expect((await attestRegistration(body, deps)).result).toBe("verified");
    // The same challenge is spent, so a replay fails before the signature.
    expect(await attestRegistration(body, deps)).toMatchObject({
      result: "failed",
      detail: "challenge was already used",
    });
  });

  it("finds an attested key whether or not the client pads its keyId", async () => {
    const { deps, store } = setup();
    const first = firstRegistration();
    await attestRegistration(first.body, { ...deps, verifyAttestationObject: first.verifyAttestationObject });
    const padded = first.fake.keyId.toString("base64");
    expect([...store.keys.keys()]).toEqual([padded]);

    const { challenge } = issueChallenge(key);
    const assertion = makeAssertion({
      privateKey: first.fake.credential.privateKey,
      appId: `${TEAM}.cz.peelco.jolt`,
      clientData: appAttestClientData(challenge, TOKEN, SERVER),
      counter: 1,
    });
    const outcome = await attestRegistration(
      iosBody({
        type: "apple-app-attest",
        challenge,
        keyId: padded.replace(/=+$/, ""),
        assertion: assertion.toString("base64"),
      }),
      deps,
    );
    expect(outcome).toEqual({ result: "verified", type: "apple-app-attest", appAttestKeyId: padded });
  });

  it("fails an assertion for a key that was never attested", async () => {
    const { deps } = setup();
    const { challenge } = issueChallenge(key);
    const outcome = await attestRegistration(
      iosBody({
        type: "apple-app-attest",
        challenge,
        keyId: Buffer.alloc(32, 1).toString("base64"),
        assertion: Buffer.from("x").toString("base64"),
      }),
      deps,
    );
    expect(outcome).toMatchObject({ result: "failed", detail: "keyId has never been attested" });
  });

  it("fails a development key registering a production token", async () => {
    const { deps } = setup();
    const { body, verifyAttestationObject } = firstRegistration(AAGUID.development);
    const outcome = await attestRegistration(body, { ...deps, verifyAttestationObject });
    expect(outcome.result).toBe("failed");
    const sandbox = firstRegistration(AAGUID.development);
    const ok = await attestRegistration(
      { ...sandbox.body, environment: "sandbox" },
      { ...deps, verifyAttestationObject: sandbox.verifyAttestationObject },
    );
    // The same kind of key with a sandbox token is a debug build doing
    // exactly what it should.
    expect(ok.result).toBe("verified");
  });

  it("fails a forged or expired challenge", async () => {
    const { deps } = setup();
    const outcome = await attestRegistration(
      iosBody({ type: "apple-app-attest", challenge: "A".repeat(43), keyId: "x" }),
      deps,
    );
    expect(outcome).toMatchObject({ result: "failed", detail: "challenge is forged" });
  });

  it("fails an attestation of the wrong platform's type", async () => {
    const { deps } = setup();
    const { challenge } = issueChallenge(key);
    const outcome = await attestRegistration(
      iosBody({ type: "play-integrity", challenge, token: "t" }),
      deps,
    );
    expect(outcome.result).toBe("failed");
  });

  it("is unverified without a team id, and never refused for it", async () => {
    const { deps } = setup("enforce");
    const { body } = firstRegistration();
    const outcome = await attestRegistration(body, { ...deps, teamId: undefined });
    expect(outcome.result).toBe("unverified");
    expect(refusesRegistration("enforce", outcome)).toBe(false);
  });

  it("decides refusals only in enforce mode", () => {
    for (const result of ["failed", "missing"] as const) {
      expect(refusesRegistration("enforce", { result, type: null })).toBe(true);
      expect(refusesRegistration("log", { result, type: null })).toBe(false);
    }
    expect(refusesRegistration("enforce", { result: "verified", type: null })).toBe(false);
  });
});

describe("Play Integrity", () => {
  const clientData = appAttestClientData("challenge", "fcm-token", SERVER);
  const hash = createHash("sha256").update(clientData).digest();
  const now = new Date("2026-10-09T12:00:00Z");
  const payload: IntegrityPayload = {
    requestDetails: {
      requestPackageName: "cz.peelco.jolt",
      requestHash: hash.toString("base64url"),
      timestampMillis: String(now.getTime() - 5000),
    },
    appIntegrity: {
      appRecognitionVerdict: "PLAY_RECOGNIZED",
      packageName: "cz.peelco.jolt",
      certificateSha256Digest: ["digest-1"],
    },
    deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_DEVICE_INTEGRITY"] },
  };
  const expected = { packageName: "cz.peelco.jolt", clientData, now, certificateDigests: [] };

  it("accepts the hash as base64url, base64 or hex", () => {
    expect(expectedRequestHashes(clientData)).toContain(hash.toString("hex"));
    expect(evaluateVerdict(payload, expected)).toEqual({ ok: true });
    const classic = { ...payload, requestDetails: { ...payload.requestDetails, requestHash: undefined, nonce: hash.toString("base64") } };
    expect(evaluateVerdict(classic, expected)).toEqual({ ok: true });
  });

  it.each([
    ["another package", { requestDetails: { ...payload.requestDetails, requestPackageName: "com.example" } }],
    ["another challenge", { requestDetails: { ...payload.requestDetails, requestHash: "nope" } }],
    ["an old token", { requestDetails: { ...payload.requestDetails, timestampMillis: "0" } }],
    ["an unrecognized app", { appIntegrity: { ...payload.appIntegrity, appRecognitionVerdict: "UNRECOGNIZED_VERSION" } }],
    ["a device without integrity", { deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_BASIC_INTEGRITY"] } }],
  ])("refuses %s", (_label, change) => {
    expect(evaluateVerdict({ ...payload, ...change }, expected).ok).toBe(false);
  });

  it("checks the signing certificate when digests are configured", () => {
    expect(evaluateVerdict(payload, { ...expected, certificateDigests: ["digest-1"] }).ok).toBe(true);
    expect(evaluateVerdict(payload, { ...expected, certificateDigests: ["digest-2"] }).ok).toBe(false);
  });

  it("is unverified without credentials and when Google is unreachable", async () => {
    const { deps } = setup("enforce");
    const { challenge } = issueChallenge(key);
    const body: DeviceRegistrationBody = {
      platform: "android",
      provider: "fcm",
      token: "fcm-token",
      appId: "cz.peelco.jolt",
      serverId: SERVER,
      attestation: { type: "play-integrity", challenge, token: "integrity" },
    };
    expect((await attestRegistration(body, deps)).result).toBe("unverified");

    const { challenge: second } = issueChallenge(key);
    const down = await attestRegistration(
      { ...body, attestation: { type: "play-integrity", challenge: second, token: "integrity" } },
      {
        ...deps,
        decodeIntegrity: async () => {
          throw new Error("Play Integrity answered 503");
        },
      },
    );
    expect(down).toMatchObject({ result: "unverified", detail: "Play Integrity answered 503" });
  });

  it("verifies a good verdict end to end", async () => {
    const { deps } = setup();
    const { challenge } = issueChallenge(key);
    const data = appAttestClientData(challenge, "fcm-token", SERVER);
    const outcome = await attestRegistration(
      {
        platform: "android",
        provider: "fcm",
        token: "fcm-token",
        appId: "cz.peelco.jolt",
        serverId: SERVER,
        attestation: { type: "play-integrity", challenge, token: "integrity" },
      },
      {
        ...deps,
        decodeIntegrity: async () => ({
          ...payload,
          requestDetails: {
            ...payload.requestDetails,
            requestHash: createHash("sha256").update(data).digest("base64url"),
            timestampMillis: String(Date.now()),
          },
        }),
      },
    );
    expect(outcome).toEqual({ result: "verified", type: "play-integrity" });
  });
});

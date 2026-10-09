import { describe, expect, it } from "vitest";
import {
  AppAttestError,
  appAttestClientData,
  appleRootCertificate,
  verifyAssertion,
  verifyAttestation,
} from "#/attestation/app-attest";
import { CborError, decodeCbor } from "#/attestation/cbor";
import { certificateExtension } from "#/attestation/der";
import {
  AAGUID,
  encodeCbor,
  issueCertificate,
  makeAssertion,
  makeAttestation,
} from "./helpers/app-attest";

const APP_ID = "TEAMID1234.cz.peelco.jolt";
const clientData = appAttestClientData("challenge", "ab".repeat(32), "srv_kzdvvj2umnduyauf35o36k6kw4");

function attest(overrides: Parameters<typeof makeAttestation>[0] = { appId: APP_ID, clientData }) {
  const fake = makeAttestation(overrides);
  return {
    fake,
    run: (input: Partial<Parameters<typeof verifyAttestation>[0]> = {}) =>
      verifyAttestation({
        attestationObject: fake.attestationObject,
        keyId: fake.keyId,
        clientData,
        appId: APP_ID,
        root: fake.root,
        ...input,
      }),
  };
}

describe("appAttestClientData", () => {
  it("is the UTF-8 string spec §4 defines", () => {
    expect(appAttestClientData("c", "t", "srv_x").toString("utf8")).toBe("jolt-relay-v1|c|t|srv_x");
  });
});

describe("the pinned Apple root", () => {
  it("is Apple's App Attestation Root CA", () => {
    const root = appleRootCertificate();
    expect(root.subject).toContain("Apple App Attestation Root CA");
    expect(root.fingerprint256).toBe(
      "1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32",
    );
  });
});

describe("verifyAttestation", () => {
  it("accepts a valid attestation and returns the key to store", () => {
    const { run, fake } = attest();
    const attested = run();
    expect(attested.environment).toBe("production");
    expect(attested.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(attested.receipt?.toString()).toBe("receipt");
    expect(attested.publicKeyPem).toBe(
      fake.credential.publicKey.export({ type: "spki", format: "pem" }).toString(),
    );
  });

  it("recognizes a development key", () => {
    const { run } = attest({ appId: APP_ID, clientData, aaguid: AAGUID.development });
    expect(run().environment).toBe("development");
  });

  it("refuses a chain that does not lead to the trusted root", () => {
    const { run } = attest();
    const stranger = issueCertificate({ subject: "Someone else's root", ca: true });
    expect(() => run({ root: stranger.certificate })).toThrow(/root/);
    // And the real Apple root does not vouch for a test chain either.
    expect(() => run({ root: appleRootCertificate() })).toThrow(AppAttestError);
  });

  it("refuses an attestation over other client data", () => {
    const { run } = attest();
    expect(() => run({ clientData: appAttestClientData("other", "t", "srv_x") })).toThrow(/nonce/);
  });

  it("refuses an attestation made for another app", () => {
    const { run } = attest();
    expect(() => run({ appId: "TEAMID1234.com.example.fork" })).toThrow(/different app/);
  });

  it("refuses a key id that is not the credential's", () => {
    const { run } = attest();
    expect(() => run({ keyId: Buffer.alloc(32, 9) })).toThrow(/key id/);
  });

  it("refuses a non-zero counter and an unknown aaguid", () => {
    expect(() => attest({ appId: APP_ID, clientData, counter: 1 }).run()).toThrow(/counter/);
    expect(() => attest({ appId: APP_ID, clientData, aaguid: Buffer.alloc(16) }).run()).toThrow(/aaguid/);
  });

  it("refuses certificates outside their validity period", () => {
    const { run } = attest();
    expect(() => run({ now: new Date(Date.now() + 10 * 86_400_000) })).toThrow(/validity/);
  });

  it("refuses something that is not an attestation object", () => {
    const { run } = attest();
    expect(() => run({ attestationObject: Buffer.from("nope") })).toThrow(AppAttestError);
    expect(() => run({ attestationObject: encodeCbor(new Map([["fmt", "packed"]])) })).toThrow(/format/);
  });
});

describe("verifyAssertion", () => {
  const { fake, run } = attest();
  const publicKeyPem = run().publicKeyPem;
  const assertion = (counter: number, data = clientData, appId = APP_ID) =>
    makeAssertion({ privateKey: fake.credential.privateKey, appId, clientData: data, counter });

  it("accepts an assertion with a higher counter and returns it", () => {
    expect(
      verifyAssertion({ assertion: assertion(1), clientData, publicKeyPem, previousSignCount: 0, appId: APP_ID }),
    ).toEqual({ signCount: 1 });
  });

  it("refuses a replayed counter", () => {
    expect(() =>
      verifyAssertion({ assertion: assertion(3), clientData, publicKeyPem, previousSignCount: 3, appId: APP_ID }),
    ).toThrow(/counter/);
  });

  it("refuses an assertion over other client data", () => {
    expect(() =>
      verifyAssertion({
        assertion: assertion(1),
        clientData: appAttestClientData("x", "y", "z"),
        publicKeyPem,
        previousSignCount: 0,
        appId: APP_ID,
      }),
    ).toThrow(/signature/);
  });

  it("refuses an assertion for another app", () => {
    expect(() =>
      verifyAssertion({
        assertion: assertion(1, clientData, "OTHER.app"),
        clientData,
        publicKeyPem,
        previousSignCount: 0,
        appId: APP_ID,
      }),
    ).toThrow(/different app/);
  });

  it("refuses an assertion signed by another key", () => {
    const other = attest().fake;
    const forged = makeAssertion({ privateKey: other.credential.privateKey, appId: APP_ID, clientData, counter: 1 });
    expect(() =>
      verifyAssertion({ assertion: forged, clientData, publicKeyPem, previousSignCount: 0, appId: APP_ID }),
    ).toThrow(/signature/);
  });
});

describe("decodeCbor", () => {
  it("decodes the shapes App Attest uses", () => {
    const decoded = decodeCbor(encodeCbor(new Map([["a", [1, "two", Buffer.from([3])]]])));
    expect(decoded).toEqual(new Map([["a", [1, "two", Buffer.from([3])]]]));
    expect(decodeCbor(Buffer.from([0x20]))).toBe(-1);
    expect(decodeCbor(Buffer.from([0xf5]))).toBe(true);
  });

  it("refuses truncated input, trailing bytes and indefinite lengths", () => {
    expect(() => decodeCbor(Buffer.from([0x45, 1, 2]))).toThrow(CborError);
    expect(() => decodeCbor(Buffer.from([0x01, 0x02]))).toThrow(/trailing/);
    expect(() => decodeCbor(Buffer.from([0x5f]))).toThrow(CborError);
  });

  it("refuses absurd nesting", () => {
    expect(() => decodeCbor(Buffer.from([...Array(40).fill(0x81), 0x00]))).toThrow(/deep/);
  });
});

describe("certificateExtension", () => {
  it("finds an extension by OID and answers null when absent", () => {
    const { fake } = attest();
    expect(certificateExtension(fake.credential.der, "1.2.840.113635.100.8.2")).not.toBeNull();
    expect(certificateExtension(fake.credential.der, "1.2.3.4")).toBeNull();
  });
});

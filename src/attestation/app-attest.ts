import { X509Certificate, createHash, createPublicKey, verify } from "node:crypto";
import { APPLE_APP_ATTESTATION_ROOT_CA } from "#/attestation/apple-root";
import { cborField, decodeCbor } from "#/attestation/cbor";
import { certificateExtension, children, contents, readTlv } from "#/attestation/der";

/**
 * Apple App Attest, server side, following "Validating apps that connect to
 * your server" in Apple's documentation. Pure: no database, no clock but the
 * one passed in, and the root certificate injectable so tests can build a
 * chain of their own.
 */

/** Carries the SHA-256 nonce in the credential certificate. */
const NONCE_EXTENSION_OID = "1.2.840.113635.100.8.2";

const AAGUID_DEVELOPMENT = Buffer.from("appattestdevelop", "ascii");
const AAGUID_PRODUCTION = Buffer.concat([Buffer.from("appattest", "ascii"), Buffer.alloc(7)]);

/** The `AT` flag: attested credential data is present. */
const FLAG_ATTESTED_CREDENTIAL_DATA = 0x40;

export type AppAttestEnvironment = "development" | "production";

export class AppAttestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppAttestError";
  }
}

let appleRoot: X509Certificate | null = null;

export function appleRootCertificate(): X509Certificate {
  appleRoot ??= new X509Certificate(APPLE_APP_ATTESTATION_ROOT_CA);
  return appleRoot;
}

/** The client data both sides hash (spec §4). */
export function appAttestClientData(challenge: string, token: string, serverId: string): Buffer {
  return Buffer.from(`jolt-relay-v1|${challenge}|${token}|${serverId}`, "utf8");
}

const sha256 = (...parts: Array<Buffer>) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

function assertValidAt(certificate: X509Certificate, now: Date, label: string): void {
  if (now < new Date(certificate.validFrom) || now > new Date(certificate.validTo)) {
    throw new AppAttestError(`${label} certificate is outside its validity period`);
  }
}

/** 0x04 || x || y of a P-256 public key: what App Attest hashes into the key id. */
function uncompressedPoint(certificate: X509Certificate): Buffer {
  const jwk = certificate.publicKey.export({ format: "jwk" });
  if (jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new AppAttestError("credential key is not P-256");
  }
  return Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]);
}

/** The nonce inside the credential certificate's Apple extension. */
function certificateNonce(der: Buffer): Buffer {
  const value = certificateExtension(der, NONCE_EXTENSION_OID);
  if (!value) throw new AppAttestError("credential certificate has no nonce extension");
  // SEQUENCE { [1] EXPLICIT OCTET STRING nonce }
  const sequence = readTlv(value, 0);
  const tagged = children(value, sequence).find((tlv) => tlv.tag === 0xa1);
  if (!tagged) throw new AppAttestError("nonce extension is malformed");
  const octets = children(value, tagged)[0];
  if (octets?.tag !== 0x04) throw new AppAttestError("nonce extension is malformed");
  return contents(value, octets);
}

interface AuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  aaguid?: Buffer;
  credentialId?: Buffer;
}

function parseAuthenticatorData(data: Buffer, withCredential: boolean): AuthenticatorData {
  if (data.length < 37) throw new AppAttestError("authenticator data is too short");
  const parsed: AuthenticatorData = {
    rpIdHash: data.subarray(0, 32),
    flags: data[32]!,
    signCount: data.readUInt32BE(33),
  };
  if (!withCredential) return parsed;
  if (data.length < 55) throw new AppAttestError("authenticator data has no credential");
  const idLength = data.readUInt16BE(53);
  if (data.length < 55 + idLength) throw new AppAttestError("credential id runs past the end");
  parsed.aaguid = data.subarray(37, 53);
  parsed.credentialId = data.subarray(55, 55 + idLength);
  return parsed;
}

export interface AttestationInput {
  attestationObject: Buffer;
  /** The key id as the app reports it, decoded from base64. */
  keyId: Buffer;
  clientData: Buffer;
  /** `<team id>.<bundle id>`. */
  appId: string;
  now?: Date;
  root?: X509Certificate;
}

export interface AttestedKey {
  /** SPKI PEM of the credential key; assertions are verified against it. */
  publicKeyPem: string;
  environment: AppAttestEnvironment;
  /** Apple's receipt, for fraud-risk queries the relay does not make yet. */
  receipt: Buffer | null;
}

/** Validates an attestation object. Throws `AppAttestError` with the step that failed. */
export function verifyAttestation(input: AttestationInput): AttestedKey {
  const now = input.now ?? new Date();
  const root = input.root ?? appleRootCertificate();

  let decoded;
  try {
    decoded = decodeCbor(input.attestationObject);
  } catch (error) {
    throw new AppAttestError(`attestation object is not CBOR: ${(error as Error).message}`);
  }
  if (cborField(decoded, "fmt") !== "apple-appattest") {
    throw new AppAttestError("attestation format is not apple-appattest");
  }
  const statement = cborField(decoded, "attStmt");
  const chain = cborField(statement, "x5c");
  const authData = cborField(decoded, "authData");
  if (!Array.isArray(chain) || chain.length < 2 || !chain.every(Buffer.isBuffer)) {
    throw new AppAttestError("attestation statement has no certificate chain");
  }
  if (!Buffer.isBuffer(authData)) throw new AppAttestError("attestation has no authData");

  // 1. The chain: credential certificate <- intermediate <- Apple's root.
  const credentialDer = chain[0] as Buffer;
  let credential: X509Certificate;
  let intermediate: X509Certificate;
  try {
    credential = new X509Certificate(credentialDer);
    intermediate = new X509Certificate(chain[1] as Buffer);
  } catch {
    throw new AppAttestError("certificate chain does not parse");
  }
  if (!intermediate.ca) throw new AppAttestError("intermediate certificate is not a CA");
  if (!intermediate.checkIssued(root) || !intermediate.verify(root.publicKey)) {
    throw new AppAttestError("intermediate certificate is not signed by the App Attest root");
  }
  if (!credential.checkIssued(intermediate) || !credential.verify(intermediate.publicKey)) {
    throw new AppAttestError("credential certificate is not signed by the intermediate");
  }
  assertValidAt(intermediate, now, "intermediate");
  assertValidAt(credential, now, "credential");

  // 2-4. The nonce: SHA-256(authData || SHA-256(clientData)), in the certificate.
  const nonce = sha256(authData, sha256(input.clientData));
  if (!certificateNonce(credentialDer).equals(nonce)) {
    throw new AppAttestError("nonce does not match the challenge");
  }

  // 5. The key id is the SHA-256 of the credential's public key.
  if (!sha256(uncompressedPoint(credential)).equals(input.keyId)) {
    throw new AppAttestError("key id does not match the credential certificate");
  }

  // 6-9. Authenticator data: our app, a fresh key, an App Attest aaguid.
  const auth = parseAuthenticatorData(authData, true);
  if (!(auth.flags & FLAG_ATTESTED_CREDENTIAL_DATA)) {
    throw new AppAttestError("authenticator data carries no attested credential");
  }
  if (!auth.rpIdHash.equals(sha256(Buffer.from(input.appId, "utf8")))) {
    throw new AppAttestError("attestation is for a different app");
  }
  if (auth.signCount !== 0) throw new AppAttestError("attestation counter is not zero");
  let environment: AppAttestEnvironment;
  if (auth.aaguid!.equals(AAGUID_PRODUCTION)) environment = "production";
  else if (auth.aaguid!.equals(AAGUID_DEVELOPMENT)) environment = "development";
  else throw new AppAttestError("aaguid is not App Attest's");
  if (!auth.credentialId!.equals(input.keyId)) {
    throw new AppAttestError("credential id does not match the key id");
  }

  const receipt = cborField(statement, "receipt");
  return {
    publicKeyPem: credential.publicKey.export({ type: "spki", format: "pem" }).toString(),
    environment,
    receipt: Buffer.isBuffer(receipt) ? receipt : null,
  };
}

export interface AssertionInput {
  assertion: Buffer;
  clientData: Buffer;
  publicKeyPem: string;
  /** The counter of the last accepted assertion (0 after the attestation). */
  previousSignCount: number;
  /** `<team id>.<bundle id>`. */
  appId: string;
}

/**
 * Validates an assertion made with an attested key and returns its counter,
 * which the caller must store: the next assertion has to beat it.
 */
export function verifyAssertion(input: AssertionInput): { signCount: number } {
  let decoded;
  try {
    decoded = decodeCbor(input.assertion);
  } catch (error) {
    throw new AppAttestError(`assertion is not CBOR: ${(error as Error).message}`);
  }
  const signature = cborField(decoded, "signature");
  const authenticatorData = cborField(decoded, "authenticatorData");
  if (!Buffer.isBuffer(signature) || !Buffer.isBuffer(authenticatorData)) {
    throw new AppAttestError("assertion lacks signature or authenticatorData");
  }

  const nonce = sha256(authenticatorData, sha256(input.clientData));
  // The device signs the nonce with ECDSA over SHA-256, so the nonce is
  // hashed once more here — that is how App Attest defines it.
  const valid = verify("sha256", nonce, createPublicKey(input.publicKeyPem), signature);
  if (!valid) throw new AppAttestError("assertion signature does not verify");

  const auth = parseAuthenticatorData(authenticatorData, false);
  if (!auth.rpIdHash.equals(sha256(Buffer.from(input.appId, "utf8")))) {
    throw new AppAttestError("assertion is for a different app");
  }
  if (auth.signCount <= input.previousSignCount) {
    throw new AppAttestError("assertion counter did not increase");
  }
  return { signCount: auth.signCount };
}

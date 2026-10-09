import { X509Certificate, createHash, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { encodeOid } from "#/attestation/der";

/**
 * Builds App Attest objects the way a device and Apple would, with a root
 * of the test's own: a minimal DER writer for X.509 certificates and a
 * minimal CBOR writer. Only what the verifier reads is filled in.
 */

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: Array<number> = [];
  for (let rest = n; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...parts: Array<Buffer>) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const seq = (...parts: Array<Buffer>) => tlv(0x30, ...parts);
const set = (...parts: Array<Buffer>) => tlv(0x31, ...parts);
const oid = (dotted: string) => tlv(0x06, encodeOid(dotted));
const octets = (bytes: Buffer) => tlv(0x04, bytes);
const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
/** Small non-negative integers, minimally encoded as DER requires. */
const integer = (n: number) => tlv(0x02, Buffer.from(n < 0x80 ? [n] : [0, n]));
const utcTime = (date: Date) =>
  tlv(0x17, Buffer.from(`${date.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`, "ascii"));
const name = (commonName: string) => seq(set(seq(oid("2.5.4.3"), utf8(commonName))));

const ECDSA_WITH_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

export interface Issued {
  der: Buffer;
  certificate: X509Certificate;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

let serial = 0;
/** Serials stay under 128, so `integer` never needs more than one byte. */
const nextSerial = () => (serial++ % 120) + 1;

export function issueCertificate(options: {
  subject: string;
  issuer?: { name: string; privateKey: KeyObject };
  ca?: boolean;
  notBefore?: Date;
  notAfter?: Date;
  extensions?: Array<Buffer>;
}): Issued {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const issuerName = options.issuer?.name ?? options.subject;
  const signer = options.issuer?.privateKey ?? privateKey;
  const extensions = [
    ...(options.ca
      ? [seq(oid("2.5.29.19"), tlv(0x01, Buffer.from([0xff])), octets(seq(tlv(0x01, Buffer.from([0xff])))))]
      : []),
    ...(options.extensions ?? []),
  ];
  const tbs = seq(
    tlv(0xa0, integer(2)),
    integer(nextSerial()),
    ECDSA_WITH_SHA256,
    name(issuerName),
    seq(
      utcTime(options.notBefore ?? new Date(Date.now() - 86_400_000)),
      utcTime(options.notAfter ?? new Date(Date.now() + 86_400_000)),
    ),
    name(options.subject),
    publicKey.export({ type: "spki", format: "der" }),
    ...(extensions.length ? [tlv(0xa3, seq(...extensions))] : []),
  );
  const signature = sign("sha256", tbs, signer);
  const der = seq(tbs, ECDSA_WITH_SHA256, tlv(0x03, Buffer.from([0]), signature));
  return { der, certificate: new X509Certificate(der), privateKey, publicKey };
}

/** The App Attest nonce extension: SEQUENCE { [1] EXPLICIT OCTET STRING nonce }. */
export function nonceExtension(nonce: Buffer): Buffer {
  return seq(oid("1.2.840.113635.100.8.2"), octets(seq(tlv(0xa1, octets(nonce)))));
}

type Cbor = number | string | Buffer | Array<Cbor> | Map<string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const out = Buffer.alloc(3);
  out[0] = (major << 5) | 25;
  out.writeUInt16BE(n, 1);
  return out;
}

export function encodeCbor(value: Cbor): Buffer {
  if (typeof value === "number") return head(0, value);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)]);
  return Buffer.concat([
    head(5, value.size),
    ...[...value].flatMap(([key, item]) => [encodeCbor(key), encodeCbor(item)]),
  ]);
}

const sha256 = (...parts: Array<Buffer>) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

export const AAGUID = {
  production: Buffer.concat([Buffer.from("appattest"), Buffer.alloc(7)]),
  development: Buffer.from("appattestdevelop"),
};

export interface FakeAttestation {
  root: X509Certificate;
  keyId: Buffer;
  attestationObject: Buffer;
  credential: Issued;
}

/** A device's attestation of a fresh key for `appId` over `clientData`. */
export function makeAttestation(options: {
  appId: string;
  clientData: Buffer;
  aaguid?: Buffer;
  counter?: number;
  /** Signs the nonce extension over different client data. */
  nonceClientData?: Buffer;
  rootOverride?: Issued;
}): FakeAttestation {
  const root = options.rootOverride ?? issueCertificate({ subject: "Test App Attestation Root CA", ca: true });
  const intermediate = issueCertificate({
    subject: "Test App Attestation CA 1",
    issuer: { name: "Test App Attestation Root CA", privateKey: root.privateKey },
    ca: true,
  });

  // The credential key is generated first so its id can go into authData,
  // and authData has to exist before the nonce in its certificate can.
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  const keyId = sha256(point);

  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.counter ?? 0);
  const idLength = Buffer.alloc(2);
  idLength.writeUInt16BE(keyId.length);
  const authData = Buffer.concat([
    sha256(Buffer.from(options.appId)),
    Buffer.from([0x41]),
    counter,
    options.aaguid ?? AAGUID.production,
    idLength,
    keyId,
    Buffer.from([0xa0]), // stand-in for the COSE key, which the verifier does not read
  ]);
  const nonce = sha256(authData, sha256(options.nonceClientData ?? options.clientData));

  // Re-issue the credential certificate around the pre-generated key.
  const credential = issueCredential(intermediate, privateKey, publicKey, nonce);
  const attestationObject = encodeCbor(
    new Map<string, Cbor>([
      ["fmt", "apple-appattest"],
      ["attStmt", new Map<string, Cbor>([["x5c", [credential.der, intermediate.der]], ["receipt", Buffer.from("receipt")]])],
      ["authData", authData],
    ]),
  );
  return { root: root.certificate, keyId, attestationObject, credential };
}

function issueCredential(
  intermediate: Issued,
  privateKey: KeyObject,
  publicKey: KeyObject,
  nonce: Buffer,
): Issued {
  const tbs = seq(
    tlv(0xa0, integer(2)),
    integer(nextSerial()),
    ECDSA_WITH_SHA256,
    name("Test App Attestation CA 1"),
    seq(utcTime(new Date(Date.now() - 86_400_000)), utcTime(new Date(Date.now() + 86_400_000))),
    name("credential"),
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(nonceExtension(nonce))),
  );
  const der = seq(tbs, ECDSA_WITH_SHA256, tlv(0x03, Buffer.from([0]), sign("sha256", tbs, intermediate.privateKey)));
  return { der, certificate: new X509Certificate(der), privateKey, publicKey };
}

/** An assertion by an attested key, as `generateAssertion` returns it. */
export function makeAssertion(options: {
  privateKey: KeyObject;
  appId: string;
  clientData: Buffer;
  counter: number;
}): Buffer {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.counter);
  const authenticatorData = Buffer.concat([sha256(Buffer.from(options.appId)), Buffer.from([0x01]), counter]);
  const nonce = sha256(authenticatorData, sha256(options.clientData));
  const signature = sign("sha256", nonce, options.privateKey);
  return encodeCbor(
    new Map<string, Cbor>([
      ["signature", signature],
      ["authenticatorData", authenticatorData],
    ]),
  );
}

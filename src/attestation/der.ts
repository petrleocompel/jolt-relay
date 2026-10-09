/**
 * A minimal DER reader: enough to walk an X.509 certificate to one
 * extension. Node's `X509Certificate` verifies signatures and validity but
 * does not expose arbitrary extensions, and App Attest puts its nonce in
 * one (OID 1.2.840.113635.100.8.2).
 */

export interface Tlv {
  tag: number;
  /** First byte of the contents. */
  start: number;
  /** One past the last byte of the contents. */
  end: number;
}

export class DerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DerError";
  }
}

export function readTlv(bytes: Buffer, offset: number, limit = bytes.length): Tlv {
  if (offset + 2 > limit) throw new DerError("truncated header");
  const tag = bytes[offset]!;
  if ((tag & 0x1f) === 0x1f) throw new DerError("high tag numbers are not supported");
  let length = bytes[offset + 1]!;
  let start = offset + 2;
  if (length & 0x80) {
    const octets = length & 0x7f;
    if (octets === 0 || octets > 4) throw new DerError("unsupported length encoding");
    if (start + octets > limit) throw new DerError("truncated length");
    length = 0;
    for (let i = 0; i < octets; i++) length = length * 256 + bytes[start + i]!;
    start += octets;
  }
  const end = start + length;
  if (end > limit) throw new DerError("contents run past the end");
  return { tag, start, end };
}

/** The TLVs directly inside a constructed one. */
export function children(bytes: Buffer, parent: Tlv): Array<Tlv> {
  const out: Array<Tlv> = [];
  let offset = parent.start;
  while (offset < parent.end) {
    const child = readTlv(bytes, offset, parent.end);
    out.push(child);
    offset = child.end;
  }
  return out;
}

export function contents(bytes: Buffer, tlv: Tlv): Buffer {
  return bytes.subarray(tlv.start, tlv.end);
}

const SEQUENCE = 0x30;
const OID = 0x06;
const BOOLEAN = 0x01;
const OCTET_STRING = 0x04;
const EXTENSIONS = 0xa3;

/** DER contents of an OID in dotted form, e.g. "1.2.840.113635.100.8.2". */
export function encodeOid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const out = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const groups = [part & 0x7f];
    for (let rest = Math.floor(part / 128); rest > 0; rest = Math.floor(rest / 128)) {
      groups.unshift((rest & 0x7f) | 0x80);
    }
    out.push(...groups);
  }
  return Buffer.from(out);
}

/**
 * The value (the OCTET STRING's contents) of the extension `oid` in a DER
 * certificate, or null when it has none.
 */
export function certificateExtension(der: Buffer, oid: string): Buffer | null {
  const wanted = encodeOid(oid);
  const certificate = readTlv(der, 0);
  if (certificate.tag !== SEQUENCE) throw new DerError("certificate is not a SEQUENCE");
  const [tbs] = children(der, certificate);
  if (tbs?.tag !== SEQUENCE) throw new DerError("tbsCertificate is not a SEQUENCE");
  const extensions = children(der, tbs).find((field) => field.tag === EXTENSIONS);
  if (!extensions) return null;
  const [list] = children(der, extensions);
  if (list?.tag !== SEQUENCE) throw new DerError("extensions are not a SEQUENCE");
  for (const extension of children(der, list)) {
    const fields = children(der, extension);
    const id = fields[0];
    if (id?.tag !== OID || !contents(der, id).equals(wanted)) continue;
    const value = fields.find((field, index) => index > 0 && field.tag !== BOOLEAN);
    if (value?.tag !== OCTET_STRING) throw new DerError("extension value is not an OCTET STRING");
    return contents(der, value);
  }
  return null;
}

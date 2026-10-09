/**
 * Just enough CBOR (RFC 8949) to read App Attest objects: unsigned and
 * negative integers, byte and text strings, arrays, maps, tags and the
 * simple values. Definite lengths only — Apple never sends indefinite ones,
 * and refusing them keeps this small. Written here rather than pulled in
 * because the relay only ever decodes two fixed shapes, and every line of a
 * parser that faces untrusted input is a line to audit.
 */

export type CborValue =
  | number
  | bigint
  | string
  | boolean
  | null
  | undefined
  | Buffer
  | Array<CborValue>
  | Map<CborValue, CborValue>;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CborError";
  }
}

/** Nesting deeper than this is not an App Attest object, and could only be an attack on the stack. */
const MAX_DEPTH = 16;

class Reader {
  offset = 0;
  constructor(private readonly bytes: Buffer) {}

  byte(): number {
    if (this.offset >= this.bytes.length) throw new CborError("unexpected end of input");
    return this.bytes[this.offset++]!;
  }

  take(length: number): Buffer {
    if (length > this.bytes.length - this.offset) throw new CborError("length runs past the end");
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  /** The argument that follows an initial byte, per its additional information. */
  argument(info: number): number | bigint {
    if (info < 24) return info;
    if (info === 24) return this.byte();
    if (info === 25) return this.take(2).readUInt16BE(0);
    if (info === 26) return this.take(4).readUInt32BE(0);
    if (info === 27) {
      const value = this.take(8).readBigUInt64BE(0);
      return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
    }
    throw new CborError(`unsupported additional information ${info}`);
  }

  length(info: number): number {
    const value = this.argument(info);
    if (typeof value === "bigint") throw new CborError("length too large");
    return value;
  }

  value(depth: number): CborValue {
    if (depth > MAX_DEPTH) throw new CborError("nesting too deep");
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 31;
    switch (major) {
      case 0:
        return this.argument(info);
      case 1: {
        const value = this.argument(info);
        return typeof value === "bigint" ? -1n - value : -1 - value;
      }
      case 2:
        return Buffer.from(this.take(this.length(info)));
      case 3:
        return this.take(this.length(info)).toString("utf8");
      case 4: {
        const count = this.length(info);
        const items: Array<CborValue> = [];
        for (let i = 0; i < count; i++) items.push(this.value(depth + 1));
        return items;
      }
      case 5: {
        const count = this.length(info);
        const map = new Map<CborValue, CborValue>();
        for (let i = 0; i < count; i++) {
          const key = this.value(depth + 1);
          map.set(key, this.value(depth + 1));
        }
        return map;
      }
      case 6:
        // A tag only annotates the next item; none of the ones App Attest
        // could carry changes how it is read here.
        this.argument(info);
        return this.value(depth + 1);
      default:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info === 23) return undefined;
        throw new CborError(`unsupported simple value ${info}`);
    }
  }
}

/** Decodes exactly one CBOR item; trailing bytes are an error. */
export function decodeCbor(bytes: Buffer): CborValue {
  const reader = new Reader(bytes);
  const value = reader.value(0);
  if (reader.offset !== bytes.length) throw new CborError("trailing bytes after the item");
  return value;
}

/** A text-keyed map entry, or undefined when the value is not a map. */
export function cborField(value: CborValue, key: string): CborValue {
  return value instanceof Map ? value.get(key) : undefined;
}

import { isIP } from "node:net";

/**
 * Who is calling, by address, for the per-IP limits on the app-facing
 * endpoints. Pure, so the proxy rules are testable without a socket.
 *
 * `X-Forwarded-For` is only read when TRUST_PROXY_HOPS says how many proxies
 * the operator runs in front of the relay; otherwise anyone could put any
 * address there and get a fresh bucket per request. Each trusted proxy
 * appends the address it received the request from, so the entry `hops`
 * from the right is the one the outermost trusted proxy saw — whatever a
 * client wrote further left is ignored.
 */
export function clientIp(
  request: Request,
  trustedProxyHops: number,
  /** The socket's peer address, as the server runtime reports it. */
  socketAddress: string | undefined = (request as Request & { ip?: string }).ip,
): string | null {
  if (trustedProxyHops > 0) {
    const chain = (request.headers.get("x-forwarded-for") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const forwarded = chain[chain.length - trustedProxyHops];
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return socketAddress && isIP(socketAddress) ? socketAddress : null;
}

/** The eight 16-bit groups of an IPv6 address, `::` expanded. */
function ipv6Groups(address: string): Array<string> {
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right];
}

/**
 * The limiter key for an address. IPv4 (also IPv4-mapped IPv6) is keyed per
 * address. IPv6 is keyed per /64: a single subscriber usually holds a whole
 * /64, and keying per address would hand them 2^64 buckets.
 */
export function ipLimitKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (isIP(address) !== 6) return address;
  const groups = ipv6Groups(address.split("%")[0]!.toLowerCase());
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

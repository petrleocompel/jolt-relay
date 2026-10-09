import { describe, expect, it } from "vitest";
import { clientIp, ipLimitKey } from "#/api/client-ip";
import { KeyedBuckets } from "#/services/limits";

function request(forwardedFor?: string): Request {
  return new Request("http://relay.example/v1/challenge", {
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
  });
}

describe("clientIp", () => {
  it("uses the socket address and ignores X-Forwarded-For without trusted proxies", () => {
    expect(clientIp(request("203.0.113.9"), 0, "198.51.100.1")).toBe("198.51.100.1");
  });

  it("takes the address the outermost trusted proxy saw", () => {
    // A client-written entry on the left is ignored; one proxy appended the
    // real peer on the right.
    expect(clientIp(request("6.6.6.6, 203.0.113.9"), 1, "10.0.0.2")).toBe("203.0.113.9");
    // Two proxies: the second appended the first's address.
    expect(clientIp(request("6.6.6.6, 203.0.113.9, 10.0.0.3"), 2, "10.0.0.2")).toBe("203.0.113.9");
  });

  it("falls back to the socket when the header is missing, short or not an address", () => {
    expect(clientIp(request(), 1, "10.0.0.2")).toBe("10.0.0.2");
    expect(clientIp(request("203.0.113.9"), 2, "10.0.0.2")).toBe("10.0.0.2");
    expect(clientIp(request("not-an-ip"), 1, "10.0.0.2")).toBe("10.0.0.2");
  });

  it("answers null when nothing usable is known", () => {
    expect(clientIp(request(), 0, undefined)).toBeNull();
  });
});

describe("ipLimitKey", () => {
  it("keys IPv4 per address, including IPv4-mapped IPv6", () => {
    expect(ipLimitKey("203.0.113.9")).toBe("203.0.113.9");
    expect(ipLimitKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("keys IPv6 per /64, however the address is written", () => {
    expect(ipLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(ipLimitKey("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2::/64");
    expect(ipLimitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipLimitKey("::1")).toBe("0:0:0:0::/64");
  });
});

describe("KeyedBuckets", () => {
  it("limits each key on its own and says when to retry", () => {
    const buckets = new KeyedBuckets(2, 0.5, 0);
    expect([buckets.take("a", 0), buckets.take("a", 0), buckets.take("a", 0)]).toEqual([true, true, false]);
    expect(buckets.take("b", 0)).toBe(true);
    expect(buckets.secondsUntilToken("a", 0)).toBe(2);
    expect(buckets.take("a", 2000)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  BurstLimiter,
  DEFAULT_LIMITS,
  MemoryQuotaStore,
  TokenBucket,
  effectiveLimits,
  quotaDay,
} from "#/services/limits";
import { resolveSetting } from "#/services/settings";

describe("default limits", () => {
  it("are 500 per registration and 20 000 per server per day", () => {
    expect(DEFAULT_LIMITS).toEqual({ perRegistrationPerDay: 500, perServerPerDay: 20_000 });
  });
});

describe("effectiveLimits", () => {
  it("follows the global limits unless the server has its own", () => {
    const none = { limitPerRegistrationPerDay: null, limitPerServerPerDay: null };
    expect(effectiveLimits(DEFAULT_LIMITS, none)).toEqual(DEFAULT_LIMITS);
    expect(
      effectiveLimits(DEFAULT_LIMITS, { limitPerRegistrationPerDay: 50, limitPerServerPerDay: null }),
    ).toEqual({ perRegistrationPerDay: 50, perServerPerDay: 20_000 });
  });
});

describe("resolveSetting", () => {
  it("prefers the environment, then the admin's value, then the default", () => {
    expect(resolveSetting(1, 2, 3)).toEqual({ value: 1, source: "env" });
    expect(resolveSetting(undefined, 2, 3)).toEqual({ value: 2, source: "admin" });
    expect(resolveSetting<number>(undefined, undefined, 3)).toEqual({ value: 3, source: "default" });
  });
});

describe("quotaDay", () => {
  it("is the UTC date, whatever the local zone", () => {
    expect(quotaDay(new Date("2026-10-09T23:59:59.999Z"))).toBe("2026-10-09");
    expect(quotaDay(new Date("2026-10-10T00:00:00.000Z"))).toBe("2026-10-10");
  });
});

describe("TokenBucket", () => {
  it("allows a burst up to capacity, then refills over time", () => {
    const bucket = new TokenBucket(3, 1, 0);
    expect([bucket.take(0), bucket.take(0), bucket.take(0), bucket.take(0)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(bucket.take(500)).toBe(false);
    expect(bucket.take(1000)).toBe(true);
    expect(bucket.isFull(10_000)).toBe(true);
  });

  it("never fills past capacity", () => {
    const bucket = new TokenBucket(2, 100, 0);
    bucket.take(0);
    expect(bucket.isFull(1_000_000)).toBe(true);
    expect([bucket.take(1_000_000), bucket.take(1_000_000), bucket.take(1_000_000)]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("BurstLimiter", () => {
  const config = {
    serverCapacity: 3,
    serverRefillPerSecond: 1,
    registrationCapacity: 2,
    registrationRefillPerSecond: 0.1,
  };

  it("limits each registration on its own", () => {
    const limiter = new BurstLimiter(config, 0);
    expect(limiter.allow("srv", "a", 0)).toBe(true);
    expect(limiter.allow("srv", "a", 0)).toBe(true);
    expect(limiter.allow("srv", "a", 0)).toBe(false);
  });

  it("limits the server across its registrations", () => {
    const limiter = new BurstLimiter(config, 0);
    expect(["a", "b", "c", "d"].map((reg) => limiter.allow("srv", reg, 0))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    // Another server is unaffected.
    expect(limiter.allow("other", "e", 0)).toBe(true);
  });

  it("forgets buckets that have refilled", () => {
    const limiter = new BurstLimiter(config, 0);
    limiter.allow("srv", "a", 0);
    expect(limiter.size).toBe(2);
    limiter.allow("srv2", "b", 120_000);
    // srv/a refilled long ago and were swept; only the new pair remains.
    expect(limiter.size).toBe(2);
  });
});

describe("MemoryQuotaStore", () => {
  const limits = { perRegistrationPerDay: 2, perServerPerDay: 3 };

  it("counts against both quotas and refuses past either", async () => {
    const store = new MemoryQuotaStore();
    const reserve = (registrationId: string, day = "2026-10-09") =>
      store.reserve({ serverId: "srv", registrationId, day, limits });

    expect(await reserve("a")).toBe(true);
    expect(await reserve("a")).toBe(true);
    expect(await reserve("a")).toBe(false); // registration full
    expect(await reserve("b")).toBe(true);
    expect(await reserve("c")).toBe(false); // server full
    expect(await reserve("c", "2026-10-10")).toBe(true); // a new day
  });

  it("does not charge the server for a message the registration refused", async () => {
    const store = new MemoryQuotaStore();
    const reserve = (registrationId: string) =>
      store.reserve({ serverId: "srv", registrationId, day: "d", limits });
    await reserve("a");
    await reserve("a");
    await reserve("a");
    expect(store.counts.get("srv:srv|d")).toBe(2);
  });
});

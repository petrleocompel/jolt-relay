import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashRelayToken } from "#/protocol/ids";
import { BurstLimiter, MemoryQuotaStore } from "#/services/limits";
import { DEFAULT_TTL_SECONDS, sendBatch, startOfHour } from "#/services/send";
import type { ProviderResult, ProviderTarget, PushProvider, RelayMessage } from "#/providers/types";
import type { SendDeps, SendStore, SendTarget, StatsRow } from "#/services/send";
import type { DailyLimits } from "#/services/limits";

const b64u = (length: number) => Buffer.alloc(length, 3).toString("base64url");
const envelope = { v: 1, kid: b64u(8), n: b64u(12), ct: b64u(48) };

const SERVER = "srv_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_SERVER = "srv_bbbbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = new Date("2026-10-09T12:34:56Z");

/** A provider that records what it was asked to send and answers per token. */
class FakeProvider implements PushProvider {
  readonly live = true;
  readonly sent: Array<{ target: ProviderTarget; message: RelayMessage }> = [];
  answers = new Map<string, ProviderResult>();

  constructor(readonly name: "apns" | "fcm") {}

  async send(target: ProviderTarget, message: RelayMessage): Promise<ProviderResult> {
    this.sent.push({ target, message });
    return this.answers.get(target.token) ?? { status: "ok" };
  }

  async close() {}
}

class MemorySendStore extends MemoryQuotaStore implements SendStore {
  readonly targets = new Map<string, SendTarget>();
  readonly retired: Array<string> = [];
  readonly touched: Array<string> = [];
  readonly stats: Array<{ serverId: string; hour: Date; rows: Array<StatsRow> }> = [];

  /** Registers a device for a server and returns its relay token. */
  register(serverId: string, overrides: Partial<SendTarget> = {}): string {
    const index = this.targets.size + 1;
    const relayToken = `rt_${String(index).padStart(43, "0")}`;
    this.targets.set(hashRelayToken(relayToken), {
      registrationId: `reg-${index}`,
      serverId,
      deviceId: `dev-${index}`,
      provider: "apns",
      token: `${index}`.padStart(64, "a"),
      appId: "cz.peelco.jolt",
      environment: "production",
      ...overrides,
    });
    return relayToken;
  }

  async findTargets(hashes: Array<string>) {
    return new Map(hashes.flatMap((hash) => {
      const target = this.targets.get(hash);
      return target ? [[hash, target] as const] : [];
    }));
  }
  async retireDevices(deviceIds: Array<string>) {
    this.retired.push(...deviceIds);
  }
  async recordStats(serverId: string, hour: Date, rows: Array<StatsRow>) {
    this.stats.push({ serverId, hour, rows });
  }
  async touchRegistrations(ids: Array<string>) {
    this.touched.push(...ids);
  }
}

let store: MemorySendStore;
let apns: FakeProvider;
let fcm: FakeProvider;
let deps: SendDeps;
const limits: DailyLimits = { perRegistrationPerDay: 500, perServerPerDay: 20_000 };

function roomyBurst(): BurstLimiter {
  return new BurstLimiter({
    serverCapacity: 1000,
    serverRefillPerSecond: 1000,
    registrationCapacity: 1000,
    registrationRefillPerSecond: 1000,
  });
}

beforeEach(() => {
  store = new MemorySendStore();
  apns = new FakeProvider("apns");
  fcm = new FakeProvider("fcm");
  deps = { store, providers: { apns, fcm }, burst: roomyBurst(), now: () => NOW, warn: () => {} };
});

const poke = (relayToken: string, extra: Record<string, unknown> = {}) => ({
  relayToken,
  kind: "poke",
  envelope,
  ...extra,
});

describe("sendBatch", () => {
  it("delivers through the registration's provider and answers ok", async () => {
    const token = store.register(SERVER);
    const results = await sendBatch({ id: SERVER, limits }, [poke(token, { collapseId: "c1" })], deps);

    expect(results).toEqual([{ relayToken: token, status: "ok" }]);
    expect(apns.sent).toHaveLength(1);
    const [{ target, message }] = apns.sent as [{ target: ProviderTarget; message: RelayMessage }];
    expect(target).toEqual({ token: "1".padStart(64, "a"), appId: "cz.peelco.jolt", environment: "production" });
    expect(message).toEqual({
      kind: "poke",
      serverId: SERVER,
      envelope,
      ttlSeconds: DEFAULT_TTL_SECONDS,
      collapseId: "c1",
    });
    expect(store.touched).toEqual(["reg-1"]);
  });

  it("routes FCM registrations to FCM with the TTL the server asked for", async () => {
    const token = store.register(SERVER, { provider: "fcm", environment: null });
    await sendBatch({ id: SERVER, limits }, [poke(token, { ttlSeconds: 60 })], deps);
    expect(apns.sent).toHaveLength(0);
    expect(fcm.sent[0]!.message.ttlSeconds).toBe(60);
  });

  it("answers unregistered for a registration that belongs to another server", async () => {
    const token = store.register(OTHER_SERVER);
    const results = await sendBatch({ id: SERVER, limits }, [poke(token)], deps);

    expect(results).toEqual([{ relayToken: token, status: "unregistered" }]);
    // Nothing reached the provider, nothing counted against anybody, and the
    // owner's registration is left alone.
    expect(apns.sent).toHaveLength(0);
    expect(store.counts.size).toBe(0);
    expect(store.retired).toEqual([]);
    expect(store.stats[0]!.rows).toEqual([
      { kind: "poke", provider: "none", outcome: "unregistered", count: 1 },
    ]);
  });

  it("answers the same unregistered for a token that never existed", async () => {
    const results = await sendBatch({ id: SERVER, limits }, [poke(`rt_${"z".repeat(43)}`)], deps);
    expect(results[0]!.status).toBe("unregistered");
  });

  it("rejects a malformed message or envelope without sending it", async () => {
    const token = store.register(SERVER);
    const results = await sendBatch(
      { id: SERVER, limits },
      [
        poke(token, { kind: "zap" }),
        poke(token, { envelope: { ...envelope, kid: b64u(7) } }),
        poke(token, { ttlSeconds: 86_401 }),
        poke(token, { collapseId: "x".repeat(65) }),
        { relayToken: token },
      ],
      deps,
    );
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(apns.sent).toHaveLength(0);
    expect(store.counts.size).toBe(0);
    const rows = store.stats[0]!.rows;
    expect(rows).toContainEqual({ kind: "invalid", provider: "apns", outcome: "rejected", count: 2 });
    expect(rows).toContainEqual({ kind: "poke", provider: "apns", outcome: "rejected", count: 3 });
  });

  it("keeps results in request order across mixed outcomes", async () => {
    const mine = store.register(SERVER);
    const theirs = store.register(OTHER_SERVER);
    const results = await sendBatch(
      { id: SERVER, limits },
      [poke(theirs), poke(mine), poke(mine, { kind: "nope" })],
      deps,
    );
    expect(results).toEqual([
      { relayToken: theirs, status: "unregistered" },
      { relayToken: mine, status: "ok" },
      { relayToken: mine, status: "rejected" },
    ]);
  });

  it("rate limits a registration past its daily quota", async () => {
    const token = store.register(SERVER);
    const tight = { perRegistrationPerDay: 2, perServerPerDay: 100 };
    const results = await sendBatch({ id: SERVER, limits: tight }, [poke(token), poke(token), poke(token)], deps);
    expect(results.map((result) => result.status).sort()).toEqual(["ok", "ok", "rate_limited"]);
    expect(apns.sent).toHaveLength(2);
  });

  it("rate limits a server past its daily quota, across registrations", async () => {
    const tokens = [store.register(SERVER), store.register(SERVER), store.register(SERVER)];
    const tight = { perRegistrationPerDay: 100, perServerPerDay: 2 };
    const results = await sendBatch({ id: SERVER, limits: tight }, tokens.map((token) => poke(token)), deps);
    expect(results.filter((result) => result.status === "rate_limited")).toHaveLength(1);
  });

  it("rate limits a burst before touching the daily quota", async () => {
    const token = store.register(SERVER);
    deps.burst = new BurstLimiter({
      serverCapacity: 100,
      serverRefillPerSecond: 1,
      registrationCapacity: 1,
      registrationRefillPerSecond: 0.001,
    });
    const results = await sendBatch({ id: SERVER, limits }, [poke(token), poke(token)], deps);
    expect(results.map((result) => result.status).sort()).toEqual(["ok", "rate_limited"]);
    expect(store.counts.get(`reg:reg-1|${NOW.toISOString().slice(0, 10)}`)).toBe(1);
  });

  it("retires the device when the provider reports its token gone", async () => {
    const token = store.register(SERVER);
    apns.answers.set("1".padStart(64, "a"), { status: "unregistered", detail: "Unregistered" });
    const results = await sendBatch({ id: SERVER, limits }, [poke(token)], deps);
    expect(results[0]!.status).toBe("unregistered");
    expect(store.retired).toEqual(["dev-1"]);
    expect(store.touched).toEqual([]);
  });

  it("passes provider transient and rejected answers through", async () => {
    const flaky = store.register(SERVER);
    const refused = store.register(SERVER);
    apns.answers.set("1".padStart(64, "a"), { status: "transient", detail: "503" });
    apns.answers.set("2".padStart(64, "a"), { status: "rejected", detail: "BadTopic" });
    const warn = vi.fn();
    const results = await sendBatch({ id: SERVER, limits }, [poke(flaky), poke(refused)], { ...deps, warn });
    expect(results.map((result) => result.status)).toEqual(["transient", "rejected"]);
    // One line per distinct failure, naming the provider's reason only.
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.join("\n")).not.toContain(envelope.ct);
  });

  it("answers transient when the registration's provider is not configured", async () => {
    const token = store.register(SERVER, { provider: "fcm", environment: null });
    deps.providers = { apns, fcm: null };
    const results = await sendBatch({ id: SERVER, limits }, [poke(token)], deps);
    expect(results[0]!.status).toBe("transient");
  });

  it("turns a provider that throws into transient", async () => {
    const token = store.register(SERVER);
    apns.send = async () => {
      throw new Error("bug");
    };
    const results = await sendBatch({ id: SERVER, limits }, [poke(token)], deps);
    expect(results[0]!.status).toBe("transient");
  });

  it("records one stats row per kind, provider and outcome, for the hour", async () => {
    const a = store.register(SERVER);
    const b = store.register(SERVER);
    await sendBatch(
      { id: SERVER, limits },
      [poke(a), poke(b), poke(a, { kind: "test" }), poke(`rt_${"q".repeat(43)}`)],
      deps,
    );
    expect(store.stats).toHaveLength(1);
    const [entry] = store.stats;
    expect(entry!.serverId).toBe(SERVER);
    expect(entry!.hour).toEqual(startOfHour(NOW));
    expect(entry!.rows).toEqual(
      expect.arrayContaining([
        { kind: "poke", provider: "apns", outcome: "ok", count: 2 },
        { kind: "test", provider: "apns", outcome: "ok", count: 1 },
        { kind: "poke", provider: "none", outcome: "unregistered", count: 1 },
      ]),
    );
    // Counts only: nothing that identifies a registration or a message.
    expect(JSON.stringify(entry!.rows)).not.toMatch(/rt_|reg-|dev-/);
  });

  it("answers an empty batch with no results", async () => {
    expect(await sendBatch({ id: SERVER, limits }, [], deps)).toEqual([]);
  });
});

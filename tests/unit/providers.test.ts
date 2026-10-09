import { describe, expect, it, vi } from "vitest";
import {
  baseApnsHeaders,
  buildApnsBodies,
  classifyApnsOutcome,
  deliverPair,
} from "#/providers/apns";
import { ConsoleProvider } from "#/providers/console";
import { FcmProvider, buildFcmBody, classifyFcmOutcome, fcmErrorCode } from "#/providers/fcm";
import type { ApnsSendOutcome } from "#/providers/apns";
import type { ProviderTarget, RelayMessage } from "#/providers/types";
import type { ServiceAccount } from "#/lib/google-auth";
import { generateKeyPairSync } from "node:crypto";

const envelope = { v: 1 as const, kid: "AOmIZ37s-Uw", n: "AAECAwQFBgcICQoL", ct: "Rc69Do13mM_sHiAi3sYUytLc" };
const message: RelayMessage = {
  kind: "poke",
  serverId: "srv_kzdvvj2umnduyauf35o36k6kw4",
  envelope,
  ttlSeconds: 3600,
};
const target: ProviderTarget = { token: "ab".repeat(32), appId: "cz.peelco.jolt", environment: "production" };

describe("classifyApnsOutcome", () => {
  it.each([
    [{ status: 200 }, "ok"],
    [{ status: 410 }, "unregistered"],
    [{ status: 410, reason: "Unregistered" }, "unregistered"],
    [{ status: 400, reason: "BadDeviceToken" }, "unregistered"],
    [{ status: 400, reason: "BadTopic" }, "rejected"],
    [{ status: 400, reason: "PayloadTooLarge" }, "rejected"],
    [{ status: 403, reason: "InvalidProviderToken" }, "rejected"],
    [{ status: 413 }, "rejected"],
    [{ status: 429, reason: "TooManyRequests" }, "transient"],
    [{ status: 500 }, "transient"],
    [{ status: 503, reason: "ServiceUnavailable" }, "transient"],
  ] satisfies Array<[ApnsSendOutcome, string]>)("maps %j to %s", (outcome, expected) => {
    expect(classifyApnsOutcome(outcome)).toBe(expected);
  });
});

describe("buildApnsBodies (spec §5)", () => {
  it("builds the alert push exactly as the contract shows it", () => {
    const { alertBody } = buildApnsBodies(message);
    expect(JSON.parse(alertBody)).toEqual({
      aps: {
        alert: { "title-loc-key": "PUSH_FALLBACK_TITLE", "loc-key": "PUSH_FALLBACK_POKE_BODY" },
        "mutable-content": 1,
        sound: "default",
      },
      type: "poke",
      srv: message.serverId,
      enc: envelope,
    });
  });

  it("builds the silent push without any alert", () => {
    const { silentBody } = buildApnsBodies(message);
    expect(JSON.parse(silentBody)).toEqual({
      aps: { "content-available": 1 },
      type: "poke",
      srv: message.serverId,
      enc: envelope,
    });
  });

  it("uses the test fallback text and type for a test message", () => {
    const { alertBody, silentBody } = buildApnsBodies({ ...message, kind: "test" });
    expect(JSON.parse(alertBody).aps.alert["loc-key"]).toBe("PUSH_FALLBACK_TEST_BODY");
    expect(JSON.parse(alertBody).type).toBe("test");
    expect(JSON.parse(silentBody).type).toBe("test");
  });
});

describe("baseApnsHeaders", () => {
  it("uses the device's app as topic and the message TTL as expiry", () => {
    const headers = baseApnsHeaders({ ...message, ttlSeconds: 60 }, "cz.peelco.jolt", "jwt", 1_000_000);
    expect(headers).toEqual({
      authorization: "bearer jwt",
      "apns-topic": "cz.peelco.jolt",
      "apns-expiration": 1060,
    });
  });
});

describe("deliverPair", () => {
  const base = { authorization: "bearer t", "apns-topic": "cz.peelco.jolt" };

  function recorder(answer: (type: string) => ApnsSendOutcome | Error) {
    const calls: Array<{ body: string; headers: Record<string, string | number> }> = [];
    const sendOne = vi.fn(async (_token: string, body: string, headers: Record<string, string | number>) => {
      calls.push({ body, headers });
      const result = answer(String(headers["apns-push-type"]));
      if (result instanceof Error) throw result;
      return result;
    });
    return { calls, sendOne };
  }

  it("sends the alert at priority 10, then the silent push at priority 5", async () => {
    const { calls, sendOne } = recorder(() => ({ status: 200 }));
    const result = await deliverPair(target, { ...message, collapseId: "poke-1" }, base, sendOne);

    expect(result).toEqual({ status: "ok" });
    expect(calls.map((call) => call.headers["apns-push-type"])).toEqual(["alert", "background"]);
    const [alert, silent] = calls;
    expect(alert!.headers["apns-priority"]).toBe(10);
    expect(silent!.headers["apns-priority"]).toBe(5);
    // Only the alert carries an apns-id and the collapse id, or APNs could
    // collapse the pair into one.
    expect(alert!.headers["apns-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(alert!.headers["apns-collapse-id"]).toBe("poke-1");
    expect(silent!.headers["apns-id"]).toBeUndefined();
    expect(silent!.headers["apns-collapse-id"]).toBeUndefined();
  });

  it("leaves apns-collapse-id off when no collapse id was given", async () => {
    const { calls, sendOne } = recorder(() => ({ status: 200 }));
    await deliverPair(target, message, base, sendOne);
    expect(calls[0]!.headers["apns-collapse-id"]).toBeUndefined();
  });

  it("skips the silent push when the alert comes back unregistered", async () => {
    const { calls, sendOne } = recorder(() => ({ status: 410, reason: "Unregistered" }));
    const result = await deliverPair(target, message, base, sendOne);
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ status: "unregistered", detail: "Unregistered" });
  });

  it("still sends the silent push after a transient alert failure", async () => {
    const { calls, sendOne } = recorder((type) => (type === "alert" ? { status: 503 } : { status: 200 }));
    const result = await deliverPair(target, message, base, sendOne);
    expect(calls).toHaveLength(2);
    expect(result.status).toBe("transient");
  });

  it("ignores a failure of the best-effort silent push", async () => {
    const { sendOne } = recorder((type) => (type === "background" ? new Error("boom") : { status: 200 }));
    expect(await deliverPair(target, message, base, sendOne)).toEqual({ status: "ok" });
  });

  it("reports a thrown alert send as transient rather than throwing", async () => {
    const { sendOne } = recorder(() => new Error("network down"));
    expect(await deliverPair(target, message, base, sendOne)).toEqual({
      status: "transient",
      detail: "network down",
    });
  });
});

describe("buildFcmBody (spec §5)", () => {
  it("builds one high-priority data message with the envelope as a JSON string", () => {
    const body = JSON.parse(buildFcmBody({ ...target, token: "fcm-token", environment: null }, {
      ...message,
      ttlSeconds: 600,
    }));
    expect(body).toEqual({
      message: {
        token: "fcm-token",
        android: { priority: "high", ttl: "600s" },
        data: { type: "poke", srv: message.serverId, enc: JSON.stringify(envelope) },
      },
    });
    expect(JSON.parse(body.message.data.enc)).toEqual(envelope);
  });
});

describe("classifyFcmOutcome", () => {
  it.each([
    [200, undefined, "ok"],
    [404, "UNREGISTERED", "unregistered"],
    [404, undefined, "unregistered"],
    [403, "SENDER_ID_MISMATCH", "unregistered"],
    [400, "INVALID_ARGUMENT", "rejected"],
    [401, "THIRD_PARTY_AUTH_ERROR", "rejected"],
    [429, "QUOTA_EXCEEDED", "transient"],
    [503, "UNAVAILABLE", "transient"],
    [500, "INTERNAL", "transient"],
  ] as const)("maps %i %s to %s", (status, code, expected) => {
    expect(classifyFcmOutcome(status, code)).toBe(expected);
  });

  it("reads the FcmError code from an error body", () => {
    expect(
      fcmErrorCode({
        error: {
          status: "NOT_FOUND",
          details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
        },
      }),
    ).toBe("UNREGISTERED");
    expect(fcmErrorCode({ error: { status: "INVALID_ARGUMENT" } })).toBe("INVALID_ARGUMENT");
    expect(fcmErrorCode(null)).toBeUndefined();
  });
});

describe("FcmProvider", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account: ServiceAccount = {
    type: "service_account",
    project_id: "jolt-test",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    client_email: "relay@jolt-test.iam.gserviceaccount.com",
  };

  function fakeFetch(send: () => Response) {
    return vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.startsWith("https://oauth2.googleapis.com/")) {
        return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      }
      return send();
    });
  }

  it("authenticates with the service account and posts to the project's endpoint", async () => {
    const fetchImpl = fakeFetch(() => Response.json({ name: "projects/jolt-test/messages/1" }));
    const provider = new FcmProvider(account, undefined, fetchImpl);
    const result = await provider.send({ ...target, environment: null }, message);

    expect(result).toEqual({ status: "ok" });
    const [url, init] = fetchImpl.mock.calls[1]!;
    expect(url).toBe("https://fcm.googleapis.com/v1/projects/jolt-test/messages:send");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer ya29.test");
  });

  it("caches the access token across sends", async () => {
    const fetchImpl = fakeFetch(() => Response.json({}));
    const provider = new FcmProvider(account, undefined, fetchImpl);
    await provider.send(target, message);
    await provider.send(target, message);
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes("oauth2"))).toHaveLength(1);
  });

  it("reports a dead token as unregistered", async () => {
    const fetchImpl = fakeFetch(() =>
      Response.json(
        {
          error: {
            status: "NOT_FOUND",
            details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
          },
        },
        { status: 404 },
      ),
    );
    const provider = new FcmProvider(account, undefined, fetchImpl);
    expect(await provider.send(target, message)).toEqual({ status: "unregistered", detail: "UNREGISTERED" });
  });

  it("reports a network failure as transient", async () => {
    const fetchImpl = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    const provider = new FcmProvider(account, undefined, fetchImpl);
    expect((await provider.send(target, message)).status).toBe("transient");
  });
});

describe("ConsoleProvider", () => {
  it("reports success and never logs the token or the envelope", async () => {
    const lines: Array<string> = [];
    const provider = new ConsoleProvider("apns", (line) => lines.push(line));
    expect(await provider.send(target, message)).toEqual({ status: "ok" });
    const log = lines.join("\n");
    expect(log).not.toContain(target.token);
    expect(log).not.toContain(envelope.ct);
    expect(log).toContain(target.token.slice(-6));
  });
});

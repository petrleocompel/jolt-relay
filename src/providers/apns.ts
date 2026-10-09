import http2 from "node:http2";
import { randomUUID } from "node:crypto";
import { SignJWT, importPKCS8 } from "jose";
import type { ProviderResult, ProviderTarget, PushProvider, RelayMessage } from "#/providers/types";

const HOSTS = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
} as const;

type ApnsEnvironment = keyof typeof HOSTS;

/**
 * Apple rejects provider tokens refreshed more often than once per 20 minutes
 * (TooManyProviderTokenUpdates) and rejects tokens older than 60 minutes. 50
 * minutes sits safely between the two.
 */
const TOKEN_TTL_MS = 50 * 60 * 1000;

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  /** Full .p8 contents. Literal `\n` escapes are tolerated (CI variables). */
  keyP8: string;
}

export interface ApnsSendOutcome {
  status: number;
  reason?: string;
}

/**
 * Maps an APNs HTTP response onto the contract's statuses. Pure and exported
 * so the rules (410 and 400/BadDeviceToken are both terminal; 429 and 5xx are
 * worth retrying; anything else is a rejection) are unit-testable without a
 * live session.
 */
export function classifyApnsOutcome(outcome: ApnsSendOutcome): ProviderResult["status"] {
  if (outcome.status >= 200 && outcome.status < 300) return "ok";
  // 410 Unregistered, and 400/BadDeviceToken, both mean: stop using this token.
  if (outcome.status === 410) return "unregistered";
  if (outcome.status === 400 && outcome.reason === "BadDeviceToken") return "unregistered";
  if (outcome.status === 429 || outcome.status >= 500) return "transient";
  return "rejected";
}

const FALLBACK_BODY_KEY = {
  poke: "PUSH_FALLBACK_POKE_BODY",
  test: "PUSH_FALLBACK_TEST_BODY",
} as const;

/**
 * The two JSON bodies for one message, exactly as spec §5 lays them out. The
 * alert carries only localization keys: the app's Notification Service
 * Extension decrypts `enc` and replaces the text, and when it cannot, the
 * localized fallback is what the user sees. The silent body deliberately
 * omits `alert` — iOS drops the background wake if one is present, which is
 * the whole reason a message is two pushes rather than one.
 */
export function buildApnsBodies(message: RelayMessage): { alertBody: string; silentBody: string } {
  const routing = { type: message.kind, srv: message.serverId, enc: message.envelope };
  const alertBody = JSON.stringify({
    aps: {
      alert: { "title-loc-key": "PUSH_FALLBACK_TITLE", "loc-key": FALLBACK_BODY_KEY[message.kind] },
      "mutable-content": 1,
      sound: "default",
    },
    ...routing,
  });
  const silentBody = JSON.stringify({ aps: { "content-available": 1 }, ...routing });
  return { alertBody, silentBody };
}

/** Headers both pushes share. The expiry follows the message's TTL. */
export function baseApnsHeaders(
  message: RelayMessage,
  topic: string,
  providerToken: string,
  now = Date.now(),
): Record<string, string | number> {
  return {
    authorization: `bearer ${providerToken}`,
    "apns-topic": topic,
    "apns-expiration": Math.floor(now / 1000) + message.ttlSeconds,
  };
}

/**
 * Sends the alert push, then — only when the token is still good — the silent
 * push, folding the pair into one result keyed on the alert (the push that
 * guarantees the recipient finds out). Taking `sendOne` as a parameter keeps
 * the ordering and the skip-silent-when-unregistered rule testable with a
 * fake transport.
 */
export async function deliverPair(
  target: ProviderTarget,
  message: RelayMessage,
  base: Record<string, string | number>,
  sendOne: (
    deviceToken: string,
    body: string,
    headers: Record<string, string | number>,
  ) => Promise<ApnsSendOutcome>,
): Promise<ProviderResult> {
  const bodies = buildApnsBodies(message);
  try {
    const alertOutcome = await sendOne(target.token, bodies.alertBody, {
      ...base,
      // apns-id identifies one notification, so only the alert half carries
      // it — the same id on the silent half would let APNs collapse the pair.
      "apns-id": randomUUID(),
      "apns-push-type": "alert",
      "apns-priority": 10,
      ...(message.collapseId ? { "apns-collapse-id": message.collapseId } : {}),
    });

    const status = classifyApnsOutcome(alertOutcome);

    // No point spending a request on a device APNs just told us is gone.
    if (status !== "unregistered") {
      await sendOne(target.token, bodies.silentBody, {
        ...base,
        "apns-push-type": "background",
        "apns-priority": 5,
      }).catch(() => undefined);
    }

    return status === "ok" ? { status } : { status, detail: alertOutcome.reason };
  } catch (error) {
    return {
      status: "transient",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * APNs over HTTP/2 with token auth. One key serves both gateways; which one
 * a message goes to is the registration's `environment`, so development
 * builds and store builds are reachable from the same relay.
 */
export class ApnsProvider implements PushProvider {
  readonly name = "apns" as const;
  readonly live = true;

  private sessions = new Map<ApnsEnvironment, http2.ClientHttp2Session>();
  private cachedToken: { value: string; expiresAt: number } | null = null;
  private signingKey: Promise<CryptoKey> | null = null;

  constructor(private readonly config: ApnsConfig) {}

  private getSigningKey(): Promise<CryptoKey> {
    this.signingKey ??= importPKCS8(this.config.keyP8.replace(/\\n/g, "\n").trim(), "ES256");
    return this.signingKey;
  }

  private async providerToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAt > now) {
      return this.cachedToken.value;
    }
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: this.config.keyId })
      .setIssuer(this.config.teamId)
      .setIssuedAt()
      .sign(await this.getSigningKey());

    this.cachedToken = { value, expiresAt: now + TOKEN_TTL_MS };
    return value;
  }

  private getSession(environment: ApnsEnvironment): http2.ClientHttp2Session {
    const existing = this.sessions.get(environment);
    if (existing && !existing.closed && !existing.destroyed) return existing;

    const session = http2.connect(HOSTS[environment]);
    // Without this an APNs-side disconnect surfaces as an unhandled 'error'
    // event and takes the process down.
    const forget = () => {
      if (this.sessions.get(environment) === session) this.sessions.delete(environment);
    };
    session.on("error", forget);
    session.on("close", forget);
    this.sessions.set(environment, session);
    return session;
  }

  private sendOne(
    environment: ApnsEnvironment,
    deviceToken: string,
    body: string,
    headers: Record<string, string | number>,
  ): Promise<ApnsSendOutcome> {
    return new Promise((resolve, reject) => {
      const req = this.getSession(environment).request({
        ":method": "POST",
        ":path": `/3/device/${deviceToken}`,
        "content-type": "application/json",
        ...headers,
      });

      let status = 0;
      let raw = "";

      req.setEncoding("utf8");
      req.on("response", (res) => {
        status = Number(res[":status"] ?? 0);
      });
      req.on("data", (chunk: string) => {
        raw += chunk;
      });
      req.on("error", reject);
      req.on("end", () => {
        let reason: string | undefined;
        if (raw) {
          try {
            reason = (JSON.parse(raw) as { reason?: string }).reason;
          } catch {
            reason = raw.slice(0, 200);
          }
        }
        resolve({ status, reason });
      });

      req.setTimeout(10_000, () => req.destroy(new Error("APNs request timed out")));
      req.end(body);
    });
  }

  async send(target: ProviderTarget, message: RelayMessage): Promise<ProviderResult> {
    // APNs tokens are hex; anything else can only be a bad registration, and
    // must not be spliced into a request path.
    if (!/^[0-9a-fA-F]{32,200}$/.test(target.token)) {
      return { status: "unregistered", detail: "token is not an APNs device token" };
    }
    const environment = target.environment ?? "production";
    let base: Record<string, string | number>;
    try {
      base = baseApnsHeaders(message, target.appId, await this.providerToken());
    } catch (error) {
      // A key that does not import is configuration, not the message's fault,
      // but retrying will not fix it either.
      return {
        status: "rejected",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    return deliverPair(target, message, base, (deviceToken, body, headers) =>
      this.sendOne(environment, deviceToken, body, headers),
    );
  }

  async close(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(
      sessions.map(
        (session) =>
          new Promise<void>((resolve) => {
            if (session.closed) return resolve();
            session.close(() => resolve());
          }),
      ),
    );
  }
}

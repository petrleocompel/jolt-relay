import { SendMessage } from "#/api/schemas";
import { checkEnvelope } from "#/protocol/envelope";
import { hashRelayToken } from "#/protocol/ids";
import { quotaDay } from "#/services/limits";
import type { BurstLimiter, DailyLimits, QuotaStore } from "#/services/limits";
import type {
  MessageKind,
  ProviderName,
  ProviderResult,
  PushProvider,
  RelayMessage,
  SendStatus,
} from "#/providers/types";

/** Default `ttlSeconds` when a message names none (spec §5). */
export const DEFAULT_TTL_SECONDS = 3600;

/**
 * A registration as the send path needs it. Only active ones are ever
 * returned: revoked registrations and devices the provider retired look
 * exactly like tokens that never existed.
 */
export interface SendTarget {
  registrationId: string;
  serverId: string;
  deviceId: string;
  provider: ProviderName;
  token: string;
  appId: string;
  environment: "production" | "sandbox" | null;
}

export type StatsKind = MessageKind | "invalid";
export type StatsProvider = ProviderName | "none";

export interface StatsRow {
  kind: StatsKind;
  provider: StatsProvider;
  outcome: SendStatus;
  count: number;
}

/** Everything the send path touches outside itself. Postgres in production, memory in tests. */
export interface SendStore extends QuotaStore {
  /** Active registrations by token hash. Unknown hashes are simply absent. */
  findTargets: (tokenHashes: Array<string>) => Promise<Map<string, SendTarget>>;
  /** The provider reported these devices' tokens gone: retire them and every registration on them. */
  retireDevices: (deviceIds: Array<string>, at: Date) => Promise<void>;
  /** Adds to the hourly counters. */
  recordStats: (serverId: string, hour: Date, rows: Array<StatsRow>) => Promise<void>;
  /** Notes that these registrations were just sent to. */
  touchRegistrations: (registrationIds: Array<string>, at: Date) => Promise<void>;
}

export interface SendDeps {
  store: SendStore;
  providers: Record<ProviderName, PushProvider | null>;
  burst: BurstLimiter;
  now?: () => Date;
  warn?: (message: string) => void;
}

export interface SendingServer {
  id: string;
  limits: DailyLimits;
}

interface Outcome {
  status: SendStatus;
  kind: StatsKind;
  provider: StatsProvider;
  detail?: string;
}

export function startOfHour(at: Date): Date {
  const hour = new Date(at);
  hour.setUTCMinutes(0, 0, 0);
  return hour;
}

/**
 * Delivers one `POST /v1/send` batch and returns one status per message, in
 * order. Never throws for a single message: every failure is a status.
 *
 * Per message, in this order:
 *  1. shape — kind, TTL, collapse id and envelope, else `rejected`;
 *  2. the registration — unknown, revoked, retired or **another server's**
 *     all come back `unregistered`, deliberately indistinguishable, and
 *     none of them touches anybody's quota;
 *  3. the burst buckets, then the daily quotas, else `rate_limited`;
 *  4. the provider, whose answer is the status.
 *
 * Only counts are kept: one stats row per (kind, provider, outcome) for the
 * hour. Nothing about the message itself is stored or logged.
 */
export async function sendBatch(
  server: SendingServer,
  messages: Array<{ relayToken: string } & Record<string, unknown>>,
  deps: SendDeps,
): Promise<Array<{ relayToken: string; status: SendStatus }>> {
  const now = deps.now?.() ?? new Date();
  const hashes = messages.map((message) => hashRelayToken(message.relayToken));
  const targets = await deps.store.findTargets([...new Set(hashes)]);

  const retired = new Set<string>();
  const sentTo = new Set<string>();

  const outcomes = await Promise.all(
    messages.map(async (raw, index): Promise<Outcome> => {
      const kind: StatsKind = raw.kind === "poke" || raw.kind === "test" ? raw.kind : "invalid";
      const found = targets.get(hashes[index]!);
      // Another server's registration is treated as if it did not exist.
      const target = found && found.serverId === server.id ? found : undefined;
      const provider: StatsProvider = target?.provider ?? "none";

      const parsed = SendMessage.safeParse(raw);
      if (!parsed.success) {
        return { status: "rejected", kind, provider, detail: "malformed message" };
      }
      const envelope = checkEnvelope(parsed.data.envelope);
      if (!envelope.ok) return { status: "rejected", kind, provider, detail: envelope.reason };

      if (!target) return { status: "unregistered", kind, provider };

      const sender = deps.providers[target.provider];
      // The provider was configured when the device registered and is not
      // now. Retryable from the server's point of view: nothing is wrong
      // with the message or the registration.
      if (!sender) return { status: "transient", kind, provider, detail: "provider unavailable" };

      if (!deps.burst.allow(server.id, target.registrationId, now.getTime())) {
        return { status: "rate_limited", kind, provider };
      }
      const reserved = await deps.store.reserve({
        serverId: server.id,
        registrationId: target.registrationId,
        day: quotaDay(now),
        limits: server.limits,
      });
      if (!reserved) return { status: "rate_limited", kind, provider };

      const message: RelayMessage = {
        kind: parsed.data.kind,
        serverId: server.id,
        envelope: envelope.envelope,
        ttlSeconds: parsed.data.ttlSeconds ?? DEFAULT_TTL_SECONDS,
        collapseId: parsed.data.collapseId,
      };
      let result: ProviderResult;
      try {
        result = await sender.send(
          { token: target.token, appId: target.appId, environment: target.environment },
          message,
        );
      } catch (error) {
        // Providers are not supposed to throw; if one does, the message may
        // or may not have gone out, and a retry is the safer guess.
        result = { status: "transient", detail: error instanceof Error ? error.message : String(error) };
      }

      if (result.status === "unregistered") retired.add(target.deviceId);
      if (result.status === "ok") sentTo.add(target.registrationId);
      return { status: result.status, kind, provider, detail: result.detail };
    }),
  );

  await Promise.all([
    retired.size ? deps.store.retireDevices([...retired], now) : undefined,
    sentTo.size ? deps.store.touchRegistrations([...sentTo], now) : undefined,
    deps.store.recordStats(server.id, startOfHour(now), aggregate(outcomes)),
  ]);

  reportFailures(server.id, outcomes, deps.warn ?? console.warn);

  return messages.map((message, index) => ({
    relayToken: message.relayToken,
    status: outcomes[index]!.status,
  }));
}

function aggregate(outcomes: Array<Outcome>): Array<StatsRow> {
  const rows = new Map<string, StatsRow>();
  for (const { kind, provider, status } of outcomes) {
    const key = `${kind}|${provider}|${status}`;
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { kind, provider, outcome: status, count: 1 });
  }
  return [...rows.values()];
}

/**
 * One log line per distinct provider failure in the batch, with a count.
 * Rejections and transient errors are what an operator acts on (a revoked
 * APNs key, a wrong topic, an outage); the reason strings are the
 * provider's, and contain no token and no part of any envelope.
 */
function reportFailures(serverId: string, outcomes: Array<Outcome>, warn: (message: string) => void) {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    if (outcome.status !== "rejected" && outcome.status !== "transient") continue;
    const key = `${outcome.provider} ${outcome.status}: ${outcome.detail ?? "no detail"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [key, count] of counts) warn(`[send] ${serverId} ${key} (x${count})`);
}

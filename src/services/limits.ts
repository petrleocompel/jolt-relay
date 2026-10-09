/**
 * The relay's two kinds of limit:
 *
 * - Daily quotas, per registration and per server, counted in Postgres
 *   (`usage_daily`) so they hold across restarts and instances. These are
 *   the fair-use limits the docs promise: 500 and 20 000 a day by default.
 * - Burst buckets, in memory, per process. They only smooth spikes — a loop
 *   in a server that would burn a day's quota in a second — and a restart
 *   simply refills them.
 *
 * Either one running out is the same `rate_limited` to the caller.
 */

export interface DailyLimits {
  perRegistrationPerDay: number;
  perServerPerDay: number;
}

export const DEFAULT_LIMITS: DailyLimits = {
  perRegistrationPerDay: 500,
  perServerPerDay: 20_000,
};

/** A server's effective limits: its own override where an admin set one, else the global value. */
export function effectiveLimits(
  global: DailyLimits,
  override: { limitPerRegistrationPerDay: number | null; limitPerServerPerDay: number | null },
): DailyLimits {
  return {
    perRegistrationPerDay: override.limitPerRegistrationPerDay ?? global.perRegistrationPerDay,
    perServerPerDay: override.limitPerServerPerDay ?? global.perServerPerDay,
  };
}

/** The UTC day a quota is counted against, as `YYYY-MM-DD`. */
export function quotaDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export const serverSubject = (serverId: string) => `srv:${serverId}`;
export const registrationSubject = (registrationId: string) => `reg:${registrationId}`;

/** Classic token bucket: `capacity` tokens, refilled continuously at `refillPerSecond`. */
export class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number,
  ) {
    this.tokens = capacity;
    this.updatedAt = now;
  }

  /** Takes one token if there is one. */
  take(now: number): boolean {
    this.refill(now);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Whole seconds until the next token, for a `Retry-After` header. 0 when one is there. */
  secondsUntilToken(now: number): number {
    this.refill(now);
    if (this.tokens >= 1) return 0;
    return Math.ceil((1 - this.tokens) / this.refillPerSecond);
  }

  /** True once the bucket has refilled completely, i.e. forgetting it changes nothing. */
  isFull(now: number): boolean {
    this.refill(now);
    return this.tokens >= this.capacity;
  }

  private refill(now: number): void {
    const elapsed = Math.max(0, now - this.updatedAt) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
    this.updatedAt = now;
  }
}

/**
 * One token bucket per key, all with the same capacity and refill, created
 * on first use. Full buckets are swept now and then, since a full bucket and
 * no bucket behave identically, so memory follows active callers rather
 * than every key ever seen.
 */
export class KeyedBuckets {
  private buckets = new Map<string, TokenBucket>();
  private lastSweep: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number = Date.now(),
  ) {
    this.lastSweep = now;
  }

  /** Takes one token from `key`'s bucket if there is one. */
  take(key: string, now: number = Date.now()): boolean {
    return this.bucket(key, now).take(now);
  }

  /** Whole seconds until `key` has a token again. */
  secondsUntilToken(key: string, now: number = Date.now()): number {
    return this.buckets.get(key)?.secondsUntilToken(now) ?? 0;
  }

  get size(): number {
    return this.buckets.size;
  }

  private bucket(key: string, now: number): TokenBucket {
    this.sweep(now);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(this.capacity, this.refillPerSecond, now);
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.isFull(now)) this.buckets.delete(key);
    }
  }
}

export interface BurstConfig {
  serverCapacity: number;
  serverRefillPerSecond: number;
  registrationCapacity: number;
  registrationRefillPerSecond: number;
}

/** One bucket per server and one per registration: the send path's burst smoothing. */
export class BurstLimiter {
  private readonly servers: KeyedBuckets;
  private readonly registrations: KeyedBuckets;

  constructor(config: BurstConfig, now: number = Date.now()) {
    this.servers = new KeyedBuckets(config.serverCapacity, config.serverRefillPerSecond, now);
    this.registrations = new KeyedBuckets(
      config.registrationCapacity,
      config.registrationRefillPerSecond,
      now,
    );
  }

  /**
   * Takes one token from the server's bucket, then one from the
   * registration's. A message refused by the second still spent the first:
   * the server did try to send it.
   */
  allow(serverId: string, registrationId: string, now: number = Date.now()): boolean {
    if (!this.servers.take(serverId, now)) return false;
    return this.registrations.take(registrationId, now);
  }

  get size(): number {
    return this.servers.size + this.registrations.size;
  }
}

/**
 * Where daily counts live. `reserve` counts one message against both the
 * server's and the registration's quota, or neither: it returns false, and
 * changes nothing, when either is used up.
 */
export interface QuotaStore {
  reserve: (input: {
    serverId: string;
    registrationId: string;
    day: string;
    limits: DailyLimits;
  }) => Promise<boolean>;
}

/** The in-process `QuotaStore` the tests use, and the reference for the Postgres one. */
export class MemoryQuotaStore implements QuotaStore {
  readonly counts = new Map<string, number>();

  async reserve(input: {
    serverId: string;
    registrationId: string;
    day: string;
    limits: DailyLimits;
  }): Promise<boolean> {
    const serverKey = `${serverSubject(input.serverId)}|${input.day}`;
    const registrationKey = `${registrationSubject(input.registrationId)}|${input.day}`;
    const serverCount = this.counts.get(serverKey) ?? 0;
    const registrationCount = this.counts.get(registrationKey) ?? 0;
    if (serverCount >= input.limits.perServerPerDay) return false;
    if (registrationCount >= input.limits.perRegistrationPerDay) return false;
    this.counts.set(serverKey, serverCount + 1);
    this.counts.set(registrationKey, registrationCount + 1);
    return true;
  }
}

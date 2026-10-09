import { BurstLimiter } from "#/services/limits";
import { env } from "#/env";

let limiter: BurstLimiter | null = null;

/** The process-wide burst limiter. In memory by design: see src/services/limits.ts. */
export function burstLimiter(): BurstLimiter {
  limiter ??= new BurstLimiter({
    serverCapacity: env.BURST_SERVER_CAPACITY,
    serverRefillPerSecond: env.BURST_SERVER_REFILL_PER_SECOND,
    registrationCapacity: env.BURST_REGISTRATION_CAPACITY,
    registrationRefillPerSecond: env.BURST_REGISTRATION_REFILL_PER_SECOND,
  });
  return limiter;
}

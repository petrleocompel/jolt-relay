import { RelayError } from "#/api/http";
import { clientIp, ipLimitKey } from "#/api/client-ip";
import { env } from "#/env";
import { KeyedBuckets } from "#/services/limits";

/**
 * Per-IP limits on the endpoints apps call without credentials:
 * `GET /v1/challenge`, and `POST /v1/devices` with `/v1/devices/unregister`
 * sharing one budget. Generous on purpose — carrier NAT puts many phones
 * behind one address — and in memory, per process, like the send path's
 * burst buckets: they stop a flood, they are not an accounting.
 */
export type IpLimitedEndpoint = "challenge" | "devices";

const limiters: Record<IpLimitedEndpoint, KeyedBuckets> = {
  challenge: new KeyedBuckets(
    env.RATE_LIMIT_CHALLENGE_CAPACITY,
    env.RATE_LIMIT_CHALLENGE_REFILL_PER_SECOND,
  ),
  devices: new KeyedBuckets(env.RATE_LIMIT_DEVICES_CAPACITY, env.RATE_LIMIT_DEVICES_REFILL_PER_SECOND),
};

let warnedNoAddress = false;

/** Throws `429 rate_limited` with `Retry-After` when the caller's address is out of tokens. */
export function limitByIp(request: Request, endpoint: IpLimitedEndpoint): void {
  const address = clientIp(request, env.TRUST_PROXY_HOPS);
  if (!address) {
    // Without an address there is nothing fair to key on, and one shared
    // bucket would let a single flood lock every app out.
    if (!warnedNoAddress) {
      warnedNoAddress = true;
      console.warn("[limits] no client address on the request; per-IP limits are off");
    }
    return;
  }
  const key = ipLimitKey(address);
  const limiter = limiters[endpoint];
  if (limiter.take(key)) return;
  throw new RelayError(429, "rate_limited", "Too many requests from this address.", {
    "retry-after": String(Math.max(1, limiter.secondsUntilToken(key))),
  });
}

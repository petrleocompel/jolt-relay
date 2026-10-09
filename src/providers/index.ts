import { ApnsProvider } from "#/providers/apns";
import { ConsoleProvider } from "#/providers/console";
import { FcmProvider } from "#/providers/fcm";
import { parseServiceAccount } from "#/lib/google-auth";
import { env, hasApnsCredentials } from "#/env";
import type { ProviderName, PushProvider } from "#/providers/types";

export type ProviderRegistry = Record<ProviderName, PushProvider | null>;

let registry: ProviderRegistry | null = null;

/**
 * Which providers this relay can deliver through, resolved lazily and cached
 * so the HTTP/2 sessions to Apple are shared process-wide.
 *
 * - APNs: real with credentials. Without them, the console provider outside
 *   production; in production nothing, so iOS registrations are refused as
 *   `provider_unavailable` rather than accepted and silently dropped.
 * - FCM: optional. Without a service account, Android registrations are
 *   refused as `provider_unavailable` everywhere.
 */
export function providers(): ProviderRegistry {
  if (registry) return registry;

  let apns: PushProvider | null = null;
  if (hasApnsCredentials) {
    apns = new ApnsProvider({
      keyId: env.APNS_KEY_ID!,
      teamId: env.APNS_TEAM_ID!,
      keyP8: env.APNS_KEY_P8!,
    });
  } else if (env.NODE_ENV !== "production") {
    apns = new ConsoleProvider("apns");
  } else {
    console.warn("[push] APNS_* not configured in production — iOS registrations are refused");
  }

  const fcm = env.FCM_SERVICE_ACCOUNT
    ? new FcmProvider(
        parseServiceAccount(env.FCM_SERVICE_ACCOUNT, "FCM_SERVICE_ACCOUNT"),
        env.FCM_PROJECT_ID,
      )
    : null;

  registry = { apns, fcm };
  return registry;
}

/** Test seam: swap in fakes. */
export function setProviders(next: ProviderRegistry | null): void {
  registry = next;
}

export * from "#/providers/types";

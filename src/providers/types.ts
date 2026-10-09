import type { EnvelopeV1 } from "#/protocol/envelope";

export type MessageKind = "poke" | "test";

export type ProviderName = "apns" | "fcm";

/**
 * What one message ended as, in the contract's words (`SendStatus` in
 * openapi/relay-v1.yaml). Providers only ever produce `ok`, `unregistered`,
 * `transient` and `rejected`; `rate_limited` is the relay's own.
 */
export type SendStatus = "ok" | "unregistered" | "rate_limited" | "transient" | "rejected";

/** Where to deliver: one device's provider token, and for APNs which gateway. */
export interface ProviderTarget {
  token: string;
  /** The app's bundle ID or package. APNs uses it as `apns-topic`. */
  appId: string;
  /** APNs only; null for FCM. */
  environment: "production" | "sandbox" | null;
}

/** One message as it leaves the relay. The envelope is opaque here. */
export interface RelayMessage {
  kind: MessageKind;
  serverId: string;
  envelope: EnvelopeV1;
  ttlSeconds: number;
  collapseId?: string;
}

export interface ProviderResult {
  status: Exclude<SendStatus, "rate_limited">;
  /**
   * The provider's reason, e.g. APNs `BadDeviceToken`. For the logs only:
   * it is never returned to the sending server, which must not be able to
   * tell a dead token from a registration that belongs to someone else.
   */
  detail?: string;
}

/**
 * A push service the relay can deliver through. Implementations never throw
 * for a per-message failure: a dead token or a 5xx is a result, not an
 * exception.
 */
export interface PushProvider {
  readonly name: ProviderName;
  /** Whether this provider really delivers, as opposed to logging. */
  readonly live: boolean;
  send: (target: ProviderTarget, message: RelayMessage) => Promise<ProviderResult>;
  close: () => Promise<void>;
}

import { GoogleAccessToken } from "#/lib/google-auth";
import type { FetchLike, ServiceAccount } from "#/lib/google-auth";
import type { ProviderResult, ProviderTarget, PushProvider, RelayMessage } from "#/providers/types";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

/**
 * The FCM HTTP v1 request body for one message, exactly as spec §5 lays it
 * out: one high-priority data message, no notification block. The Android
 * app decrypts `enc`, builds the notification itself and fires the stimulus.
 * Data values must be strings, hence the envelope as a JSON string.
 */
export function buildFcmBody(target: ProviderTarget, message: RelayMessage): string {
  return JSON.stringify({
    message: {
      token: target.token,
      android: { priority: "high", ttl: `${message.ttlSeconds}s` },
      data: {
        type: message.kind,
        srv: message.serverId,
        enc: JSON.stringify(message.envelope),
      },
    },
  });
}

/**
 * Maps an FCM v1 error onto the contract's statuses. `UNREGISTERED` (404)
 * is the dead-token signal; `SENDER_ID_MISMATCH` means the token belongs to
 * another Firebase project and never will work here, so it is terminal too.
 * Quota and availability problems are worth retrying; the rest is a
 * rejection.
 */
export function classifyFcmOutcome(httpStatus: number, errorCode?: string): ProviderResult["status"] {
  if (httpStatus >= 200 && httpStatus < 300) return "ok";
  if (errorCode === "UNREGISTERED" || errorCode === "SENDER_ID_MISMATCH") return "unregistered";
  if (httpStatus === 404) return "unregistered";
  if (errorCode === "QUOTA_EXCEEDED" || errorCode === "UNAVAILABLE" || errorCode === "INTERNAL") {
    return "transient";
  }
  if (httpStatus === 429 || httpStatus >= 500) return "transient";
  return "rejected";
}

/** The `FcmError` code from an error body, if there is one. */
export function fcmErrorCode(body: unknown): string | undefined {
  const details = (body as { error?: { details?: Array<Record<string, unknown>> } } | null)?.error
    ?.details;
  for (const detail of details ?? []) {
    if (
      String(detail["@type"]).endsWith("google.firebase.fcm.v1.FcmError") &&
      typeof detail.errorCode === "string"
    ) {
      return detail.errorCode;
    }
  }
  const status = (body as { error?: { status?: unknown } } | null)?.error?.status;
  return typeof status === "string" ? status : undefined;
}

export class FcmProvider implements PushProvider {
  readonly name = "fcm" as const;
  readonly live = true;

  private readonly accessToken: GoogleAccessToken;
  private readonly endpoint: string;

  constructor(
    account: ServiceAccount,
    projectId: string = account.project_id,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.accessToken = new GoogleAccessToken(account, FCM_SCOPE, fetchImpl);
    this.endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;
  }

  async send(target: ProviderTarget, message: RelayMessage): Promise<ProviderResult> {
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${await this.accessToken.get()}`,
          "content-type": "application/json",
        },
        body: buildFcmBody(target, message),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return { status: "ok" };
      const body: unknown = await response.json().catch(() => null);
      const code = fcmErrorCode(body);
      return { status: classifyFcmOutcome(response.status, code), detail: code ?? `HTTP ${response.status}` };
    } catch (error) {
      return {
        status: "transient",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async close(): Promise<void> {}
}

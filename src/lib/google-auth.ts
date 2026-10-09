import { SignJWT, importPKCS8 } from "jose";
import { z } from "zod";

/**
 * OAuth2 access tokens for a Google service account, by the JWT-bearer grant
 * (RFC 7523) — what FCM HTTP v1 and the Play Integrity API both take. Done by
 * hand rather than with google-auth-library: it is one signed JWT and one
 * POST, and the relay has no other use for that dependency tree.
 */

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Refresh a little before Google's one-hour expiry. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export const ServiceAccount = z.object({
  type: z.literal("service_account"),
  project_id: z.string().min(1),
  private_key: z.string().min(1),
  client_email: z.email(),
  token_uri: z.url().optional(),
});
export type ServiceAccount = z.infer<typeof ServiceAccount>;

/**
 * Reads a service account from an environment variable: the JSON itself, or
 * its base64 (easier to paste into a CI variable). Throws with a message
 * naming the variable, so a bad value stops the relay at startup.
 */
export function parseServiceAccount(raw: string, variable: string): ServiceAccount {
  const trimmed = raw.trim();
  const text = trimmed.startsWith("{") ? trimmed : Buffer.from(trimmed, "base64").toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${variable} is neither service account JSON nor its base64.`);
  }
  const result = ServiceAccount.safeParse(parsed);
  if (!result.success) {
    throw new Error(`${variable} is not a Google service account key: ${result.error.message}`);
  }
  return result.data;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class GoogleAccessToken {
  private cached: { value: string; expiresAt: number } | null = null;
  private inflight: Promise<string> | null = null;
  private signingKey: Promise<CryptoKey> | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly scope: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  /** A valid access token, fetched at most once at a time. */
  async get(): Promise<string> {
    if (this.cached && this.cached.expiresAt - REFRESH_MARGIN_MS > Date.now()) {
      return this.cached.value;
    }
    this.inflight ??= this.fetchToken().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async fetchToken(): Promise<string> {
    this.signingKey ??= importPKCS8(this.account.private_key.replace(/\\n/g, "\n"), "RS256");
    const audience = this.account.token_uri ?? GOOGLE_TOKEN_URL;
    const assertion = await new SignJWT({ scope: this.scope })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.account.client_email)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(await this.signingKey);

    const response = await this.fetchImpl(audience, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
    });
    if (!response.ok) {
      throw new Error(`Google token endpoint answered ${response.status}`);
    }
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Google token endpoint returned no access_token");
    this.cached = {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
    return body.access_token;
  }
}

import { eq, sql } from "drizzle-orm";
import { db } from "#/db";
import { server } from "#/db/schema";
import { RelayError, bearerToken } from "#/api/http";
import { toBase64Url } from "#/protocol/encoding";
import { deriveServerId, parsePublicKey } from "#/protocol/ids";
import { ServerJwtError, claimedServerId, verifyServerJwt } from "#/protocol/jwt";
import { effectiveLimits } from "#/services/limits";
import { globalLimits, relaySettings } from "#/services/settings";
import type { ServerRegistrationBody } from "#/api/schemas";
import type { ServerRow } from "#/db/schema";
import type { DailyLimits } from "#/services/limits";

/** `lastSeenAt` is only written when it moves by more than this. */
const LAST_SEEN_GRANULARITY_MS = 60_000;

function presentedToken(request: Request): string {
  const token = bearerToken(request);
  if (!token) throw RelayError.unauthorized("Missing bearer token.");
  return token;
}

async function touchLastSeen(row: ServerRow): Promise<void> {
  if (Date.now() - row.lastSeenAt.getTime() < LAST_SEEN_GRANULARITY_MS) return;
  await db.update(server).set({ lastSeenAt: sql`now()` }).where(eq(server.id, row.id));
}

/**
 * The calling server, authenticated by its JWT (spec §3). In this order:
 * 401 for a token that is not a server JWT, 404 `unknown_server` for an id
 * the relay has no key for — the server should re-register — 401 for a bad
 * signature or lifetime, and 403 `server_blocked` last, so only the real
 * key holder learns it is blocked.
 */
export async function requireServer(request: Request): Promise<ServerRow> {
  const token = presentedToken(request);
  try {
    const serverId = claimedServerId(token);
    const [row] = await db.select().from(server).where(eq(server.id, serverId)).limit(1);
    if (!row) throw RelayError.unknownServer();
    await verifyServerJwt(token, Buffer.from(row.publicKey, "base64url"), serverId);
    if (row.status === "blocked") throw RelayError.serverBlocked();
    await touchLastSeen(row);
    return row;
  } catch (error) {
    if (error instanceof ServerJwtError) throw RelayError.unauthorized(error.message);
    throw error;
  }
}

/** A server's limits right now: the global ones, with its own overrides applied. */
export async function limitsFor(row: ServerRow): Promise<DailyLimits> {
  return effectiveLimits(await globalLimits(), row);
}

/**
 * `POST /v1/servers`. The JWT is signed by the key being registered — proof
 * of possession — and must name the id derived from it. A known server is
 * updated (name, URL, version, last seen) and gets 200; a new one is
 * created and gets 201, unless an admin closed registration.
 */
export async function registerServer(
  request: Request,
  body: ServerRegistrationBody,
): Promise<{ created: boolean; row: ServerRow }> {
  const token = presentedToken(request);
  const publicKey = parsePublicKey(body.publicKey);
  if (!publicKey) {
    throw new RelayError(422, "invalid_request", "publicKey must be base64url of 32 bytes.");
  }
  const serverId = deriveServerId(publicKey);
  try {
    if (claimedServerId(token) !== serverId) {
      throw new ServerJwtError("Token iss is not the id derived from publicKey.");
    }
    await verifyServerJwt(token, publicKey, serverId);
  } catch (error) {
    if (error instanceof ServerJwtError) throw RelayError.unauthorized(error.message);
    throw error;
  }

  const details = {
    // Absent means the server did not opt in (or opted out again), so the
    // relay forgets what it was told before.
    name: body.name ?? null,
    publicUrl: body.publicUrl ?? null,
    version: body.version ?? null,
    lastSeenAt: new Date(),
  };

  const [existing] = await db.select().from(server).where(eq(server.id, serverId)).limit(1);
  if (existing) {
    if (existing.status === "blocked") throw RelayError.serverBlocked();
    const [row] = await db.update(server).set(details).where(eq(server.id, serverId)).returning();
    return { created: false, row: row! };
  }

  if (!(await relaySettings()).registrationOpen.value) {
    throw new RelayError(403, "registration_closed", "This relay is not accepting new servers.");
  }
  const [row] = await db
    .insert(server)
    .values({ id: serverId, publicKey: toBase64Url(publicKey), ...details })
    // Two first registrations racing: the loser updates instead.
    .onConflictDoUpdate({ target: server.id, set: details })
    .returning();
  return { created: true, row: row! };
}

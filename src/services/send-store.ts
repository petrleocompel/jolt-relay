import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "#/db";
import { device, registration, sendStatsHourly, usageDaily } from "#/db/schema";
import { registrationSubject, serverSubject } from "#/services/limits";
import type { SendStore, SendTarget, StatsRow } from "#/services/send";
import type { DailyLimits } from "#/services/limits";

/**
 * Counts one more against `subject` for `day`, unless that would go over
 * `limit`. The conditional upsert is what makes the limit hold across
 * concurrent requests and instances: no row comes back when it is full.
 */
async function increment(subject: string, day: string, limit: number): Promise<boolean> {
  const rows = await db
    .insert(usageDaily)
    .values({ subject, day, count: 1 })
    .onConflictDoUpdate({
      target: [usageDaily.subject, usageDaily.day],
      set: { count: sql`${usageDaily.count} + 1` },
      setWhere: sql`${usageDaily.count} < ${limit}`,
    })
    .returning({ count: usageDaily.count });
  return rows.length > 0;
}

async function decrement(subject: string, day: string): Promise<void> {
  await db
    .update(usageDaily)
    .set({ count: sql`greatest(${usageDaily.count} - 1, 0)` })
    .where(and(eq(usageDaily.subject, subject), eq(usageDaily.day, day)));
}

export const postgresSendStore: SendStore = {
  async findTargets(tokenHashes) {
    if (tokenHashes.length === 0) return new Map();
    const rows = await db
      .select({
        tokenHash: registration.tokenHash,
        registrationId: registration.id,
        serverId: registration.serverId,
        deviceId: device.id,
        provider: device.provider,
        token: device.token,
        appId: device.appId,
        environment: device.environment,
      })
      .from(registration)
      .innerJoin(device, eq(device.id, registration.deviceId))
      .where(
        and(
          inArray(registration.tokenHash, tokenHashes),
          isNull(registration.revokedAt),
          isNull(device.invalidatedAt),
        ),
      );
    return new Map(
      rows.map(({ tokenHash, ...target }): [string, SendTarget] => [tokenHash, target]),
    );
  },

  async reserve(input: {
    serverId: string;
    registrationId: string;
    day: string;
    limits: DailyLimits;
  }) {
    const server = serverSubject(input.serverId);
    if (!(await increment(server, input.day, input.limits.perServerPerDay))) return false;
    const reg = registrationSubject(input.registrationId);
    if (await increment(reg, input.day, input.limits.perRegistrationPerDay)) return true;
    // The registration is full: give the server back the slot just taken,
    // so a message that was never sent does not count against it.
    await decrement(server, input.day);
    return false;
  },

  async retireDevices(deviceIds, at) {
    await db.transaction(async (tx) => {
      await tx
        .update(device)
        .set({ invalidatedAt: at })
        .where(and(inArray(device.id, deviceIds), isNull(device.invalidatedAt)));
      await tx
        .update(registration)
        .set({ revokedAt: at, revokedReason: "unregistered" })
        .where(and(inArray(registration.deviceId, deviceIds), isNull(registration.revokedAt)));
    });
  },

  async recordStats(serverId, hour, rows: Array<StatsRow>) {
    if (rows.length === 0) return;
    await db
      .insert(sendStatsHourly)
      .values(rows.map((row) => ({ serverId, hour, ...row })))
      .onConflictDoUpdate({
        target: [
          sendStatsHourly.serverId,
          sendStatsHourly.hour,
          sendStatsHourly.kind,
          sendStatsHourly.provider,
          sendStatsHourly.outcome,
        ],
        set: { count: sql`${sendStatsHourly.count} + excluded.count` },
      });
  },

  async touchRegistrations(registrationIds, at) {
    // Coarse on purpose: a busy registration is written at most once a minute.
    await db
      .update(registration)
      .set({ lastSentAt: at })
      .where(
        and(
          inArray(registration.id, registrationIds),
          or(
            isNull(registration.lastSentAt),
            lt(registration.lastSentAt, new Date(at.getTime() - 60_000)),
          ),
        ),
      );
  },
};

import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "#/db";
import { sendStatsHourly } from "#/db/schema";
import { emptyCounts, fillSeries } from "#/lib/outcomes";
import type { OutcomeCounts, SeriesPoint } from "#/lib/outcomes";

/**
 * Read side of `send_stats_hourly` for the admin UI. Everything here is a
 * count; there is nothing finer-grained in the database to read.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function floorTo(at: Date, stepMs: number): Date {
  return new Date(Math.floor(at.getTime() / stepMs) * stepMs);
}

/** The last 24 hours, one point per hour, optionally for one server. */
export async function hourlySeries(serverId?: string, now = new Date()): Promise<Array<SeriesPoint>> {
  const start = new Date(floorTo(now, HOUR_MS).getTime() - 23 * HOUR_MS);
  const rows = await db
    .select({
      bucket: sendStatsHourly.hour,
      outcome: sendStatsHourly.outcome,
      count: sql<number>`sum(${sendStatsHourly.count})::int`,
    })
    .from(sendStatsHourly)
    .where(
      and(
        gte(sendStatsHourly.hour, start),
        serverId ? eq(sendStatsHourly.serverId, serverId) : undefined,
      ),
    )
    .groupBy(sendStatsHourly.hour, sendStatsHourly.outcome);
  return fillSeries(rows, start, 24, HOUR_MS);
}

/** The last 30 UTC days, one point per day, optionally for one server. */
export async function dailySeries(serverId?: string, now = new Date()): Promise<Array<SeriesPoint>> {
  const start = new Date(floorTo(now, DAY_MS).getTime() - 29 * DAY_MS);
  const day = sql<Date>`date_trunc('day', ${sendStatsHourly.hour} at time zone 'UTC') at time zone 'UTC'`;
  const rows = await db
    .select({
      bucket: day,
      outcome: sendStatsHourly.outcome,
      count: sql<number>`sum(${sendStatsHourly.count})::int`,
    })
    .from(sendStatsHourly)
    .where(
      and(
        gte(sendStatsHourly.hour, start),
        serverId ? eq(sendStatsHourly.serverId, serverId) : undefined,
      ),
    )
    .groupBy(day, sendStatsHourly.outcome);
  return fillSeries(
    rows.map((row) => ({ ...row, bucket: new Date(row.bucket) })),
    start,
    30,
    DAY_MS,
  );
}

/** Outcome counts per provider since `since`. */
export async function countsByProvider(
  since: Date,
): Promise<Array<{ provider: string; counts: OutcomeCounts }>> {
  const rows = await db
    .select({
      provider: sendStatsHourly.provider,
      outcome: sendStatsHourly.outcome,
      count: sql<number>`sum(${sendStatsHourly.count})::int`,
    })
    .from(sendStatsHourly)
    .where(gte(sendStatsHourly.hour, since))
    .groupBy(sendStatsHourly.provider, sendStatsHourly.outcome);
  const byProvider = new Map<string, OutcomeCounts>();
  for (const row of rows) {
    const counts = byProvider.get(row.provider) ?? emptyCounts();
    counts[row.outcome] += row.count;
    byProvider.set(row.provider, counts);
  }
  return [...byProvider.entries()]
    .map(([provider, counts]) => ({ provider, counts }))
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

/** Servers that sent anything since `since`. */
export async function activeServerCount(since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct ${sendStatsHourly.serverId})::int` })
    .from(sendStatsHourly)
    .where(gte(sendStatsHourly.hour, since));
  return row?.n ?? 0;
}

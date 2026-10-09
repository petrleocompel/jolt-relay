import { and, isNotNull, isNull, lt, notExists, or, sql } from "drizzle-orm";
import { db } from "#/db";
import {
  adminAuditLog,
  device,
  registration,
  sendStatsDaily,
  sendStatsHourly,
  usageDaily,
  usedChallenge,
} from "#/db/schema";
import { env } from "#/env";

export interface CronJob {
  name: string;
  description: string;
  run: () => Promise<string>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

/** Days the hourly rows are re-rolled into daily ones: enough to survive a cron outage of two days. */
const ROLLUP_DAYS = 3;

export const jobs: Array<CronJob> = [
  {
    name: "prune-revoked-registrations",
    description:
      "Delete registrations revoked, replaced or retired by their provider over " +
      "DEAD_REGISTRATION_RETENTION_DAYS ago. Until then they still answer `unregistered`, " +
      "exactly like a token that never existed, so deleting them changes nothing for servers.",
    run: async () => {
      const rows = await db
        .delete(registration)
        .where(
          and(
            isNotNull(registration.revokedAt),
            lt(registration.revokedAt, daysAgo(env.DEAD_REGISTRATION_RETENTION_DAYS)),
          ),
        )
        .returning({ id: registration.id });
      return `pruned ${rows.length} revoked registration(s)`;
    },
  },
  {
    name: "cull-dead-devices",
    description:
      "Delete device tokens the provider reported gone, and tokens with no live " +
      "registration left, once they are DEAD_REGISTRATION_RETENTION_DAYS old. Apple " +
      "throttles providers that keep pushing to dead tokens.",
    run: async () => {
      const cutoff = daysAgo(env.DEAD_REGISTRATION_RETENTION_DAYS);
      const live = db
        .select({ id: registration.id })
        .from(registration)
        .where(and(sql`${registration.deviceId} = ${device.id}`, isNull(registration.revokedAt)));
      const rows = await db
        .delete(device)
        .where(
          or(
            lt(device.invalidatedAt, cutoff),
            and(lt(device.lastRegisteredAt, cutoff), notExists(live)),
          ),
        )
        .returning({ id: device.id });
      return `culled ${rows.length} dead device(s)`;
    },
  },
  {
    name: "rollup-stats",
    description:
      `Recompute the daily message counts from the hourly ones for the last ${ROLLUP_DAYS} ` +
      "complete UTC days. Idempotent: each run overwrites the same days with the same sums.",
    run: async () => {
      const day = sql`(date_trunc('day', ${sendStatsHourly.hour} at time zone 'UTC'))::date`;
      const result = await db.execute(sql`
        insert into ${sendStatsDaily} (server_id, day, kind, provider, outcome, count)
        select ${sendStatsHourly.serverId}, ${day}, ${sendStatsHourly.kind},
               ${sendStatsHourly.provider}, ${sendStatsHourly.outcome}, sum(${sendStatsHourly.count})::int
        from ${sendStatsHourly}
        where ${sendStatsHourly.hour} >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - make_interval(days => ${ROLLUP_DAYS})
          and ${sendStatsHourly.hour} < date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
        group by 1, 2, 3, 4, 5
        on conflict (server_id, day, kind, provider, outcome) do update set count = excluded.count
      `);
      return `rolled up ${result.count} daily row(s)`;
    },
  },
  {
    name: "prune-stats",
    description:
      "Delete hourly message counts after STATS_HOURLY_RETENTION_DAYS and daily ones " +
      "after STATS_DAILY_RETENTION_DAYS.",
    run: async () => {
      const hourly = await db
        .delete(sendStatsHourly)
        .where(lt(sendStatsHourly.hour, daysAgo(env.STATS_HOURLY_RETENTION_DAYS)))
        .returning({ hour: sendStatsHourly.hour });
      const daily = await db
        .delete(sendStatsDaily)
        .where(
          lt(sendStatsDaily.day, daysAgo(env.STATS_DAILY_RETENTION_DAYS).toISOString().slice(0, 10)),
        )
        .returning({ day: sendStatsDaily.day });
      return `pruned ${hourly.length} hourly and ${daily.length} daily stat row(s)`;
    },
  },
  {
    name: "expire-challenges",
    description:
      "Forget spent attestation challenges once they have expired. An expired challenge " +
      "is refused on its own expiry, so it no longer needs remembering.",
    run: async () => {
      const rows = await db
        .delete(usedChallenge)
        .where(lt(usedChallenge.expiresAt, new Date()))
        .returning({ challenge: usedChallenge.challenge });
      return `expired ${rows.length} spent challenge(s)`;
    },
  },
  {
    name: "prune-usage-counters",
    description: "Delete daily limit counters for days that are over. Kept for two days.",
    run: async () => {
      const rows = await db
        .delete(usageDaily)
        .where(lt(usageDaily.day, daysAgo(2).toISOString().slice(0, 10)))
        .returning({ day: usageDaily.day });
      return `pruned ${rows.length} usage counter(s)`;
    },
  },
  {
    name: "prune-audit-log",
    description: "Delete admin audit entries older than AUDIT_LOG_RETENTION_DAYS.",
    run: async () => {
      const rows = await db
        .delete(adminAuditLog)
        .where(lt(adminAuditLog.at, daysAgo(env.AUDIT_LOG_RETENTION_DAYS)))
        .returning({ id: adminAuditLog.id });
      return `pruned ${rows.length} audit entr${rows.length === 1 ? "y" : "ies"}`;
    },
  },
];

export async function runJob(name: string): Promise<string> {
  const job = jobs.find((j) => j.name === name);
  if (!job) {
    throw new Error(`Unknown job "${name}". Known: ${jobs.map((j) => j.name).join(", ")}`);
  }
  return job.run();
}

export async function runAll(): Promise<void> {
  for (const job of jobs) {
    try {
      console.log(`[cron] ${job.name}: ${await job.run()}`);
    } catch (error) {
      console.error(`[cron] ${job.name} failed`, error);
    }
  }
}

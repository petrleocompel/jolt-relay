import { createServerFn } from "@tanstack/react-start";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db";
import { adminAuditLog, device, registration, sendStatsHourly, server } from "#/db/schema";
import { appAttestTeamId, env, playIntegrityServiceAccount } from "#/env";
import { tokenSuffix } from "#/protocol/ids";
import { providers } from "#/providers";
import { audit } from "#/services/audit";
import { effectiveLimits } from "#/services/limits";
import { ENV_NAMES, globalLimits, relaySettings, updateSetting } from "#/services/settings";
import { activeServerCount, countsByProvider, dailySeries, hourlySeries } from "#/services/stats";
import { requireAdminOrRedirect } from "#/server/session.server";

const DAY_MS = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);

/** Route guard for the /admin shell. */
export const assertAdmin = createServerFn({ method: "GET" }).handler(async () => {
  const admin = await requireAdminOrRedirect();
  return { email: admin.email };
});

function providerState(name: "apns" | "fcm"): "live" | "console" | "off" {
  const provider = providers()[name];
  if (!provider) return "off";
  return provider.live ? "live" : "console";
}

export const fetchOverview = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdminOrRedirect();
  const [
    hourly,
    daily,
    providers24h,
    providers30d,
    servers24h,
    servers30d,
    [serverTotals],
    [devices],
  ] = await Promise.all([
    hourlySeries(),
    dailySeries(),
    countsByProvider(ago(DAY_MS)),
    countsByProvider(ago(30 * DAY_MS)),
    activeServerCount(ago(DAY_MS)),
    activeServerCount(ago(30 * DAY_MS)),
    db
      .select({
        all: sql<number>`count(*)::int`,
        blocked: sql<number>`(count(*) filter (where ${server.status} = 'blocked'))::int`,
      })
      .from(server),
    db
      .select({
        active: sql<number>`count(distinct ${device.id})::int`,
        sentTo30d: sql<number>`(count(distinct ${device.id}) filter (where ${registration.lastSentAt} >= ${ago(30 * DAY_MS).toISOString()}))::int`,
      })
      .from(device)
      .innerJoin(registration, eq(registration.deviceId, device.id))
      .where(and(isNull(registration.revokedAt), isNull(device.invalidatedAt))),
  ]);
  return {
    hourly,
    daily,
    providers24h,
    providers30d,
    activeServers24h: servers24h,
    activeServers30d: servers30d,
    servers: serverTotals?.all ?? 0,
    blockedServers: serverTotals?.blocked ?? 0,
    activeDevices: devices?.active ?? 0,
    devicesSentTo30d: devices?.sentTo30d ?? 0,
    providerState: { apns: providerState("apns"), fcm: providerState("fcm") },
    attestationMode: env.ATTESTATION_MODE,
  };
});

export const fetchServers = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdminOrRedirect();
  const week = ago(7 * DAY_MS);
  const day = ago(DAY_MS);
  const stats = db
    .select({
      serverId: sendStatsHourly.serverId,
      sent24h: sql<number>`(coalesce(sum(${sendStatsHourly.count}) filter (where ${sendStatsHourly.hour} >= ${day.toISOString()}), 0))::int`.as(
        "sent24h",
      ),
      sent7d: sql<number>`(coalesce(sum(${sendStatsHourly.count}), 0))::int`.as("sent7d"),
      errors7d: sql<number>`(coalesce(sum(${sendStatsHourly.count}) filter (where ${sendStatsHourly.outcome} in ('transient', 'rejected')), 0))::int`.as(
        "errors7d",
      ),
      limited7d: sql<number>`(coalesce(sum(${sendStatsHourly.count}) filter (where ${sendStatsHourly.outcome} = 'rate_limited'), 0))::int`.as(
        "limited7d",
      ),
    })
    .from(sendStatsHourly)
    .where(gte(sendStatsHourly.hour, week))
    .groupBy(sendStatsHourly.serverId)
    .as("stats");
  const registrations = db
    .select({
      serverId: registration.serverId,
      active: sql<number>`count(*)::int`.as("active"),
    })
    .from(registration)
    .where(isNull(registration.revokedAt))
    .groupBy(registration.serverId)
    .as("registrations");

  const rows = await db
    .select({
      id: server.id,
      name: server.name,
      version: server.version,
      publicUrl: server.publicUrl,
      status: server.status,
      lastSeenAt: server.lastSeenAt,
      registrations: sql<number>`coalesce(${registrations.active}, 0)`,
      sent24h: sql<number>`coalesce(${stats.sent24h}, 0)`,
      sent7d: sql<number>`coalesce(${stats.sent7d}, 0)`,
      errors7d: sql<number>`coalesce(${stats.errors7d}, 0)`,
      limited7d: sql<number>`coalesce(${stats.limited7d}, 0)`,
    })
    .from(server)
    .leftJoin(stats, eq(stats.serverId, server.id))
    .leftJoin(registrations, eq(registrations.serverId, server.id))
    .orderBy(desc(server.lastSeenAt))
    .limit(500);
  return rows.map((row) => ({ ...row, lastSeenAt: row.lastSeenAt.toISOString() }));
});

export const fetchServer = createServerFn({ method: "GET" })
  .validator(z.object({ serverId: z.string() }))
  .handler(async ({ data }) => {
    await requireAdminOrRedirect();
    const [row] = await db.select().from(server).where(eq(server.id, data.serverId)).limit(1);
    if (!row) return null;
    const [hourly, daily, global, [registrations], history] = await Promise.all([
      hourlySeries(row.id),
      dailySeries(row.id),
      globalLimits(),
      db
        .select({ active: sql<number>`count(*)::int` })
        .from(registration)
        .where(and(eq(registration.serverId, row.id), isNull(registration.revokedAt))),
      db
        .select()
        .from(adminAuditLog)
        .where(and(eq(adminAuditLog.targetType, "server"), eq(adminAuditLog.targetId, row.id)))
        .orderBy(desc(adminAuditLog.at))
        .limit(20),
    ]);
    return {
      server: {
        ...row,
        createdAt: row.createdAt.toISOString(),
        lastSeenAt: row.lastSeenAt.toISOString(),
        blockedAt: row.blockedAt?.toISOString() ?? null,
      },
      registrations: registrations?.active ?? 0,
      hourly,
      daily,
      globalLimits: global,
      limits: effectiveLimits(global, row),
      history: history.map((entry) => ({
        id: entry.id,
        at: entry.at.toISOString(),
        adminEmail: entry.adminEmail,
        action: entry.action,
        detail: entry.detail === null ? null : JSON.stringify(entry.detail),
      })),
    };
  });

export const setServerBlocked = createServerFn({ method: "POST" })
  .validator(
    z.object({
      serverId: z.string(),
      blocked: z.boolean(),
      reason: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const admin = await requireAdminOrRedirect();
    const [row] = await db
      .update(server)
      .set(
        data.blocked
          ? { status: "blocked", blockedAt: new Date(), blockedReason: data.reason || null }
          : { status: "active", blockedAt: null, blockedReason: null },
      )
      .where(eq(server.id, data.serverId))
      .returning({ id: server.id });
    if (!row) throw new Error("No such server.");
    await audit(
      admin,
      data.blocked ? "server.block" : "server.unblock",
      { type: "server", id: data.serverId },
      data.blocked ? { reason: data.reason || null } : undefined,
    );
  });

const OptionalLimit = z.int().positive().max(10_000_000).nullable();

export const setServerLimits = createServerFn({ method: "POST" })
  .validator(
    z.object({
      serverId: z.string(),
      perRegistrationPerDay: OptionalLimit,
      perServerPerDay: OptionalLimit,
    }),
  )
  .handler(async ({ data }) => {
    const admin = await requireAdminOrRedirect();
    const [before] = await db
      .select({
        perRegistrationPerDay: server.limitPerRegistrationPerDay,
        perServerPerDay: server.limitPerServerPerDay,
      })
      .from(server)
      .where(eq(server.id, data.serverId))
      .limit(1);
    if (!before) throw new Error("No such server.");
    await db
      .update(server)
      .set({
        limitPerRegistrationPerDay: data.perRegistrationPerDay,
        limitPerServerPerDay: data.perServerPerDay,
      })
      .where(eq(server.id, data.serverId));
    await audit(
      admin,
      "server.limits",
      { type: "server", id: data.serverId },
      {
        before,
        after: {
          perRegistrationPerDay: data.perRegistrationPerDay,
          perServerPerDay: data.perServerPerDay,
        },
      },
    );
  });

export const setServerNote = createServerFn({ method: "POST" })
  .validator(z.object({ serverId: z.string(), note: z.string().max(2000) }))
  .handler(async ({ data }) => {
    const admin = await requireAdminOrRedirect();
    const note = data.note.trim() || null;
    const [row] = await db
      .update(server)
      .set({ note })
      .where(eq(server.id, data.serverId))
      .returning({ id: server.id });
    if (!row) throw new Error("No such server.");
    await audit(admin, "server.note", { type: "server", id: data.serverId });
  });

/**
 * Devices, aggregated. Individual devices are never listed: the only rows
 * shown are recent attestation failures, and those by token suffix.
 */
export const fetchDeviceAggregates = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdminOrRedirect();
  const active = db
    .selectDistinct({ deviceId: registration.deviceId })
    .from(registration)
    .where(isNull(registration.revokedAt))
    .as("active");
  const [groups, failures] = await Promise.all([
    db
      .select({
        platform: device.platform,
        provider: device.provider,
        environment: device.environment,
        attestation: device.attestationResult,
        devices: sql<number>`count(*)::int`,
        withRegistrations: sql<number>`(count(*) filter (where ${active.deviceId} is not null and ${device.invalidatedAt} is null))::int`,
        retired: sql<number>`(count(*) filter (where ${device.invalidatedAt} is not null))::int`,
      })
      .from(device)
      .leftJoin(active, eq(active.deviceId, device.id))
      .groupBy(device.platform, device.provider, device.environment, device.attestationResult)
      .orderBy(device.platform, device.environment, device.attestationResult),
    db
      .select({
        token: device.token,
        platform: device.platform,
        appId: device.appId,
        environment: device.environment,
        type: device.attestationType,
        detail: device.attestationDetail,
        at: device.lastRegisteredAt,
      })
      .from(device)
      .where(eq(device.attestationResult, "failed"))
      .orderBy(desc(device.lastRegisteredAt))
      .limit(50),
  ]);
  return {
    groups,
    failures: failures.map(({ token, at, ...rest }) => ({
      ...rest,
      tokenSuffix: tokenSuffix(token),
      at: at.toISOString(),
    })),
    attestationMode: env.ATTESTATION_MODE,
  };
});

export const fetchSettings = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdminOrRedirect();
  const settings = await relaySettings();
  return {
    settings,
    envNames: ENV_NAMES,
    attestationMode: env.ATTESTATION_MODE,
    allowedAppIds: env.ALLOWED_APP_IDS,
    appAttestConfigured: Boolean(appAttestTeamId),
    playIntegrityConfigured: Boolean(playIntegrityServiceAccount),
    providerState: { apns: providerState("apns"), fcm: providerState("fcm") },
  };
});

export const updateGlobalLimits = createServerFn({ method: "POST" })
  .validator(
    z.object({
      perRegistrationPerDay: z.int().positive().max(10_000_000),
      perServerPerDay: z.int().positive().max(10_000_000),
    }),
  )
  .handler(async ({ data }) => {
    const admin = await requireAdminOrRedirect();
    const before = await relaySettings();
    const changed: Record<string, { before: number; after: number }> = {};
    for (const name of ["perRegistrationPerDay", "perServerPerDay"] as const) {
      if (before[name].value === data[name] || before[name].source === "env") continue;
      await updateSetting(name, data[name], admin.id);
      changed[name] = { before: before[name].value, after: data[name] };
    }
    if (Object.keys(changed).length > 0) {
      await audit(admin, "settings.limits", { type: "settings" }, changed);
    }
  });

export const updateRegistrationOpen = createServerFn({ method: "POST" })
  .validator(z.object({ open: z.boolean() }))
  .handler(async ({ data }) => {
    const admin = await requireAdminOrRedirect();
    await updateSetting("registrationOpen", data.open, admin.id);
    await audit(admin, data.open ? "settings.registration.open" : "settings.registration.close", {
      type: "settings",
    });
  });

export const fetchAuditLog = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdminOrRedirect();
  const rows = await db.select().from(adminAuditLog).orderBy(desc(adminAuditLog.at)).limit(300);
  return rows.map((row) => ({
    id: row.id,
    at: row.at.toISOString(),
    adminEmail: row.adminEmail,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    detail: row.detail === null ? null : JSON.stringify(row.detail),
  }));
});

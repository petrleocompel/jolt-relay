import { inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db";
import { relaySetting } from "#/db/schema";
import { env } from "#/env";
import { DEFAULT_LIMITS } from "#/services/limits";
import type { DailyLimits } from "#/services/limits";

/**
 * Relay-wide settings: an environment variable if the operator set one,
 * otherwise whatever an admin chose at /admin/settings, otherwise a default.
 *
 * The environment wins outright, and the admin page says so: an operator who
 * pins a value in their compose file must not have it quietly changed from a
 * web page. Not cached — these are primary-key lookups, and an admin's
 * change has to reach every instance at once.
 */

export type SettingSource = "env" | "admin" | "default";

export interface ResolvedSetting<T> {
  value: T;
  source: SettingSource;
}

/** The precedence rule on its own: environment, then admin, then default. */
export function resolveSetting<T>(
  fromEnv: T | undefined,
  stored: T | undefined,
  fallback: T,
): ResolvedSetting<T> {
  if (fromEnv !== undefined) return { value: fromEnv, source: "env" };
  if (stored !== undefined) return { value: stored, source: "admin" };
  return { value: fallback, source: "default" };
}

export const SETTING_KEYS = {
  perRegistrationPerDay: "limit_per_registration_per_day",
  perServerPerDay: "limit_per_server_per_day",
  registrationOpen: "server_registration_open",
} as const;

type SettingName = keyof typeof SETTING_KEYS;

const SETTING_SCHEMAS = {
  perRegistrationPerDay: z.int().positive(),
  perServerPerDay: z.int().positive(),
  registrationOpen: z.boolean(),
} satisfies Record<SettingName, z.ZodType>;

const ENV_VALUES: { [TName in SettingName]: () => z.infer<(typeof SETTING_SCHEMAS)[TName]> | undefined } = {
  perRegistrationPerDay: () => env.LIMIT_PER_REGISTRATION_PER_DAY,
  perServerPerDay: () => env.LIMIT_PER_SERVER_PER_DAY,
  registrationOpen: () => env.SERVER_REGISTRATION_OPEN,
};

export const ENV_NAMES: Record<SettingName, string> = {
  perRegistrationPerDay: "LIMIT_PER_REGISTRATION_PER_DAY",
  perServerPerDay: "LIMIT_PER_SERVER_PER_DAY",
  registrationOpen: "SERVER_REGISTRATION_OPEN",
};

export interface RelaySettings {
  perRegistrationPerDay: ResolvedSetting<number>;
  perServerPerDay: ResolvedSetting<number>;
  registrationOpen: ResolvedSetting<boolean>;
}

/** All settings, resolved now. */
export async function relaySettings(): Promise<RelaySettings> {
  const rows = await db
    .select({ key: relaySetting.key, value: relaySetting.value })
    .from(relaySetting)
    .where(inArray(relaySetting.key, Object.values(SETTING_KEYS)));
  const stored = new Map(rows.map((row) => [row.key, row.value]));

  function resolve<TName extends SettingName>(
    name: TName,
    fallback: z.infer<(typeof SETTING_SCHEMAS)[TName]>,
  ): ResolvedSetting<z.infer<(typeof SETTING_SCHEMAS)[TName]>> {
    const raw = stored.get(SETTING_KEYS[name]);
    // A row that does not hold the right type (hand-edited, or written by a
    // future version) counts as unset rather than as whatever it coerces to.
    const parsed = SETTING_SCHEMAS[name].safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      console.warn(`[settings] ignoring invalid ${SETTING_KEYS[name]}`, raw);
    }
    return resolveSetting(
      ENV_VALUES[name](),
      parsed.success ? (parsed.data as z.infer<(typeof SETTING_SCHEMAS)[TName]>) : undefined,
      fallback,
    );
  }

  return {
    perRegistrationPerDay: resolve("perRegistrationPerDay", DEFAULT_LIMITS.perRegistrationPerDay),
    perServerPerDay: resolve("perServerPerDay", DEFAULT_LIMITS.perServerPerDay),
    registrationOpen: resolve("registrationOpen", true),
  };
}

/** The global daily limits, before any per-server override. */
export async function globalLimits(): Promise<DailyLimits> {
  const settings = await relaySettings();
  return {
    perRegistrationPerDay: settings.perRegistrationPerDay.value,
    perServerPerDay: settings.perServerPerDay.value,
  };
}

/** Admin change. Refused while an environment variable pins the value. */
export async function updateSetting<TName extends SettingName>(
  name: TName,
  value: z.infer<(typeof SETTING_SCHEMAS)[TName]>,
  adminId: string,
): Promise<void> {
  if (ENV_VALUES[name]() !== undefined) {
    throw new Error(`Locked by the ${ENV_NAMES[name]} environment variable — change it there.`);
  }
  const parsed = SETTING_SCHEMAS[name].parse(value);
  await db
    .insert(relaySetting)
    .values({ key: SETTING_KEYS[name], value: parsed, updatedBy: adminId })
    .onConflictDoUpdate({
      target: relaySetting.key,
      set: { value: parsed, updatedBy: adminId, updatedAt: sql`now()` },
    });
}

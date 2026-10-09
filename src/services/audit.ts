import { db } from "#/db";
import { adminAuditLog } from "#/db/schema";
import type { User } from "#/db/schema";

/**
 * Records one admin change. Written in the same request as the change, after
 * it succeeded; `detail` holds what changed (old and new values), never a
 * device token.
 */
export async function audit(
  admin: Pick<User, "id" | "email">,
  action: string,
  target: { type: string; id?: string | null },
  detail?: Record<string, unknown>,
): Promise<void> {
  await db.insert(adminAuditLog).values({
    adminId: admin.id,
    adminEmail: admin.email,
    action,
    targetType: target.type,
    targetId: target.id ?? null,
    detail: detail ?? null,
  });
  console.log(`[audit] ${admin.email} ${action} ${target.type}${target.id ? ` ${target.id}` : ""}`);
}

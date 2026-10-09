import { and, eq, sql } from "drizzle-orm";
import { db } from "#/db";
import { appAttestKey, usedChallenge } from "#/db/schema";
import type { AttestationStore } from "#/attestation";

export const postgresAttestationStore: AttestationStore = {
  async spendChallenge(challenge, expiresAt) {
    const rows = await db
      .insert(usedChallenge)
      .values({ challenge, expiresAt })
      .onConflictDoNothing()
      .returning({ challenge: usedChallenge.challenge });
    return rows.length > 0;
  },

  async findAppAttestKey(keyId) {
    const [row] = await db
      .select({
        publicKeyPem: appAttestKey.publicKey,
        signCount: appAttestKey.signCount,
        appId: appAttestKey.appId,
      })
      .from(appAttestKey)
      .where(eq(appAttestKey.keyId, keyId))
      .limit(1);
    return row ?? null;
  },

  async saveAppAttestKey(key) {
    // Re-attesting a key id restarts its counter. A replayed attestation
    // cannot get here: it is bound to a challenge, and those are single-use.
    const values = {
      publicKey: key.publicKeyPem,
      appId: key.appId,
      environment: key.environment,
      signCount: 0,
      lastUsedAt: new Date(),
    };
    await db
      .insert(appAttestKey)
      .values({ keyId: key.keyId, ...values })
      .onConflictDoUpdate({ target: appAttestKey.keyId, set: values });
  },

  async advanceSignCount(keyId, from, to) {
    const rows = await db
      .update(appAttestKey)
      .set({ signCount: to, lastUsedAt: sql`now()` })
      .where(and(eq(appAttestKey.keyId, keyId), eq(appAttestKey.signCount, from)))
      .returning({ keyId: appAttestKey.keyId });
    return rows.length > 0;
  },
};

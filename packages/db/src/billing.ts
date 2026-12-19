/**
 * Plan entitlements (T-508, docs/design/T-508.md sections 3 and 6). The API reads one row per user
 * and nothing else decides what a plan buys. Only the billing sync writes it, under the
 * `billing_sync` system scope (policy entitlements_billing_write); the app role cannot, whatever
 * the code does (TM-BIL-02).
 *
 * `loadEntitlements` runs in the same transaction as the decision it informs. A missing row, or a
 * row from an unreadable catalog, is the free plan: fail closed.
 */
import { eq } from 'drizzle-orm';
import { PLAN_KEYS, freeEntitlements, type Entitlements, type PlanKey } from '@autopilot/core';
import { entitlements } from './schema/platform.js';
import type { Tx } from './tx.js';

function isPlanKey(v: string): v is PlanKey {
  return (PLAN_KEYS as readonly string[]).includes(v);
}

export async function loadEntitlements(tx: Tx, userId: string): Promise<Entitlements> {
  const [row] = await tx.select().from(entitlements).where(eq(entitlements.userId, userId));
  if (row === undefined || !isPlanKey(row.planKey)) return freeEntitlements();
  return {
    planKey: row.planKey,
    catalogVersion: row.catalogVersion,
    source: row.source === 'stripe' ? 'stripe' : 'free_default',
    dailyCap: row.dailyCap,
    weeklyCap: row.weeklyCap,
    voiceMinutesMonth: row.voiceMinutesMonth,
    agentDraftsWeek: row.agentDraftsWeek,
  };
}

/** Upserts the user's entitlements row. Call inside withSystemTx({ scope: 'billing_sync', userId }). */
export async function writeEntitlements(
  tx: Tx,
  userId: string,
  e: Entitlements,
  now: Date = new Date(),
): Promise<{ changed: boolean; previous: PlanKey | null }> {
  const [before] = await tx
    .select({ planKey: entitlements.planKey })
    .from(entitlements)
    .where(eq(entitlements.userId, userId));
  const values = {
    planKey: e.planKey,
    catalogVersion: e.catalogVersion,
    dailyCap: e.dailyCap,
    weeklyCap: e.weeklyCap,
    voiceMinutesMonth: e.voiceMinutesMonth,
    agentDraftsWeek: e.agentDraftsWeek,
    source: e.source,
    computedAt: now,
  };
  await tx
    .insert(entitlements)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: entitlements.userId, set: values });
  const previous = before !== undefined && isPlanKey(before.planKey) ? before.planKey : null;
  return { changed: previous !== e.planKey, previous };
}

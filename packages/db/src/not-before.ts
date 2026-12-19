/**
 * Bulk revocation floors (T-510 CO-8 part 3). A floor is a `feature_flags` row whose
 * `default_value` is a JSON ISO timestamp (or JSON null when cleared):
 *
 * - `sessions.not_before`: every web session whose provider `auth_time` (last active sign-in) is
 *   earlier is invalid, so everyone signed in before the floor must sign in again.
 * - `pairings.not_before`: every extension pairing created earlier is dead (refresh refused, access
 *   tokens issued earlier refused), so every device must pair again.
 *
 * No user row is touched. Only an operator sets a floor, under the `ops_switch` scope, with an
 * `ops.switch` audit row in the same transaction. A malformed stored value throws, so readers
 * fail closed (they keep their last known floor).
 */
import { sql } from 'drizzle-orm';
import { auditEvents } from './schema/index.js';
import type { Tx } from './tx.js';

export const NOT_BEFORE_KEYS = ['sessions.not_before', 'pairings.not_before'] as const;
export type NotBeforeKey = (typeof NOT_BEFORE_KEYS)[number];

export interface NotBeforeFloors {
  readonly sessions: Date | null;
  readonly pairings: Date | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function parseFloor(raw: unknown): Date | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' || !ISO.test(raw)) throw new Error('malformed not-before floor');
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error('malformed not-before floor');
  return d;
}

/** Both floors; null when unset or cleared. Throws on a malformed stored value. */
export async function getNotBeforeFloors(tx: Tx): Promise<NotBeforeFloors> {
  const res = await tx.execute<{ key: string; value: unknown }>(sql`
    SELECT key, default_value AS value FROM feature_flags
     WHERE key IN ('sessions.not_before', 'pairings.not_before')`);
  const byKey = new Map(res.rows.map((r) => [r.key, r.value]));
  return {
    sessions: parseFloor(byKey.get('sessions.not_before')),
    pairings: parseFloor(byKey.get('pairings.not_before')),
  };
}

export interface NotBeforeChange {
  readonly key: NotBeforeKey;
  /** The new floor, or null to clear it. */
  readonly at: Date | null;
  /** `support:<staff uuid>`. */
  readonly actor: string;
  readonly traceId: string;
}

/** Sets or clears a floor and audits it. Run inside `withSystemTx({ scope: 'ops_switch' })`. */
export async function setNotBefore(tx: Tx, change: NotBeforeChange): Promise<void> {
  if (!(NOT_BEFORE_KEYS as readonly string[]).includes(change.key))
    throw new Error('unknown not-before floor');
  if (!/^support:[0-9a-f-]{36}$/.test(change.actor))
    throw new Error('actor must be support:<uuid>');
  if (change.at !== null && Number.isNaN(change.at.getTime()))
    throw new Error('invalid floor time');
  const iso = change.at === null ? null : change.at.toISOString();
  const value = JSON.stringify(iso);
  await tx.execute(sql`
    INSERT INTO feature_flags (key, description, default_value)
    VALUES (${change.key}, 'Bulk revocation floor (T-510 CO-8)', ${value}::jsonb)
    ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`);
  await tx.insert(auditEvents).values({
    userId: null,
    actor: change.actor,
    action: 'ops.switch',
    targetType: 'system_scope',
    targetId: `${change.key}=${iso ?? 'none'}`,
    reason: 'incident',
    traceId: change.traceId,
  });
}

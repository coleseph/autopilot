/**
 * Global incident kill switches (T-510 CO-8, docs/runbooks/incident-response.md). Each switch is
 * a `feature_flags` row whose `default_value` is JSON `true` while it is on. Per-user overrides
 * are never read, so no user can turn a switch off for themselves. Readers fail closed: a read
 * error counts as on. Only an operator turns a switch, through `setGlobalSwitch` under the
 * `ops_switch` scope, and every change writes an audit row.
 */
import { sql } from 'drizzle-orm';
import { auditEvents } from './schema/index.js';
import type { Tx } from './tx.js';

/** The switches that exist. Anything else is refused, so a typo cannot create a dead switch. */
export const GLOBAL_SWITCH_KEYS = [
  /** Every agent: no new run starts, running runs stop at the next step, nothing is approved. */
  'agents.kill.all',
  'agents.kill.follow_up',
  'agents.kill.outreach',
  'agents.kill.content',
  'agents.kill.portfolio',
  /** The Auto lane: nothing is submitted without the user's tap (T-409 reads it at SubmitGate). */
  'auto.kill',
] as const;
export type GlobalSwitchKey = (typeof GLOBAL_SWITCH_KEYS)[number];

export function isGlobalSwitchKey(key: string): key is GlobalSwitchKey {
  return (GLOBAL_SWITCH_KEYS as readonly string[]).includes(key);
}

/** On when any of `keys` is on. Fails closed: a read error throws to the caller, who treats it as on. */
export async function anySwitchOn(tx: Tx, keys: readonly GlobalSwitchKey[]): Promise<boolean> {
  if (keys.length === 0) return false;
  const list = sql.join(
    keys.map((k) => sql`${k}`),
    sql`, `,
  );
  const res = await tx.execute<{ on: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM feature_flags
       WHERE key IN (${list}) AND default_value = 'true'::jsonb
    ) AS on`);
  return res.rows[0]?.on === true;
}

/**
 * The global `auto.kill` switch (T-510 CO-8), read in the caller's transaction. This is the
 * reader behind SubmitGate's `autoKilled` and the T-409 attempt API's `autoKilled(tx)` port. A
 * user override never counts. Callers treat a throw as on.
 */
export function isAutoKilled(tx: Tx): Promise<boolean> {
  return anySwitchOn(tx, ['auto.kill']);
}

export interface SwitchChange {
  readonly key: GlobalSwitchKey;
  readonly on: boolean;
  /** `support:<staff uuid>`: the operator who turned it. */
  readonly actor: string;
  readonly traceId: string;
}

/** Turns a switch on or off and audits it. Run inside `withSystemTx({ scope: 'ops_switch' })`. */
export async function setGlobalSwitch(tx: Tx, change: SwitchChange): Promise<void> {
  if (!isGlobalSwitchKey(change.key)) throw new Error('unknown global switch');
  if (!/^support:[0-9a-f-]{36}$/.test(change.actor))
    throw new Error('actor must be support:<uuid>');
  const value = change.on ? 'true' : 'false';
  await tx.execute(sql`
    INSERT INTO feature_flags (key, description, default_value)
    VALUES (${change.key}, 'Global incident kill switch (T-510 CO-8)', ${value}::jsonb)
    ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`);
  await tx.insert(auditEvents).values({
    userId: null,
    actor: change.actor,
    action: change.key.startsWith('agents.') ? 'agent.kill_switch' : 'ops.switch',
    targetType: 'system_scope',
    targetId: `${change.key}=${change.on ? 'on' : 'off'}`,
    reason: 'incident',
    traceId: change.traceId,
  });
}

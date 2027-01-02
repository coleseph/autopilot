/**
 * A person's saved and hidden job roles (T-962), in the caller's own user transaction (RLS keys every
 * row to the caller). The mark lives on the role id the person acted on; a merged role is followed to
 * its survivor first, so a mark never sits on a closed duplicate.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const ROLE_MARK_KINDS = ['saved', 'hidden'] as const;
export type RoleMarkKind = (typeof ROLE_MARK_KINDS)[number];
/** Marks of each kind a person may hold. */
export const ROLE_MARK_LIMIT = 500;

export type SetMarkResult = 'set' | 'removed' | 'no_such_role' | 'limit';

/**
 * Sets or clears one mark. `no_such_role` when the role id is not a role; `limit` when adding would
 * pass `ROLE_MARK_LIMIT` (a mark already there is never refused). Two calls at once cannot both pass
 * the count: the person's marks are serialised by an advisory lock.
 */
export async function setRoleMark(
  tx: Tx,
  userId: string,
  roleId: string,
  kind: RoleMarkKind,
  on: boolean,
): Promise<{ result: SetMarkResult; roleId: string; changed: boolean }> {
  const role = await tx.execute<{ id: string }>(
    sql`SELECT coalesce(merged_into, id) AS id FROM job_roles WHERE id = ${roleId}`,
  );
  const target = role.rows[0]?.id;
  if (target === undefined) return { result: 'no_such_role', roleId, changed: false };
  if (!on) {
    // Every mark that reads as this role: its own, the role asked for, and any role merged into it.
    const gone = await tx.execute(sql`
      DELETE FROM user_role_marks WHERE user_id = ${userId} AND kind = ${kind}
        AND role_id IN (SELECT id FROM job_roles WHERE id IN (${roleId}, ${target}) OR merged_into = ${target})`);
    return { result: 'removed', roleId: target, changed: (gone.rowCount ?? 0) > 0 };
  }
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`user_role_marks:${userId}`}, 0))`,
  );
  const held = await tx.execute<{ n: string; here: string }>(sql`
    SELECT count(*)::text AS n, count(*) FILTER (WHERE role_id = ${target})::text AS here
    FROM user_role_marks WHERE user_id = ${userId} AND kind = ${kind}`);
  if (Number(held.rows[0]?.here ?? 0) === 0 && Number(held.rows[0]?.n ?? 0) >= ROLE_MARK_LIMIT)
    return { result: 'limit', roleId: target, changed: false };
  const added = await tx.execute(sql`
    INSERT INTO user_role_marks (user_id, role_id, kind) VALUES (${userId}, ${target}, ${kind})
    ON CONFLICT (user_id, role_id, kind) DO NOTHING`);
  return { result: 'set', roleId: target, changed: (added.rowCount ?? 0) > 0 };
}

/** The role ids the person marked, newest first, at most `ROLE_MARK_LIMIT`. */
export async function listRoleMarks(tx: Tx, userId: string, kind: RoleMarkKind): Promise<string[]> {
  const res = await tx.execute<{ role_id: string }>(sql`
    SELECT coalesce(r.merged_into, r.id) AS role_id, max(m.created_at) AS at
    FROM user_role_marks m JOIN job_roles r ON r.id = m.role_id
    WHERE m.user_id = ${userId} AND m.kind = ${kind}
    GROUP BY 1 ORDER BY at DESC, role_id DESC LIMIT ${ROLE_MARK_LIMIT}`);
  return res.rows.map((r) => r.role_id);
}

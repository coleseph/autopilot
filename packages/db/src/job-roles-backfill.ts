/** The role backfill (T-961 part 1, design section 3). Takes the same per-root locks as dedupe. */
import { sql } from 'drizzle-orm';
import { createRole, jobRoleOf, lockRoots, refreshRole, setTiers } from './job-roles.js';
import type { Tx } from './tx.js';

/**
 * One batch of the role backfill (design section 3): up to `limit` roots that have no role yet get
 * a role, which their copies share, and every posting in those groups gets its tier. It is
 * idempotent and resumable (keyed on `role_id IS NULL`), takes each root's lock, and re-checks
 * under it, so a dedupe pass that placed the group first wins. Returns the roots handled; zero
 * means the backfill is done.
 */
export async function backfillRolesBatch(
  tx: Tx,
  input: { readonly limit: number; readonly traceId: string },
): Promise<number> {
  const roots = await tx.execute<{ id: string }>(sql`
    SELECT id FROM jobs
    WHERE role_id IS NULL AND duplicate_of IS NULL
    ORDER BY id LIMIT ${input.limit}`);
  let handled = 0;
  for (const { id } of roots.rows) {
    await lockRoots(tx, [id]);
    if ((await jobRoleOf(tx, id)) !== null) continue;
    const roleId = await createRole(tx, { jobId: id, traceId: input.traceId, reason: 'backfill' });
    await tx.execute(sql`
      WITH RECURSIVE grp AS (
        SELECT id FROM jobs WHERE id = ${id}
        UNION
        SELECT j.id FROM jobs j JOIN grp ON j.duplicate_of = grp.id
      )
      UPDATE jobs SET role_id = ${roleId}
      WHERE id IN (SELECT id FROM grp) AND role_id IS NULL`);
    await setTiers(tx, roleId);
    await refreshRole(tx, { roleId, reason: 'backfill', traceId: input.traceId });
    handled += 1;
  }
  return handled;
}

/** Jobs that still have no role: the backfill's counter. Zero in every environment ends it (D1). */
export async function countJobsWithoutRole(tx: Tx): Promise<number> {
  const r = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM jobs WHERE role_id IS NULL`,
  );
  return r.rows[0]?.n ?? 0;
}

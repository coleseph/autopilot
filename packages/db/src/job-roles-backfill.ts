/** The role backfill (T-961 part 1, design section 3). Takes the same per-root locks as dedupe. */
import { sql } from 'drizzle-orm';
import { lockRoots } from './job-roles.js';
import { idArray } from './processing-stages.js';
import { createRoles, setRoles } from './role-placement.js';
import { refreshRoles } from './role-refresh.js';
import type { Tx } from './tx.js';

/**
 * One batch of the role backfill (design section 3): up to `limit` roots that have no role yet get
 * a role, which their copies share, and every posting in those groups gets its tier. It is
 * idempotent and resumable (keyed on `role_id IS NULL`), takes the roots' locks, and re-checks
 * under them, so a dedupe pass that placed a group first wins. Returns the roots handled; zero
 * means the backfill is done.
 *
 * T-824: it runs when the dedupe pass has emptied its queue, so what it finds is a posting that has
 * no text yet and so cannot be compared, or one from before roles existed.
 */
export async function backfillRolesBatch(
  tx: Tx,
  input: { readonly limit: number; readonly traceId: string },
): Promise<number> {
  const listed = await tx.execute<{ id: string }>(sql`
    SELECT j.id FROM jobs j
    WHERE j.role_id IS NULL AND j.duplicate_of IS NULL
    ORDER BY j.id LIMIT ${input.limit}`);
  await lockRoots(
    tx,
    listed.rows.map((r) => r.id),
  );
  const free = await tx.execute<{ id: string }>(sql`
    SELECT id FROM jobs
     WHERE id = ANY(${idArray(listed.rows.map((r) => r.id))}) AND role_id IS NULL ORDER BY id`);
  if (free.rows.length === 0) return 0;
  const made = await createRoles(
    tx,
    free.rows.map((r) => r.id),
    { reason: 'backfill', traceId: input.traceId },
  );
  const members = await tx.execute<{ id: string; root: string }>(sql`
    WITH RECURSIVE grp AS (
      SELECT id, id AS root FROM jobs WHERE id = ANY(${idArray([...made.keys()])})
      UNION
      SELECT j.id, grp.root FROM jobs j JOIN grp ON j.duplicate_of = grp.id
    )
    SELECT grp.id, grp.root FROM grp JOIN jobs j ON j.id = grp.id WHERE j.role_id IS NULL`);
  await setRoles(
    tx,
    new Map(members.rows.map((m) => [m.id, made.get(m.root) as string])),
  );
  await refreshRoles(tx, {
    roleIds: [...made.values()],
    reason: 'backfill',
    traceId: input.traceId,
  });
  return free.rows.length;
}

/** Jobs that still have no role: the backfill's counter. Zero in every environment ends it (D1). */
export async function countJobsWithoutRole(tx: Tx): Promise<number> {
  const r = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM jobs WHERE role_id IS NULL`,
  );
  return r.rows[0]?.n ?? 0;
}

/**
 * Roles (T-961 part 1, docs/design/T-961.md D1 to D3). A role is a copy group with a stable id:
 * search, saved jobs and public URLs use it, never a job id. `jobs.duplicate_of` is untouched and
 * still what matching keys on (T-952); the two are kept in step by one invariant: every job's
 * `role_id` equals its root's `role_id` (tests run it after every dedupe test).
 *
 * Global tables only, under system scope `discovery`. Every path that changes group membership
 * (the dedupe pass, the backfill) first takes the same per-root advisory lock (`lockRoots`), so
 * they never act on a group at the same time (design section 9, condition 8).
 */
import { sql } from 'drizzle-orm';
import { refreshRoleSearch } from './job-search.js';
import { refreshRole } from './role-refresh.js';
import { pgArray, writeRoleEvents } from './role-state.js';
import type { Tx } from './tx.js';

/**
 * Takes the advisory lock of each root, in id order so two callers never wait on each other in a
 * circle. Held to the end of the transaction. The key is the root's id hashed to 64 bits.
 */
export async function lockRoots(tx: Tx, rootIds: readonly string[]): Promise<void> {
  const ids = [...new Set(rootIds)].sort();
  if (ids.length === 0) return;
  // One statement; `unnest` hands the ids out in order, so the locks are taken in order.
  await tx.execute(sql`
    SELECT count(pg_advisory_xact_lock(hashtextextended(id, 961))) FROM unnest(${pgArray(ids)}::text[]) AS id`);
}

/** A new role for `jobId` (and the jobs already pointing at it), with its `created` event. */
export async function createRole(
  tx: Tx,
  input: {
    readonly jobId: string;
    readonly traceId: string;
    readonly reason: string;
    readonly splitFrom?: string | null;
  },
): Promise<string> {
  const r = await tx.execute<{ id: string }>(sql`
    INSERT INTO job_roles (primary_job_id, split_from)
    VALUES (${input.jobId}, ${input.splitFrom ?? null}) RETURNING id`);
  const id = r.rows[0]?.id;
  if (id === undefined) throw new Error('job_roles insert returned no row');
  await writeRoleEvents(tx, [
    {
      roleId: id,
      kind: input.splitFrom === undefined || input.splitFrom === null ? 'created' : 'split',
      otherRoleId: input.splitFrom ?? null,
      otherJobId: input.jobId,
      reason: input.reason,
      traceId: input.traceId,
    },
  ]);
  return id;
}

/**
 * Merges `losers` into `survivor` (D2): every job of a loser moves to the survivor, and each loser
 * stays as a closed row pointing at it, with a `merged` event. Anything that pointed at a loser is
 * re-pointed in the same statement, so a chain never forms.
 */
export async function mergeRoles(
  tx: Tx,
  input: {
    readonly survivor: string;
    readonly losers: readonly string[];
    readonly reason: string;
    readonly traceId: string;
  },
): Promise<void> {
  const losers = [...new Set(input.losers)].filter((l) => l !== input.survivor);
  if (losers.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET role_id = ${input.survivor}
    WHERE role_id = ANY(${pgArray(losers)}::uuid[])`);
  await tx.execute(sql`
    UPDATE job_roles SET merged_into = ${input.survivor}, open = false, updated_at = now()
    WHERE merged_into = ANY(${pgArray(losers)}::uuid[])`);
  await tx.execute(sql`
    UPDATE job_roles SET merged_into = ${input.survivor}, open = false, updated_at = now()
    WHERE id = ANY(${pgArray(losers)}::uuid[])`);
  await writeRoleEvents(
    tx,
    losers.map((loser) => ({
      roleId: loser,
      kind: 'merged',
      otherRoleId: input.survivor,
      reason: input.reason,
      traceId: input.traceId,
    })),
  );
  // A merged-away role leaves search (D4).
  await refreshRoleSearch(tx, losers);
}

/** The role a job is in and whether its copies point at it, for the dedupe pass. */
export async function jobRoleOf(tx: Tx, jobId: string): Promise<string | null> {
  const r = await tx.execute<{ role_id: string | null }>(
    sql`SELECT role_id FROM jobs WHERE id = ${jobId}`,
  );
  return r.rows[0]?.role_id ?? null;
}

/** The surviving role for an id, following `merged_into` at most one hop (D2). */
export async function resolveRole(tx: Tx, roleId: string): Promise<string | null> {
  const r = await tx.execute<{ id: string }>(sql`
    SELECT coalesce(merged_into, id) AS id FROM job_roles WHERE id = ${roleId}`);
  return r.rows[0]?.id ?? null;
}

export interface PlaceInput {
  readonly jobId: string;
  /** What `duplicate_of` was before this pass, and what it is now. */
  readonly previousDuplicateOf: string | null;
  readonly duplicateOf: string | null;
  /** Open peers the pass repointed at this job (it became their root). */
  readonly repointedIds: readonly string[];
  readonly traceId: string;
}

/**
 * Puts a freshly deduped job into its role (D1, D2), under the roots' locks, and refreshes the
 * roles it touched. The cases:
 *  - it became the root of older copies: their roles merge into the oldest one;
 *  - it is a copy of X: it joins X's role (X gets one if it has none); a role it leaves behind
 *    merges into the new one when the job led it, or when it was the role's only job;
 *  - it is on its own: a job that was a copy and now stands alone splits into a new role, and a
 *    job without a role gets one.
 */
export async function placeJobInRole(tx: Tx, input: PlaceInput): Promise<string> {
  const { jobId, duplicateOf, repointedIds, traceId } = input;
  await lockRoots(tx, [jobId, ...(duplicateOf === null ? [] : [duplicateOf]), ...repointedIds]);
  const own = await jobRoleOf(tx, jobId);
  const reason = 'dedupe';

  if (repointedIds.length > 0) {
    const peers = await tx.execute<{ role_id: string | null }>(
      sql`SELECT DISTINCT role_id FROM jobs WHERE id = ANY(${pgArray(repointedIds)}::uuid[])`,
    );
    const roles = [...peers.rows.map((r) => r.role_id), own].filter((r): r is string => r !== null);
    const survivor = await oldestRole(tx, roles);
    const target = survivor ?? (await createRole(tx, { jobId, traceId, reason }));
    await tx.execute(sql`
      UPDATE jobs SET role_id = ${target}
      WHERE id = ANY(${pgArray([jobId, ...repointedIds])}::uuid[]) AND role_id IS DISTINCT FROM ${target}`);
    await mergeRoles(tx, { survivor: target, losers: roles, reason, traceId });
    await refreshRole(tx, { roleId: target, reason, traceId });
    return target;
  }

  if (duplicateOf !== null) {
    let target = await jobRoleOf(tx, duplicateOf);
    if (target === null) {
      target = await createRole(tx, { jobId: duplicateOf, traceId, reason });
      await tx.execute(sql`UPDATE jobs SET role_id = ${target} WHERE id = ${duplicateOf}`);
    }
    if (own === target) {
      // Nothing moved, but the pass may have changed what the copy shows (its ghost score).
      await refreshRole(tx, { roleId: target, reason, traceId });
      return target;
    }
    await tx.execute(sql`UPDATE jobs SET role_id = ${target} WHERE id = ${jobId}`);
    if (own !== null) {
      const left = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM jobs WHERE role_id = ${own}`,
      );
      const empty = (left.rows[0]?.n ?? 0) === 0;
      if (input.previousDuplicateOf === null || empty) {
        // The job led its role, or it was the only one in it: the old role joins the new one.
        await mergeRoles(tx, { survivor: target, losers: [own], reason, traceId });
      } else {
        await refreshRole(tx, { roleId: own, reason, traceId });
      }
    }
    await refreshRole(tx, { roleId: target, reason, traceId });
    return target;
  }

  if (own !== null && input.previousDuplicateOf !== null) {
    // A copy that no longer matches anything leaves its group; its saves stay on the old role.
    const created = await createRole(tx, { jobId, traceId, reason, splitFrom: own });
    await tx.execute(sql`UPDATE jobs SET role_id = ${created} WHERE id = ${jobId}`);
    await refreshRole(tx, { roleId: own, reason, traceId });
    await refreshRole(tx, { roleId: created, reason, traceId });
    return created;
  }
  if (own !== null) {
    await refreshRole(tx, { roleId: own, reason, traceId });
    return own;
  }
  const created = await createRole(tx, { jobId, traceId, reason });
  await tx.execute(sql`UPDATE jobs SET role_id = ${created} WHERE id = ${jobId}`);
  await refreshRole(tx, { roleId: created, reason, traceId });
  return created;
}

/** The role created first (oldest `created_at`, then lower id) among the given ones. */
async function oldestRole(tx: Tx, roleIds: readonly string[]): Promise<string | null> {
  if (roleIds.length === 0) return null;
  const r = await tx.execute<{ id: string }>(sql`
    SELECT id FROM job_roles WHERE id = ANY(${pgArray([...new Set(roleIds)])}::uuid[])
    ORDER BY created_at ASC, id ASC LIMIT 1`);
  return r.rows[0]?.id ?? null;
}

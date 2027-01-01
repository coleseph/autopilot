/**
 * T-824: puts a batch of freshly compared jobs into their roles. The three cases that make up an
 * import (a new role, joining the original's role, staying where it was) are done together in a few
 * statements. Everything that joins or splits existing roles goes one job at a time through
 * `placeJobInRole`, whose rules (T-961 D1, D2) are the only ones for that.
 *
 * The caller holds the locks of every root involved (`lockRoots`) and has already written
 * `duplicate_of`.
 */
import { sql } from 'drizzle-orm';
import { countSearchable } from './crawl-latency.js';
import { jsonRows } from './json-rows.js';
import { placeJobInRole } from './job-roles.js';
import { idArray } from './processing-stages.js';
import { refreshRoles } from './role-refresh.js';
import { writeRoleEvents } from './role-state.js';
import type { Tx } from './tx.js';

export interface Placement {
  readonly jobId: string;
  /** What `duplicate_of` was before this pass, and what it is now. */
  readonly previousDuplicateOf: string | null;
  readonly duplicateOf: string | null;
  /** Open peers the pass repointed at this job (it became their root). */
  readonly repointedIds: readonly string[];
}

/** One new role for each job, with its `created` event. Returns job id to role id. */
export async function createRoles(
  tx: Tx,
  jobIds: readonly string[],
  input: { readonly reason: string; readonly traceId: string },
): Promise<Map<string, string>> {
  if (jobIds.length === 0) return new Map();
  const res = await tx.execute<{ id: string; primary_job_id: string }>(sql`
    INSERT INTO job_roles (primary_job_id) SELECT unnest(${idArray(jobIds)})
    RETURNING id, primary_job_id`);
  await writeRoleEvents(
    tx,
    res.rows.map((r) => ({
      roleId: r.id,
      kind: 'created',
      otherJobId: r.primary_job_id,
      reason: input.reason,
      traceId: input.traceId,
    })),
  );
  return new Map(res.rows.map((r) => [r.primary_job_id, r.id]));
}

/** Writes `role_id` on these jobs. */
export async function setRoles(tx: Tx, roles: ReadonlyMap<string, string>): Promise<void> {
  if (roles.size === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET role_id = x.role_id
      FROM jsonb_to_recordset(${jsonRows(
        [...roles].map(([id, role_id]) => ({ id, role_id })),
      )}::jsonb) AS x(id uuid, role_id uuid)
     WHERE jobs.id = x.id AND jobs.role_id IS DISTINCT FROM x.role_id`);
}

async function rolesOf(tx: Tx, jobIds: readonly string[]): Promise<Map<string, string | null>> {
  const res = await tx.execute<{ id: string; role_id: string | null }>(
    sql`SELECT id, role_id FROM jobs WHERE id = ANY(${idArray(jobIds)})`,
  );
  return new Map(res.rows.map((r) => [r.id, r.role_id]));
}

/** `items` must be in the order the jobs were compared. */
export async function placeJobsInRoles(
  tx: Tx,
  items: readonly Placement[],
  input: { readonly reason: string; readonly traceId: string },
): Promise<void> {
  const involved = [...new Set(items.flatMap((i) => [i.jobId, i.duplicateOf ?? i.jobId]))];
  let roleOf = await rolesOf(tx, involved);
  const roleless = involved.filter((id) => roleOf.get(id) === null);
  let alone: string[] = [];
  let joining: { jobId: string; root: string }[] = [];
  const starting = new Set<string>();
  const touched = new Set<string>();

  const flush = async (): Promise<void> => {
    if (alone.length === 0 && joining.length === 0) return;
    const made = await createRoles(tx, alone, input);
    const roles = new Map(made);
    for (const { jobId, root } of joining) {
      const role = roles.get(root) ?? roleOf.get(root);
      if (typeof role !== 'string') throw new Error('a copy was placed before its original');
      roles.set(jobId, role);
    }
    await setRoles(tx, roles);
    for (const [jobId, role] of roles) {
      roleOf.set(jobId, role);
      touched.add(role);
    }
    alone = [];
    joining = [];
    starting.clear();
  };

  for (const item of items) {
    const own = roleOf.get(item.jobId) ?? null;
    const root = item.duplicateOf;
    const target = root === null ? null : (roleOf.get(root) ?? null);
    const hasTarget = root !== null && (target !== null || starting.has(root));
    if (item.repointedIds.length === 0) {
      if (root === null && own === null) {
        alone.push(item.jobId);
        starting.add(item.jobId);
        continue;
      }
      if (root !== null && own === null && hasTarget) {
        joining.push({ jobId: item.jobId, root });
        starting.add(item.jobId);
        continue;
      }
      const stays =
        root === null ? item.previousDuplicateOf === null : own !== null && own === target;
      if (own !== null && stays) {
        // Nothing moved, but what the posting shows may have changed (its text, its ghost score).
        touched.add(own);
        continue;
      }
    }
    await flush();
    touched.add(await placeJobInRole(tx, { ...item, traceId: input.traceId }));
    roleOf = await rolesOf(tx, involved);
  }
  await flush();
  await finish(tx, { touched, roleless, ...input });
}

/** Refresh the roles a pass touched. T-828 D4: the commit in which a job first has its role ends its first-seen-to-searchable time. */
async function finish(
  tx: Tx,
  a: { touched: ReadonlySet<string>; roleless: readonly string[]; reason: string; traceId: string },
): Promise<void> {
  await refreshRoles(tx, { roleIds: [...a.touched], reason: a.reason, traceId: a.traceId });
  const born = await rolesOf(tx, a.roleless);
  await countSearchable(
    tx,
    [...born].filter(([, role]) => role !== null).map(([id]) => id),
  );
}

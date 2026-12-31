/**
 * Brings roles up to date with their postings (T-961 D3, D4): tiers, primary copy, openness and the
 * search row. T-824: any number of roles in a fixed number of statements, because every stored,
 * changed and closed posting ends here. Roles are locked in id order, so two callers never wait on
 * each other in a circle.
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import { refreshRoleSearch, staleSearchRoles } from './job-search.js';
import { idArray } from './processing-stages.js';
import {
  authorityTier,
  chooseRoleState,
  pgArray,
  writeRoleEvents,
  type AuthorityTier,
  type RoleEvent,
} from './role-state.js';
import { lastSeenJ } from './last-seen.js';
import type { Tx } from './tx.js';

export interface RefreshInput {
  readonly roleIds: readonly string[];
  readonly reason: string;
  readonly traceId: string;
}

interface CopyRow extends Record<string, unknown> {
  id: string;
  role_id: string;
  source_tier: string | null;
  closed_at: Date | null;
  last_seen_at: Date | null;
  lane: string | null;
  board_company_id: string | null;
  company_id: string | null;
  confirmed_via: string | null;
  has_board: boolean;
}

/**
 * Recomputes the primary copy and openness of these roles from their copies (D3), writes
 * `primary_changed`, `closed` or `reopened` when something moved, and brings their search rows up to
 * date (D4). Returns how many search rows were written or removed.
 */
export async function refreshRoles(tx: Tx, input: RefreshInput): Promise<number> {
  const roleIds = [...new Set(input.roleIds)].sort();
  if (roleIds.length === 0) return 0;
  await refreshRoleStates(tx, { ...input, roleIds });
  return refreshRoleSearch(tx, roleIds);
}

export async function refreshRole(
  tx: Tx,
  input: { readonly roleId: string; readonly reason: string; readonly traceId: string },
): Promise<void> {
  await refreshRoles(tx, { ...input, roleIds: [input.roleId] });
}

/** Refreshes the roles these postings belong to; a posting with no role yet is left to dedupe. */
export async function refreshRolesOfJobs(
  tx: Tx,
  input: { readonly jobIds: readonly string[]; readonly reason: string; readonly traceId: string },
): Promise<void> {
  if (input.jobIds.length === 0) return;
  const res = await tx.execute<{ role_id: string }>(sql`
    SELECT DISTINCT role_id FROM jobs
    WHERE id = ANY(${idArray(input.jobIds)}) AND role_id IS NOT NULL ORDER BY role_id`);
  await refreshRoles(tx, { ...input, roleIds: res.rows.map((r) => r.role_id) });
}

/**
 * The crawl's call (D4): the roles of the board's postings whose content changed or reopened in this
 * transaction (`content_changed_at = now()`), and of the ones this listing closed.
 */
export async function refreshRolesAfterListing(
  tx: Tx,
  input: {
    readonly boardId: string;
    readonly closedJobIds: readonly string[];
    readonly traceId: string;
  },
): Promise<void> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM jobs WHERE board_id = ${input.boardId} AND content_changed_at = now()`);
  await refreshRolesOfJobs(tx, {
    jobIds: [...res.rows.map((r) => r.id), ...input.closedJobIds],
    reason: 'crawl',
    traceId: input.traceId,
  });
}

/** The safety net (D4): refreshes what a writer missed and reports how many roles were wrong. */
export async function reconcileRoleSearch(
  tx: Tx,
  input: { readonly limit: number; readonly traceId: string },
): Promise<number> {
  return refreshRoles(tx, {
    roleIds: await staleSearchRoles(tx, input.limit),
    reason: 'reconcile',
    traceId: input.traceId,
  });
}

/** The openness and primary copy of these roles, sorted. A merged role is left alone. */
async function refreshRoleStates(tx: Tx, input: RefreshInput): Promise<void> {
  const roles = await tx.execute<{ id: string; open: boolean; primary_job_id: string | null }>(sql`
    SELECT id, open, primary_job_id FROM job_roles
     WHERE id = ANY(${idArray(input.roleIds)}) AND merged_into IS NULL
     ORDER BY id FOR UPDATE`);
  if (roles.rows.length === 0) return;
  const copies = await tieredCopies(
    tx,
    roles.rows.map((r) => r.id),
  );
  const moved: { id: string; primary: string | null; open: boolean }[] = [];
  const events: RoleEvent[] = [];
  for (const role of roles.rows) {
    const next = chooseRoleState(
      (copies.get(role.id) ?? []).map(({ row, tier }) => ({
        id: row.id,
        tier,
        closed: row.closed_at !== null,
        lastSeenMs: row.last_seen_at === null ? 0 : new Date(row.last_seen_at).getTime(),
      })),
    );
    if (next.primaryId === role.primary_job_id && next.open === role.open) continue;
    moved.push({ id: role.id, primary: next.primaryId, open: next.open });
    events.push({
      roleId: role.id,
      kind: next.open === role.open ? 'primary_changed' : next.open ? 'reopened' : 'closed',
      otherJobId: next.primaryId,
      reason: input.reason,
      traceId: input.traceId,
    });
  }
  if (moved.length === 0) return;
  await tx.execute(sql`
    UPDATE job_roles SET primary_job_id = x."primary", open = x.open, updated_at = now()
      FROM jsonb_to_recordset(${jsonRows(moved)}::jsonb) AS x(id uuid, "primary" uuid, open boolean)
     WHERE job_roles.id = x.id`);
  await writeRoleEvents(tx, events);
}

/** The copies of these roles, each with its tier; a tier that is missing or wrong is written. */
async function tieredCopies(
  tx: Tx,
  roleIds: readonly string[],
): Promise<Map<string, { row: CopyRow; tier: AuthorityTier }[]>> {
  const rows = await tx.execute<CopyRow>(sql`
    SELECT j.id, j.role_id, j.source_tier, j.closed_at, ${lastSeenJ} AS last_seen_at, app_crawl_lane(b.ats) AS lane,
           b.company_id AS board_company_id, j.company_id,
           b.confirmed_via, (b.id IS NOT NULL) AS has_board
      FROM jobs j LEFT JOIN company_boards b ON b.id = j.board_id
     WHERE j.role_id = ANY(${idArray(roleIds)}) ORDER BY j.id`);
  const out = new Map<string, { row: CopyRow; tier: AuthorityTier }[]>();
  const ids: string[] = [];
  const tiers: string[] = [];
  for (const row of rows.rows) {
    const tier = authorityTier({
      existing: row.source_tier,
      lane: row.lane,
      boardCompanyId: row.board_company_id,
      companyId: row.company_id,
      boardConfirmed: !row.has_board || row.confirmed_via !== null,
    });
    if (tier !== row.source_tier) {
      ids.push(row.id);
      tiers.push(tier);
    }
    const list = out.get(row.role_id);
    if (list === undefined) out.set(row.role_id, [{ row, tier }]);
    else list.push({ row, tier });
  }
  if (ids.length > 0)
    await tx.execute(sql`
      UPDATE jobs SET source_tier = v.tier
      FROM unnest(${pgArray(ids)}::uuid[], ${pgArray(tiers)}::text[]) AS v(id, tier)
      WHERE jobs.id = v.id`);
  return out;
}

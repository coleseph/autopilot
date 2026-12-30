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
import { uuidArray } from './sql-arrays.js';
import { refreshRoleSearch, staleSearchRoles } from './job-search.js';
import type { Tx } from './tx.js';

/** A Postgres array literal for one bound parameter (a JS array would be spread into a tuple). */
function pgArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')}}`;
}

export type AuthorityTier = 'employer_posted' | 'employer_claimed' | 'company_site' | 'job_board';

/** Highest first. */
export const TIER_ORDER: readonly AuthorityTier[] = [
  'employer_posted',
  'employer_claimed',
  'company_site',
  'job_board',
];
const RANK = new Map(TIER_ORDER.map((t, i) => [t, TIER_ORDER.length - i]));
const rank = (t: AuthorityTier): number => RANK.get(t) ?? 0;

export type RoleEventKind =
  'created' | 'merged' | 'split' | 'primary_changed' | 'closed' | 'reopened';

/**
 * Where a posting came from (D3), derived and never typed in. An employer tier already written by
 * T-967 or T-968 is kept. Otherwise a board of a crawl lane other than `job_board` whose company is
 * the posting's company is the company's own site; anything else is a third party.
 */
export function authorityTier(input: {
  readonly existing: string | null;
  readonly lane: string | null;
  readonly boardCompanyId: string | null;
  readonly companyId: string | null;
}): AuthorityTier {
  if (input.existing === 'employer_posted' || input.existing === 'employer_claimed') {
    return input.existing;
  }
  const own =
    input.lane !== null &&
    input.lane !== 'job_board' &&
    input.boardCompanyId !== null &&
    input.boardCompanyId === input.companyId;
  return own ? 'company_site' : 'job_board';
}

export interface RoleCopy {
  readonly id: string;
  readonly tier: AuthorityTier;
  readonly closed: boolean;
  /** Milliseconds since the epoch; 0 when never seen. */
  readonly lastSeenMs: number;
}

export interface RoleState {
  readonly primaryId: string | null;
  readonly open: boolean;
}

/**
 * The primary copy and whether the role is open (D3). The primary is the open copy with the highest
 * tier, then the one seen most recently, then the lower id. The role is open only while a copy in
 * its top tier (of any copy, open or not) is open, so a stale aggregator copy never keeps a role
 * alive after the employer's own copy closed. With no open copy the best copy overall is kept as
 * primary, so the closed role still has one.
 */
export function chooseRoleState(copies: readonly RoleCopy[]): RoleState {
  if (copies.length === 0) return { primaryId: null, open: false };
  const best = (list: readonly RoleCopy[]): RoleCopy | undefined =>
    [...list].sort(
      (a, b) =>
        rank(b.tier) - rank(a.tier) || b.lastSeenMs - a.lastSeenMs || a.id.localeCompare(b.id),
    )[0];
  const topRank = Math.max(...copies.map((c) => rank(c.tier)));
  const open = copies.some((c) => rank(c.tier) === topRank && !c.closed);
  const openCopies = copies.filter((c) => !c.closed);
  return { primaryId: (best(openCopies) ?? best(copies))?.id ?? null, open };
}

/**
 * Takes the advisory lock of each root, in id order so two callers never wait on each other in a
 * circle. Held to the end of the transaction. The key is the root's id hashed to 64 bits.
 */
export async function lockRoots(tx: Tx, rootIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(rootIds)].sort()) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}::text, 961))`);
  }
}

async function writeEvent(
  tx: Tx,
  e: {
    readonly roleId: string;
    readonly kind: RoleEventKind;
    readonly otherRoleId?: string | null;
    readonly otherJobId?: string | null;
    readonly reason: string;
    readonly traceId: string;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO job_role_events (role_id, kind, other_role_id, other_job_id, reason, trace_id)
    VALUES (${e.roleId}, ${e.kind}, ${e.otherRoleId ?? null}, ${e.otherJobId ?? null},
            ${e.reason}, ${e.traceId})`);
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
  await writeEvent(tx, {
    roleId: id,
    kind: input.splitFrom === undefined || input.splitFrom === null ? 'created' : 'split',
    otherRoleId: input.splitFrom ?? null,
    otherJobId: input.jobId,
    reason: input.reason,
    traceId: input.traceId,
  });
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
  for (const loser of losers) {
    await writeEvent(tx, {
      roleId: loser,
      kind: 'merged',
      otherRoleId: input.survivor,
      reason: input.reason,
      traceId: input.traceId,
    });
  }
  // A merged-away role leaves search (D4).
  await refreshRoleSearch(tx, losers);
}

interface CopyRow extends Record<string, unknown> {
  id: string;
  source_tier: string | null;
  closed_at: Date | null;
  last_seen_at: Date | null;
}

/**
 * Recomputes the role's primary copy and openness from its copies (D3), writes `primary_changed`,
 * `closed` or `reopened` when something moved, and brings the role's search row up to date (D4).
 */
export async function refreshRole(
  tx: Tx,
  input: { readonly roleId: string; readonly reason: string; readonly traceId: string },
): Promise<void> {
  await refreshRoleState(tx, input);
  await refreshRoleSearch(tx, [input.roleId]);
}

/** Refreshes the roles these postings belong to; a posting with no role yet is left to dedupe. */
export async function refreshRolesOfJobs(
  tx: Tx,
  input: { readonly jobIds: readonly string[]; readonly reason: string; readonly traceId: string },
): Promise<void> {
  if (input.jobIds.length === 0) return;
  const res = await tx.execute<{ role_id: string }>(sql`
    SELECT DISTINCT role_id FROM jobs
    WHERE id = ANY(${uuidArray(input.jobIds)}) AND role_id IS NOT NULL ORDER BY role_id`);
  for (const r of res.rows)
    await refreshRole(tx, { roleId: r.role_id, reason: input.reason, traceId: input.traceId });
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
  const stale = await staleSearchRoles(tx, input.limit);
  let fixed = 0;
  // Id order, as the crawl locks roles, so the two cannot deadlock.
  for (const roleId of [...stale].sort()) {
    await refreshRoleState(tx, { roleId, reason: 'reconcile', traceId: input.traceId });
    fixed += await refreshRoleSearch(tx, [roleId]);
  }
  return fixed;
}

/** The openness and primary copy of one role. A merged role is left alone. */
async function refreshRoleState(
  tx: Tx,
  input: { readonly roleId: string; readonly reason: string; readonly traceId: string },
): Promise<void> {
  const role = await tx.execute<{
    open: boolean;
    primary_job_id: string | null;
    merged_into: string | null;
  }>(
    sql`SELECT open, primary_job_id, merged_into FROM job_roles WHERE id = ${input.roleId} FOR UPDATE`,
  );
  const row = role.rows[0];
  if (row === undefined || row.merged_into !== null) return;
  await setTiers(tx, input.roleId);
  const copies = await tx.execute<CopyRow>(
    sql`SELECT id, source_tier, closed_at, last_seen_at FROM jobs WHERE role_id = ${input.roleId}`,
  );
  const next = chooseRoleState(
    copies.rows.map((c) => ({
      id: c.id,
      tier: (c.source_tier as AuthorityTier | null) ?? 'job_board',
      closed: c.closed_at !== null,
      lastSeenMs: c.last_seen_at === null ? 0 : new Date(c.last_seen_at).getTime(),
    })),
  );
  if (next.primaryId === row.primary_job_id && next.open === row.open) return;
  await tx.execute(sql`
    UPDATE job_roles SET primary_job_id = ${next.primaryId}, open = ${next.open}, updated_at = now()
    WHERE id = ${input.roleId}`);
  if (next.open !== row.open) {
    await writeEvent(tx, {
      roleId: input.roleId,
      kind: next.open ? 'reopened' : 'closed',
      otherJobId: next.primaryId,
      reason: input.reason,
      traceId: input.traceId,
    });
  } else {
    await writeEvent(tx, {
      roleId: input.roleId,
      kind: 'primary_changed',
      otherJobId: next.primaryId,
      reason: input.reason,
      traceId: input.traceId,
    });
  }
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

interface BackfillJob extends Record<string, unknown> {
  id: string;
  source_tier: string | null;
  lane: string | null;
  board_company_id: string | null;
  company_id: string | null;
}

/** Writes `source_tier` on every posting of the role that has none, from where it was crawled. */
export async function setTiers(tx: Tx, roleId: string): Promise<void> {
  const rows = await tx.execute<BackfillJob>(sql`
    SELECT j.id, j.source_tier, app_crawl_lane(b.ats) AS lane,
           b.company_id AS board_company_id, j.company_id
    FROM jobs j LEFT JOIN company_boards b ON b.id = j.board_id
    WHERE j.role_id = ${roleId}`);
  const ids: string[] = [];
  const tiers: string[] = [];
  for (const r of rows.rows) {
    const tier = authorityTier({
      existing: r.source_tier,
      lane: r.lane,
      boardCompanyId: r.board_company_id,
      companyId: r.company_id,
    });
    if (tier !== r.source_tier) {
      ids.push(r.id);
      tiers.push(tier);
    }
  }
  if (ids.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET source_tier = v.tier
    FROM unnest(${pgArray(ids)}::uuid[], ${pgArray(tiers)}::text[]) AS v(id, tier)
    WHERE jobs.id = v.id`);
}

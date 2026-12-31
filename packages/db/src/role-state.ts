/**
 * What a role is made of (T-961 D3): where a posting came from, which copy leads, whether the role is
 * open, and its history. Pure rules plus the one writer of `job_role_events`.
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import type { Tx } from './tx.js';

/** A Postgres array literal for one bound parameter (a JS array would be spread into a tuple). */
export function pgArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')}}`;
}

export type AuthorityTier = 'employer_posted' | 'employer_claimed' | 'company_site' | 'job_board';

/** Highest first. */
const TIER_ORDER: readonly AuthorityTier[] = [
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
  /** T-894 D4: a board nobody confirmed is a third party whatever its company is called. */
  readonly boardConfirmed?: boolean;
}): AuthorityTier {
  if (input.existing === 'employer_posted' || input.existing === 'employer_claimed') {
    return input.existing;
  }
  const own =
    input.boardConfirmed !== false &&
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

export interface RoleEvent {
  readonly roleId: string;
  readonly kind: RoleEventKind;
  readonly otherRoleId?: string | null;
  readonly otherJobId?: string | null;
  readonly reason: string;
  readonly traceId: string;
}

export async function writeRoleEvents(tx: Tx, events: readonly RoleEvent[]): Promise<void> {
  if (events.length === 0) return;
  await tx.execute(sql`
    INSERT INTO job_role_events (role_id, kind, other_role_id, other_job_id, reason, trace_id)
    SELECT role_id, kind, other_role_id, other_job_id, reason, trace_id
      FROM jsonb_to_recordset(${jsonRows(
        events.map((e) => ({
          role_id: e.roleId,
          kind: e.kind,
          other_role_id: e.otherRoleId ?? null,
          other_job_id: e.otherJobId ?? null,
          reason: e.reason,
          trace_id: e.traceId,
        })),
      )}::jsonb) AS x(role_id uuid, kind text, other_role_id uuid, other_job_id uuid,
                      reason text, trace_id text)`);
}

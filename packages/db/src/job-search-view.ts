/**
 * What a search result shows (T-961 part 3, docs/design/T-961.md section 4): the role's primary
 * copy plus every place it was posted. Read in the caller's transaction from global tables; text
 * that came from a page (title, company, location) is returned as plain strings and escaped by each
 * consumer (D10).
 */
import { sql } from 'drizzle-orm';
import { linkOnSourceHost } from './job-link-host.js';
import { isStatedPay } from './pay.js';
import { uuidArray } from './sql-arrays.js';
import { lastSeenJ } from './last-seen.js';
import type { Tx } from './tx.js';

// The facet counts (part 4) ride on this barrel line: db/src/index.ts is at the max-lines limit.
export * from './job-search-counts.js';

/** Highest authority first (D3). */
const TIER_ORDER = ['employer_posted', 'employer_claimed', 'company_site', 'job_board'] as const;

export interface RolePostingView {
  readonly tier: (typeof TIER_ORDER)[number];
  readonly sourceName: string | null;
  /** The page of this copy; only an https address is kept, anything else is shown as text. */
  readonly url: string | null;
  readonly lastSeenAt: string | null;
}

export interface RoleView {
  readonly roleId: string;
  readonly title: string;
  readonly company: { readonly id: string; readonly name: string } | null;
  readonly locations: string[];
  readonly remoteType: 'onsite' | 'hybrid' | 'remote' | null;
  readonly seniority: string | null;
  readonly pay: {
    readonly min: number | null;
    readonly max: number | null;
    readonly currency: string | null;
    readonly source: 'ats' | 'text';
    /** T-830: how the posting wrote it; min and max above are yearly, computed when this is not a year. */
    readonly period: 'year' | 'month' | 'hour';
    /** The figures as written, for an hour or a month; null for a yearly figure. */
    readonly original: { readonly min: number; readonly max: number } | null;
  } | null;
  readonly firstListedAt: string;
  readonly sponsorship: 'stated_yes' | 'stated_no' | 'unknown';
  readonly postings: RolePostingView[];
}

const MAX_LOCATIONS = 5;
const MAX_POSTINGS = 20;

const tierRank = (t: string) => {
  const i = (TIER_ORDER as readonly string[]).indexOf(t);
  return i < 0 ? TIER_ORDER.length : i;
};

/** Only https links are kept as links (D10); crawled copies also go through linkOnSourceHost. */
export function httpsOrNull(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

const iso = (v: Date | string | null): string | null =>
  v === null ? null : new Date(v).toISOString();

interface HeadRow extends Record<string, unknown> {
  role_id: string;
  title: string;
  company_id: string | null;
  company: string | null;
  remote_type: string | null;
  seniority: string | null;
  pay_min: number | null;
  pay_max: number | null;
  pay_currency: string | null;
  comp_source: string | null;
  comp_period: string | null;
  pay_orig_min: number | null;
  pay_orig_max: number | null;
  first_listed_at: string;
  sponsorship: string;
}

interface CopyRow extends Record<string, unknown> {
  role_id: string;
  tier: string | null;
  source_name: string | null;
  url: string | null;
  last_seen_at: string | null;
  location: string | null;
  first_seen_at: string | null;
  board_id: string | null;
  board_ats: string | null;
  board_url: string | null;
}

/** https only (D10); a crawled copy's link must also be on its source's host. */
function linkOf(c: CopyRow): string | null {
  if (c.board_id === null) return httpsOrNull(c.url);
  return linkOnSourceHost(c.url, { ats: c.board_ats, url: c.board_url });
}

/** T-830: the period of the pay and, for an hour or a month, the figures as written. */
function payPeriodOf(h: HeadRow): Pick<NonNullable<RoleView['pay']>, 'period' | 'original'> {
  const period = h.comp_period === 'hour' || h.comp_period === 'month' ? h.comp_period : 'year';
  const original =
    period !== 'year' && h.pay_orig_min !== null && h.pay_orig_max !== null
      ? { min: h.pay_orig_min, max: h.pay_orig_max }
      : null;
  return { period, original };
}

function viewOf(h: HeadRow, copies: readonly CopyRow[]): RoleView {
  const own = copies
    .slice()
    .sort(
      (a, b) =>
        tierRank(a.tier ?? '') - tierRank(b.tier ?? '') ||
        (b.last_seen_at ?? '').localeCompare(a.last_seen_at ?? ''),
    );
  const stated = h.pay_min !== null || h.pay_max !== null;
  return {
    roleId: h.role_id,
    title: h.title,
    company: h.company_id === null ? null : { id: h.company_id, name: h.company ?? '' },
    locations: [
      // T-830: one copy's location holds every place it names, joined by `; `.
      ...new Set(own.flatMap((c) => (c.location ?? '').split('; ')).filter((l) => l !== '')),
    ].slice(0, MAX_LOCATIONS),
    remoteType:
      h.remote_type === 'onsite' || h.remote_type === 'hybrid' || h.remote_type === 'remote'
        ? h.remote_type
        : null,
    seniority: h.seniority,
    pay:
<<<<<<< HEAD
      stated && isStatedPay(h.comp_source)
=======
      stated && (h.comp_source === 'ats' || h.comp_source === 'text')
>>>>>>> origin/main
        ? {
            min: h.pay_min,
            max: h.pay_max,
            currency: h.pay_currency,
<<<<<<< HEAD
            // 'ats' on the wire means the pay had its own field, which an employer's own job has too.
            source: h.comp_source === 'text' ? ('text' as const) : ('ats' as const),
=======
            source: h.comp_source,
            ...payPeriodOf(h),
>>>>>>> origin/main
          }
        : null,
    firstListedAt: h.first_listed_at,
    sponsorship:
      h.sponsorship === 'stated_yes' || h.sponsorship === 'stated_no' ? h.sponsorship : 'unknown',
    postings: own.slice(0, MAX_POSTINGS).map((c) => ({
      tier: (TIER_ORDER as readonly string[]).includes(c.tier ?? '')
        ? (c.tier as RolePostingView['tier'])
        : 'job_board',
      sourceName: c.source_name,
      url: linkOf(c),
      lastSeenAt: iso(c.last_seen_at),
    })),
  };
}

/** The views of these roles, for those that are open (have a search row). */
export async function hydrateRoles(
  tx: Tx,
  roleIds: readonly string[],
): Promise<Map<string, RoleView>> {
  const out = new Map<string, RoleView>();
  if (roleIds.length === 0) return out;
  const heads = await tx.execute<HeadRow>(sql`
    SELECT s.role_id, j.title, c.id AS company_id, c.name AS company, s.remote_type, s.seniority,
           s.pay_min_annual::float8 AS pay_min, s.pay_max_annual::float8 AS pay_max, s.pay_currency,
           j.comp_source, j.comp_period, j.pay_orig_min::float8 AS pay_orig_min,
           j.pay_orig_max::float8 AS pay_orig_max,
           to_char(s.first_listed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first_listed_at,
           s.sponsorship
    FROM job_search s
    JOIN jobs j ON j.id = s.primary_job_id
    LEFT JOIN companies c ON c.id = j.company_id
    WHERE s.role_id = ANY(${uuidArray(roleIds)})`);
  const copies = await tx.execute<CopyRow>(sql`
    SELECT j.role_id, j.source_tier AS tier, so.name AS source_name, j.canonical_url AS url,
           ${lastSeenJ}::text AS last_seen_at, j.location, j.first_seen_at::text AS first_seen_at,
           j.board_id, b.ats AS board_ats, b.url AS board_url
    FROM jobs j LEFT JOIN job_sources so ON so.id = j.source_id
    LEFT JOIN company_boards b ON b.id = j.board_id
    WHERE j.role_id = ANY(${uuidArray(roleIds)}) AND j.closed_at IS NULL
      AND (j.board_id IS NULL OR b.confirmed_via IS NOT NULL)`);
  const byRole = new Map<string, CopyRow[]>();
  for (const c of copies.rows) byRole.set(c.role_id, [...(byRole.get(c.role_id) ?? []), c]);
  for (const h of heads.rows) out.set(h.role_id, viewOf(h, byRole.get(h.role_id) ?? []));
  return out;
}

export interface RoleHead {
  /** The id asked for. */
  readonly roleId: string;
  /** The live role it resolves to: itself, or its survivor after a merge (one hop, D2). */
  readonly resolvedRoleId: string;
  readonly open: boolean;
}

/** Follows `merged_into` at most one hop. Null when the role id does not exist. */
export async function roleHead(tx: Tx, roleId: string): Promise<RoleHead | null> {
  const res = await tx.execute<{ open: boolean; merged_into: string | null }>(
    sql`SELECT open, merged_into FROM job_roles WHERE id = ${roleId}`,
  );
  const r = res.rows[0];
  if (r === undefined) return null;
  if (r.merged_into === null) return { roleId, resolvedRoleId: roleId, open: r.open };
  const survivor = await tx.execute<{ open: boolean }>(
    sql`SELECT open FROM job_roles WHERE id = ${r.merged_into}`,
  );
  return { roleId, resolvedRoleId: r.merged_into, open: survivor.rows[0]?.open ?? false };
}

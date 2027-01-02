/**
 * The public projection of a role (T-964 part 1, docs/design/T-964.md D1 to D3): what a signed-out
 * visitor may see, kept by refreshRoleSearch in the same transaction as the search row. One function
 * owns `public_roles` and `public_companies`, so they cannot drift from the search read model.
 *
 * A crawled copy never gets a description here: the column stays NULL unless the primary copy's tier
 * is an employer tier, and the table has a check constraint that says the same. The summary is a
 * fixed template over facts (`publicSummary` in packages/core), never a sentence of the posting.
 */
import { publicSlug, publicSummary } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { chunks } from './batch.js';
import { hydrateRoles, type RoleView } from './job-search-view.js';
import { jsonRows } from './json-rows.js';
import { idArray } from './processing-stages.js';
import type { Tx } from './tx.js';

const EMPLOYER_TIERS: ReadonlySet<string> = new Set(['employer_posted', 'employer_claimed']);
const MAX_SKILLS = 12;
const MAX_SKILL_CHARS = 40;
const MAX_SKILL_WORDS = 4;
const COMPANY_COUNT_CAP = 1_000;
const CHUNK = 200;

/**
 * Skill names for a public page. There is no skill catalogue yet, so only short requirement texts
 * that read as a name are kept (a requirement can be a sentence copied from the description, and
 * that must never reach a public page). Sorted and distinct, at most 12.
 */
export function skillNames(texts: readonly (string | null)[]): string[] {
  const kept = texts
    .map((t) => (t ?? '').replace(/\s+/gu, ' ').trim())
    .filter(
      (t) =>
        t !== '' &&
        t.length <= MAX_SKILL_CHARS &&
        t.split(' ').length <= MAX_SKILL_WORDS &&
        !/[.!?;:]/u.test(t),
    );
  return [...new Set(kept)].sort().slice(0, MAX_SKILLS);
}

interface Extra extends Record<string, unknown> {
  role_id: string;
  tier: string | null;
  description: string | null;
  skills: string[] | null;
  place_ids: string[] | null;
  remote_countries: string[] | null;
  last_seen_at: string | null;
  ghost_score: number | null;
  flagged: boolean;
  taken_down: boolean;
}

/** What the views and the summary need that `hydrateRoles` does not carry. */
async function loadExtras(tx: Tx, roleIds: readonly string[]): Promise<Map<string, Extra>> {
  const res = await tx.execute<Extra>(sql`
    SELECT s.role_id, j.source_tier AS tier, j.description_text AS description,
           (SELECT array_agg(r.text ORDER BY r.text) FROM job_requirements r
             WHERE r.job_id = j.id AND r.kind = 'skill') AS skills,
           s.place_ids::text[] AS place_ids, s.remote_countries, s.last_seen_at::text AS last_seen_at, s.ghost_score,
           start_role_is_hidden(s.role_id) AS flagged,
           EXISTS (SELECT 1 FROM public_takedowns t
                    WHERE t.lifted_at IS NULL
                      AND ((t.subject_kind = 'role' AND t.subject_id = s.role_id)
                        OR (t.subject_kind = 'company' AND t.subject_id = s.company_id))) AS taken_down
      FROM job_search s JOIN jobs j ON j.id = s.primary_job_id
     WHERE s.role_id = ANY(${idArray(roleIds)})`);
  return new Map(res.rows.map((r) => [r.role_id, r]));
}

const iso = (v: string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** The stored row of an open role, as the JSON the insert reads. */
function recordOf(view: RoleView, extra: Extra) {
  // The tier and the description come from the same copy (the search row's main one), so crawled
  // text can never be stored under an employer tier (Security P1).
  const tier = extra.tier ?? 'job_board';
  const employer = EMPLOYER_TIERS.has(tier);
  const pay = view.pay;
  const statedPay =
    pay !== null && pay.currency !== null
      ? { min: pay.min, max: pay.max, currency: pay.currency }
      : null;
  return {
    role_id: view.roleId,
    tier,
    title: view.title,
    company_id: view.company?.id ?? null,
    company_name: view.company?.name ?? null,
    locations: view.locations,
    place_ids: extra.place_ids ?? [],
    remote_type: view.remoteType,
    remote_countries: extra.remote_countries ?? [],
    pay_min: pay?.min ?? null,
    pay_max: pay?.max ?? null,
    pay_currency: pay?.currency ?? null,
    seniority: view.seniority,
    sponsorship: view.sponsorship,
    first_listed_at: view.firstListedAt,
    last_seen_at: iso(extra.last_seen_at),
    skills: skillNames(extra.skills ?? []),
    summary: publicSummary({
      title: view.title,
      company: view.company?.name ?? '',
      places: view.locations,
      remoteType: view.remoteType,
      pay: statedPay,
      firstListedAt: new Date(view.firstListedAt),
    }),
    description: employer ? extra.description : null,
    postings: view.postings,
    ghost_high: (extra.ghost_score ?? 0) >= 0.7,
    flagged: extra.flagged,
    taken_down: extra.taken_down,
  };
}

/**
 * A flag or a takedown committed while a refresh was running would be overwritten by the values the
 * refresh read earlier, so they are read again after the write, in a statement of their own
 * (Security P2). A flag that lands after this statement is set by the flag trigger.
 */
async function settleFlags(tx: Tx, roleIds: readonly string[]): Promise<void> {
  await tx.execute(sql`
    UPDATE public_roles p
       SET flagged = start_role_is_hidden(p.role_id),
           taken_down = EXISTS (SELECT 1 FROM public_takedowns t
                                 WHERE t.lifted_at IS NULL
                                   AND ((t.subject_kind = 'role' AND t.subject_id = p.role_id)
                                     OR (t.subject_kind = 'company' AND t.subject_id = p.company_id)))
     WHERE p.role_id = ANY(${idArray(roleIds)}) AND p.state = 'open'`);
}

async function upsertOpen(tx: Tx, rows: readonly ReturnType<typeof recordOf>[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`
    INSERT INTO public_roles (role_id, state, closed_at, moved_to, tier, primary_job_id, title,
      company_id, company_name, locations, place_ids, remote_type, remote_countries, pay_min,
      pay_max, pay_currency, seniority, sponsorship, first_listed_at, last_seen_at, skills,
      summary, description, postings, ghost_high, flagged, taken_down, refreshed_at)
    SELECT x.role_id, 'open', NULL, NULL, x.tier, NULL, x.title, x.company_id, x.company_name,
           x.locations, x.place_ids, x.remote_type, x.remote_countries, x.pay_min, x.pay_max,
           x.pay_currency, x.seniority, x.sponsorship, x.first_listed_at, x.last_seen_at, x.skills,
           x.summary, x.description, x.postings, x.ghost_high, x.flagged, x.taken_down, now()
      FROM jsonb_to_recordset(${jsonRows(rows)}::jsonb) AS x(
        role_id uuid, tier text, title text, company_id uuid, company_name text,
        locations text[], place_ids uuid[], remote_type text, remote_countries text[],
        pay_min bigint, pay_max bigint, pay_currency text, seniority text, sponsorship text,
        first_listed_at timestamptz, last_seen_at timestamptz, skills text[], summary text,
        description text, postings jsonb, ghost_high boolean, flagged boolean,
        taken_down boolean)
     ORDER BY x.role_id
    ON CONFLICT (role_id) DO UPDATE SET
      state = 'open', closed_at = NULL, moved_to = NULL, tier = EXCLUDED.tier,
      title = EXCLUDED.title, company_id = EXCLUDED.company_id,
      company_name = EXCLUDED.company_name, locations = EXCLUDED.locations,
      place_ids = EXCLUDED.place_ids, remote_type = EXCLUDED.remote_type,
      remote_countries = EXCLUDED.remote_countries, pay_min = EXCLUDED.pay_min,
      pay_max = EXCLUDED.pay_max, pay_currency = EXCLUDED.pay_currency,
      seniority = EXCLUDED.seniority, sponsorship = EXCLUDED.sponsorship,
      first_listed_at = EXCLUDED.first_listed_at, last_seen_at = EXCLUDED.last_seen_at,
      skills = EXCLUDED.skills, summary = EXCLUDED.summary, description = EXCLUDED.description,
      postings = EXCLUDED.postings, ghost_high = EXCLUDED.ghost_high,
      flagged = EXCLUDED.flagged, taken_down = EXCLUDED.taken_down, refreshed_at = now()`);
  await settleFlags(
    tx,
    rows.map((r) => r.role_id),
  );
}

/**
 * Roles that are not (or no longer) open search rows: a merged role points at its survivor, a closed
 * role keeps its page as `closed` (only if it ever had one), and a role that is open but not
 * searchable (its board is unconfirmed) has no public row at all.
 */
async function settleHidden(tx: Tx, roleIds: readonly string[]): Promise<void> {
  if (roleIds.length === 0) return;
  await tx.execute(sql`
    INSERT INTO public_roles (role_id, state, moved_to, refreshed_at)
    SELECT r.id, 'moved', r.merged_into, now() FROM job_roles r
     WHERE r.id = ANY(${idArray(roleIds)}) AND r.merged_into IS NOT NULL
    ON CONFLICT (role_id) DO UPDATE SET state = 'moved', moved_to = EXCLUDED.moved_to,
      closed_at = NULL, refreshed_at = now()`);
  await tx.execute(sql`
    UPDATE public_roles p SET state = 'closed', closed_at = COALESCE(p.closed_at, now()),
           refreshed_at = now()
      FROM job_roles r
     WHERE p.role_id = r.id AND r.id = ANY(${idArray(roleIds)})
       AND NOT r.open AND r.merged_into IS NULL AND p.state = 'open'`);
  await tx.execute(sql`
    DELETE FROM public_roles p USING job_roles r
     WHERE p.role_id = r.id AND r.id = ANY(${idArray(roleIds)})
       AND r.open AND r.merged_into IS NULL AND p.state = 'open'`);
}

/** Brings `public_companies` up to date for these companies: a count of public roles, or no row. */
async function refreshCompanies(tx: Tx, companyIds: readonly string[]): Promise<void> {
  const ids = [...new Set(companyIds)].sort();
  for (const part of chunks(ids, CHUNK)) {
    const res = await tx.execute<{ id: string; name: string; n: number; taken_down: boolean }>(sql`
      SELECT c.id, c.name,
             (SELECT LEAST(count(*), ${COMPANY_COUNT_CAP})::int FROM public_roles p
               WHERE p.company_id = c.id AND p.state = 'open' AND NOT p.flagged
                 AND NOT p.taken_down) AS n,
             EXISTS (SELECT 1 FROM public_takedowns t WHERE t.lifted_at IS NULL
                      AND t.subject_kind = 'company' AND t.subject_id = c.id) AS taken_down
        FROM companies c WHERE c.id = ANY(${idArray(part)})`);
    const keep = res.rows.filter((r) => r.n > 0);
    const drop = part.filter((id) => !keep.some((r) => r.id === id));
    if (drop.length > 0)
      await tx.execute(sql`DELETE FROM public_companies WHERE company_id = ANY(${idArray(drop)})`);
    if (keep.length === 0) continue;
    await tx.execute(sql`
      INSERT INTO public_companies (company_id, name, slug, open_role_count, taken_down, refreshed_at)
      SELECT x.company_id, x.name, x.slug, x.open_role_count, x.taken_down, now()
        FROM jsonb_to_recordset(${jsonRows(
          keep.map((r) => ({
            company_id: r.id,
            name: r.name,
            slug: publicSlug(r.name),
            open_role_count: r.n,
            taken_down: r.taken_down,
          })),
        )}::jsonb) AS x(company_id uuid, name text, slug text, open_role_count integer,
                        taken_down boolean)
       ORDER BY x.company_id
      ON CONFLICT (company_id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug,
        open_role_count = EXCLUDED.open_role_count, taken_down = EXCLUDED.taken_down,
        refreshed_at = now()`);
  }
}

/**
 * Writes the projection of these roles, in the caller's transaction. `live` roles have a search row
 * (refreshRoleSearch wrote it just before); `notLive` roles are closed, merged or not searchable.
 */
export async function writePublicRoles(
  tx: Tx,
  live: readonly string[],
  notLive: readonly string[],
  /** Tests only: runs after the rows are read and before they are written, to race a flag against it. */
  beforeWrite?: () => Promise<void>,
): Promise<void> {
  const before = await tx.execute<{ company_id: string | null }>(sql`
    SELECT DISTINCT company_id FROM public_roles
     WHERE role_id = ANY(${idArray([...live, ...notLive])}) AND company_id IS NOT NULL`);
  const companies = new Set(
    before.rows.flatMap((r) => (r.company_id === null ? [] : [r.company_id])),
  );
  for (const ids of chunks([...live], CHUNK)) {
    const views = await hydrateRoles(tx, ids);
    const extras = await loadExtras(tx, ids);
    const rows = ids.flatMap((id) => {
      const view = views.get(id);
      const extra = extras.get(id);
      return view === undefined || extra === undefined ? [] : [recordOf(view, extra)];
    });
    await beforeWrite?.();
    await upsertOpen(tx, rows);
    for (const r of rows) if (r.company_id !== null) companies.add(r.company_id);
  }
  await settleHidden(tx, notLive);
  await refreshCompanies(tx, [...companies]);
}

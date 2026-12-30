/**
 * The search read model (T-961 part 2, docs/design/T-961.md D4): one `job_search` row per open
 * role. Every path that changes what a role shows goes through `refreshRole` (job-roles.ts), which
 * ends here. A row is rewritten only when its content hash moves; a crawl touch is at most a narrow
 * update. Global tables only, under system scope `discovery`.
 */
import { createHash } from 'node:crypto';
import { sponsorshipStatement, type SponsorshipStatement } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { paySql } from './pay.js';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

const DESCRIPTION_CHARS = 8_000;
const PER_YEAR: Readonly<Record<string, number>> = { year: 1, month: 12, hour: 2080 };

interface CopyRow extends Record<string, unknown> {
  id: string;
  posted_at: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  ghost_score: number | null;
  source_tier: string | null;
  source_key: string | null;
  place_ids: string[] | null;
  countries: string[] | null;
}

interface PrimaryRow extends Record<string, unknown> {
  company_id: string | null;
  company: string | null;
  title: string;
  normalized_title: string | null;
  title_id: string | null;
  synonyms: unknown;
  seniority: string | null;
  description: string | null;
  remote_type: string | null;
  remote_countries: string[] | null;
  comp_min: number | null;
  comp_max: number | null;
  comp_currency: string | null;
  comp_period: string | null;
  comp_source: string | null;
  skills: string[] | null;
  refuses_sponsorship: boolean;
}

export interface SearchRow {
  readonly primaryJobId: string;
  readonly companyId: string | null;
  readonly title: string;
  readonly companyName: string;
  readonly synonyms: string;
  readonly skills: string;
  readonly description: string;
  readonly titleId: string | null;
  readonly seniority: string | null;
  readonly remoteType: string | null;
  readonly remoteCountries: readonly string[];
  readonly payMin: number | null;
  readonly payMax: number | null;
  readonly payCurrency: string | null;
  readonly placeIds: readonly string[];
  readonly countries: readonly string[];
  readonly sourceTiers: readonly string[];
  readonly sourceKeys: readonly string[];
  readonly firstListedAt: string;
  readonly sponsorship: SponsorshipStatement;
  readonly ghostScore: number | null;
}

const distinct = (values: readonly (string | null | undefined)[]): string[] =>
  [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))].sort();

const annual = (v: number | null, period: string | null): number | null =>
  v === null ? null : v * (PER_YEAR[period ?? 'year'] ?? 1);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

const earliest = (values: readonly (string | null)[]): string | null => {
  const times = values.filter((v): v is string => v !== null).map((v) => new Date(v).getTime());
  return times.length === 0 ? null : new Date(Math.min(...times)).toISOString();
};

const latest = (values: readonly (string | null)[]): string | null => {
  const times = values.filter((v): v is string => v !== null).map((v) => new Date(v).getTime());
  return times.length === 0 ? null : new Date(Math.max(...times)).toISOString();
};

/** Only pay the posting stated (never a model guess) is shown and filtered on. */
function statedPay(p: PrimaryRow) {
  const stated = p.comp_source === 'ats' || p.comp_source === 'text';
  return {
    payMin: stated ? annual(p.comp_min, p.comp_period) : null,
    payMax: stated ? annual(p.comp_max, p.comp_period) : null,
    payCurrency: stated ? p.comp_currency : null,
  };
}

export function buildSearchRow(
  primaryJobId: string,
  primary: PrimaryRow,
  copies: readonly CopyRow[],
  now: Date,
): SearchRow {
  const ghosts = copies.map((c) => c.ghost_score).filter((g): g is number => g !== null);
  return {
    primaryJobId,
    companyId: primary.company_id,
    title: primary.title,
    companyName: primary.company ?? '',
    synonyms: [primary.normalized_title ?? '', ...strings(primary.synonyms)].join(' '),
    skills: (primary.skills ?? []).join(' '),
    description: (primary.description ?? '').slice(0, DESCRIPTION_CHARS),
    titleId: primary.title_id,
    seniority: primary.seniority,
    remoteType: primary.remote_type,
    remoteCountries: distinct(primary.remote_countries ?? []),
    ...statedPay(primary),
    placeIds: distinct(copies.flatMap((c) => c.place_ids ?? [])),
    countries: distinct(copies.flatMap((c) => c.countries ?? [])),
    sourceTiers: distinct(copies.map((c) => c.source_tier)),
    sourceKeys: distinct(copies.map((c) => c.source_key)),
    firstListedAt:
      earliest(copies.flatMap((c) => [c.posted_at, c.first_seen_at])) ?? now.toISOString(),
    sponsorship: sponsorshipStatement(primary.description ?? '', primary.refuses_sponsorship),
    ghostScore: ghosts.length === 0 ? null : Math.min(...ghosts),
  };
}

/** Every visible, sort and filter field, and nothing that a crawl touch moves. */
export function searchContentHash(row: SearchRow): string {
  return createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

async function loadRow(tx: Tx, roleId: string, primaryJobId: string) {
  const copies = await tx.execute<CopyRow>(sql`
    SELECT j.id, j.posted_at::text, j.first_seen_at::text, j.last_seen_at::text, j.ghost_score,
           j.source_tier, s.key AS source_key,
           (SELECT array_agg(l.geo_place_id::text) FROM job_locations l
             WHERE l.job_id = j.id AND l.geo_place_id IS NOT NULL) AS place_ids,
           (SELECT array_agg(l.country) FROM job_locations l WHERE l.job_id = j.id) AS countries
    FROM jobs j LEFT JOIN job_sources s ON s.id = j.source_id
    WHERE j.role_id = ${roleId}`);
  const primary = await tx.execute<PrimaryRow>(sql`
    SELECT j.company_id, c.name AS company, j.title, j.normalized_title, j.title_id,
           t.synonyms, j.seniority, j.description_text AS description, j.remote_type,
           (SELECT array_agg(l.country) FROM job_locations l
             WHERE l.job_id = j.id AND l.kind = 'remote') AS remote_countries,
           ${sql.raw(paySql('min', 'j'))} AS comp_min,
           ${sql.raw(paySql('max', 'j'))} AS comp_max, j.comp_currency, j.comp_period, j.comp_source,
           (SELECT array_agg(r.text ORDER BY r.text) FROM job_requirements r
             WHERE r.job_id = j.id AND r.kind = 'skill') AS skills,
           EXISTS (SELECT 1 FROM job_knockouts k
                    WHERE k.job_id = j.id AND k.kind = 'no_sponsorship') AS refuses_sponsorship
    FROM jobs j
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN title_catalog t ON t.id = j.title_id
    WHERE j.id = ${primaryJobId}`);
  return { primary: primary.rows[0], copies: copies.rows };
}

async function writeRow(tx: Tx, roleId: string, row: SearchRow, lastSeen: string | null) {
  const hash = searchContentHash(row);
  const doc = sql`setweight(to_tsvector('english', ${`${row.title} ${row.companyName}`}), 'A')
    || setweight(to_tsvector('english', ${row.synonyms}), 'B')
    || setweight(to_tsvector('english', ${row.skills}), 'C')
    || setweight(to_tsvector('english', ${row.description}), 'D')`;
  const written = await tx.execute(sql`
    INSERT INTO job_search (role_id, primary_job_id, company_id, doc, title_id, seniority,
      remote_type, remote_countries, pay_min_annual, pay_max_annual, pay_currency, place_ids,
      countries, source_tiers, source_keys, first_listed_at, last_seen_at, sponsorship,
      ghost_score, content_hash)
    VALUES (${roleId}, ${row.primaryJobId}, ${row.companyId}, ${doc}, ${row.titleId},
      ${row.seniority}, ${row.remoteType}, ${textArray(row.remoteCountries)}, ${row.payMin},
      ${row.payMax}, ${row.payCurrency}, ${uuidArray(row.placeIds)}, ${textArray(row.countries)},
      ${textArray(row.sourceTiers)}, ${textArray(row.sourceKeys)}, ${row.firstListedAt}, ${lastSeen},
      ${row.sponsorship}, ${row.ghostScore}, ${hash})
    ON CONFLICT (role_id) DO UPDATE SET
      primary_job_id = EXCLUDED.primary_job_id, company_id = EXCLUDED.company_id,
      doc = EXCLUDED.doc, title_id = EXCLUDED.title_id, seniority = EXCLUDED.seniority,
      remote_type = EXCLUDED.remote_type, remote_countries = EXCLUDED.remote_countries,
      pay_min_annual = EXCLUDED.pay_min_annual, pay_max_annual = EXCLUDED.pay_max_annual,
      pay_currency = EXCLUDED.pay_currency, place_ids = EXCLUDED.place_ids,
      countries = EXCLUDED.countries, source_tiers = EXCLUDED.source_tiers,
      source_keys = EXCLUDED.source_keys, first_listed_at = EXCLUDED.first_listed_at,
      last_seen_at = EXCLUDED.last_seen_at, sponsorship = EXCLUDED.sponsorship,
      ghost_score = EXCLUDED.ghost_score, content_hash = EXCLUDED.content_hash, refreshed_at = now()
    WHERE job_search.content_hash <> EXCLUDED.content_hash
    RETURNING role_id`);
  if (written.rows.length > 0) return true;
  // Nothing visible moved: note that it was looked at, without rebuilding the search text.
  await tx.execute(sql`
    UPDATE job_search SET last_seen_at = ${lastSeen}, refreshed_at = now() WHERE role_id = ${roleId}`);
  return false;
}

/**
 * Brings the search rows of these roles up to date, in the caller's transaction, and deletes the
 * rows of roles that are closed or merged away. Returns how many rows were written or deleted.
 */
export async function refreshRoleSearch(
  tx: Tx,
  roleIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  let changed = 0;
  for (const roleId of [...new Set(roleIds)].sort()) {
    const role = await tx.execute<{ primary_job_id: string | null; live: boolean }>(sql`
      SELECT primary_job_id, (open AND merged_into IS NULL) AS live
      FROM job_roles WHERE id = ${roleId}`);
    const r = role.rows[0];
    const loaded =
      r?.live === true && r.primary_job_id !== null
        ? await loadRow(tx, roleId, r.primary_job_id)
        : undefined;
    if (r?.primary_job_id == null || loaded?.primary === undefined) {
      const gone = await tx.execute(
        sql`DELETE FROM job_search WHERE role_id = ${roleId} RETURNING role_id`,
      );
      changed += gone.rows.length;
      continue;
    }
    const row = buildSearchRow(r.primary_job_id, loaded.primary, loaded.copies, now);
    const lastSeen = latest(loaded.copies.map((c) => c.last_seen_at));
    if (await writeRow(tx, roleId, row, lastSeen)) changed += 1;
  }
  return changed;
}

/**
 * The roles the safety net should look at again (D4): an open role with no row, a row whose role is
 * no longer open, or a posting that changed or closed after the row was last refreshed.
 */
export async function staleSearchRoles(tx: Tx, limit: number): Promise<string[]> {
  const res = await tx.execute<{ id: string }>(sql`
    (SELECT r.id FROM job_roles r
      WHERE r.open AND r.merged_into IS NULL AND r.primary_job_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM job_search s WHERE s.role_id = r.id) LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN job_roles r ON r.id = s.role_id
      WHERE NOT r.open OR r.merged_into IS NOT NULL LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN jobs j ON j.role_id = s.role_id
      WHERE j.content_changed_at > s.refreshed_at OR j.closed_at > s.refreshed_at LIMIT ${limit})
    LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

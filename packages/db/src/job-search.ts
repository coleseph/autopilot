/**
 * The search read model (T-961 part 2, docs/design/T-961.md D4): one `job_search` row per open
 * role. Every path that changes what a role shows goes through `refreshRole` (job-roles.ts), which
 * ends here. A row is rewritten only when its content hash moves; a crawl touch is at most a narrow
 * update. Global tables only, under system scope `discovery`.
 */
import { createHash } from 'node:crypto';
import { sponsorshipStatement, type SponsorshipStatement } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { cutText, jsonRows } from './json-rows.js';
import { chunks } from './batch.js';
import { isStatedPay, paySql } from './pay.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import { idArray } from './processing-stages.js';
import { writeStartRoles, type StartRoleInput } from './start-roles.js';
import { lastSeenJ } from './last-seen.js';
import type { Tx } from './tx.js';

const DESCRIPTION_CHARS = 8_000;

/**
 * T-961 (Security's find): a copy is flagged while the automatic scam flag stands and no reviewer has
 * cleared it. The people's report count (`flagged_at`) only queues a posting for review and never
 * removes it from search.
 */
const autoFlagged = (alias: string) => sql`NOT ${notAutoFlagged(alias)}`;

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
  comp_source: string | null;
  skills: string[] | null;
  refuses_sponsorship: boolean;
  early_career_kind: string | null;
  early_career_asked_too_much: boolean | null;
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
  /** What the rules read of the main posting (T-854); both null when it says nothing of the kind. */
  readonly earlyCareerKind: string | null;
  readonly earlyCareerAskedTooMuch: boolean | null;
}

const distinct = (values: readonly (string | null | undefined)[]): string[] =>
  [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))].sort();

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

/**
 * Only pay the posting stated (never a model guess) is shown and filtered on. The stored figures are
 * already yearly (`normalizeComp`); `comp_period` only says how the posting wrote them.
 */
function statedPay(p: PrimaryRow) {
  const stated = isStatedPay(p.comp_source);
  return {
    payMin: stated ? p.comp_min : null,
    payMax: stated ? p.comp_max : null,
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
    description: cutText(primary.description ?? '', DESCRIPTION_CHARS),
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
    earlyCareerKind: primary.early_career_kind,
    earlyCareerAskedTooMuch: primary.early_career_asked_too_much,
  };
}

/** Every visible, sort and filter field, and nothing that a crawl touch moves. */
export function searchContentHash(row: SearchRow): string {
  return createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

/**
 * T-894 D3: a role whose primary posting is on a board nobody confirmed has no search row, for
 * anyone. The person who added the board finds those jobs in their queue.
 */
const primaryOnUnconfirmedBoard = (role: string) =>
  sql`EXISTS (SELECT 1 FROM jobs pj JOIN company_boards pb ON pb.id = pj.board_id
               WHERE pj.id = ${sql.raw(role)}.primary_job_id AND pb.confirmed_via IS NULL)`;

/**
 * T-961: the copy that is the role's main one for search. A flagged copy is never it: when the role's
 * own primary is flagged, the most recently seen open copy that is not flagged takes its place, and a
 * role with no such copy has none (so no search row). A stand-in must be on no board or a confirmed one
 * (T-894): a board that one person added never lends its title and company to everyone.
 */
const mainCopy = (role: string) =>
  sql`(SELECT pj.id FROM jobs pj
         WHERE pj.id = ${sql.raw(role)}.primary_job_id AND NOT ${autoFlagged('pj')}
        UNION ALL
        (SELECT cj.id FROM jobs cj
          WHERE cj.role_id = ${sql.raw(role)}.id AND cj.closed_at IS NULL AND NOT ${autoFlagged('cj')}
            AND (cj.board_id IS NULL OR EXISTS (SELECT 1 FROM company_boards cb
                                                 WHERE cb.id = cj.board_id AND cb.confirmed_via IS NOT NULL))
            AND NOT EXISTS (SELECT 1 FROM jobs pj2 WHERE pj2.id = ${sql.raw(role)}.primary_job_id
                             AND NOT ${autoFlagged('pj2')})
          ORDER BY cj.last_seen_at DESC NULLS LAST, cj.id LIMIT 1)
        LIMIT 1)`;

interface LiveRole {
  readonly roleId: string;
  readonly primaryJobId: string;
}

async function loadCopies(tx: Tx, roleIds: readonly string[]): Promise<Map<string, CopyRow[]>> {
  const res = await tx.execute<CopyRow & { role_id: string }>(sql`
    SELECT j.role_id, j.id, j.posted_at::text, j.first_seen_at::text,
           ${lastSeenJ}::text AS last_seen_at,
           j.ghost_score, j.source_tier, s.key AS source_key,
           (SELECT array_agg(l.geo_place_id::text) FROM job_locations l
             WHERE l.job_id = j.id AND l.geo_place_id IS NOT NULL) AS place_ids,
           (SELECT array_agg(l.country) FROM job_locations l WHERE l.job_id = j.id) AS countries
    FROM jobs j LEFT JOIN job_sources s ON s.id = j.source_id
    LEFT JOIN company_boards b ON b.id = j.board_id
    WHERE j.role_id = ANY(${idArray(roleIds)}) AND NOT ${autoFlagged('j')}`);
  const out = new Map<string, CopyRow[]>();
  for (const row of res.rows) {
    const list = out.get(row.role_id);
    if (list === undefined) out.set(row.role_id, [row]);
    else list.push(row);
  }
  return out;
}

async function loadPrimaries(tx: Tx, jobIds: readonly string[]): Promise<Map<string, PrimaryRow>> {
  const res = await tx.execute<PrimaryRow & { id: string }>(sql`
    SELECT j.id, j.company_id, c.name AS company, j.title, j.normalized_title, j.title_id,
           t.synonyms, j.seniority, j.description_text AS description, j.remote_type,
           (SELECT array_agg(l.country) FROM job_locations l
             WHERE l.job_id = j.id AND l.kind = 'remote') AS remote_countries,
           ${sql.raw(paySql('min', 'j'))} AS comp_min,
           ${sql.raw(paySql('max', 'j'))} AS comp_max, j.comp_currency, j.comp_source,
           (SELECT array_agg(r.text ORDER BY r.text) FROM job_requirements r
             WHERE r.job_id = j.id AND r.kind = 'skill') AS skills,
           EXISTS (SELECT 1 FROM job_knockouts k
                    WHERE k.job_id = j.id AND k.kind = 'no_sponsorship') AS refuses_sponsorship,
           j.early_career_kind, j.early_career_asked_too_much
    FROM jobs j
    LEFT JOIN companies c ON c.id = j.company_id
    LEFT JOIN title_catalog t ON t.id = j.title_id
    WHERE j.id = ANY(${idArray(jobIds)})`);
  return new Map(res.rows.map((r) => [r.id, r]));
}

interface PendingRow {
  readonly roleId: string;
  readonly row: SearchRow;
  readonly hash: string;
  readonly lastSeen: string | null;
}

/** Writes the rows whose content moved; the others are only marked as looked at. */
async function writeRows(tx: Tx, rows: readonly PendingRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  const have = await tx.execute<{ role_id: string; content_hash: string }>(sql`
    SELECT role_id, content_hash FROM job_search
     WHERE role_id = ANY(${idArray(rows.map((r) => r.roleId))})`);
  const hashes = new Map(have.rows.map((r) => [r.role_id, r.content_hash]));
  const same = rows.filter((r) => hashes.get(r.roleId) === r.hash);
  // Nothing visible moved: note that it was looked at, without rebuilding the search text.
  if (same.length > 0)
    await tx.execute(sql`
      UPDATE job_search SET last_seen_at = x.last_seen, refreshed_at = now()
        FROM jsonb_to_recordset(${jsonRows(
          same.map((r) => ({ role_id: r.roleId, last_seen: r.lastSeen })),
        )}::jsonb) AS x(role_id uuid, last_seen timestamptz)
       WHERE job_search.role_id = x.role_id`);
  const moved = rows.filter((r) => hashes.get(r.roleId) !== r.hash);
  if (moved.length === 0) return 0;
  const written = await tx.execute(sql`
    INSERT INTO job_search (role_id, primary_job_id, company_id, doc, title_id, seniority,
      remote_type, remote_countries, pay_min_annual, pay_max_annual, pay_currency, place_ids,
      countries, source_tiers, source_keys, first_listed_at, last_seen_at, sponsorship,
      ghost_score, early_career_kind, early_career_asked_too_much, content_hash)
    SELECT role_id, primary_job_id, company_id,
           setweight(to_tsvector('english', title || ' ' || company_name), 'A')
             || setweight(to_tsvector('english', synonyms), 'B')
             || setweight(to_tsvector('english', skills), 'C')
             || setweight(to_tsvector('english', description), 'D'),
           title_id, seniority, remote_type, remote_countries, pay_min, pay_max, pay_currency,
           place_ids, countries, source_tiers, source_keys, first_listed_at, last_seen_at,
           sponsorship, ghost_score, early_career_kind, early_career_asked_too_much, content_hash
      FROM jsonb_to_recordset(${jsonRows(moved.map(recordOf))}::jsonb) AS x(
        role_id uuid, primary_job_id uuid, company_id uuid, title text, company_name text,
        synonyms text, skills text, description text, title_id uuid, seniority text,
        remote_type text, remote_countries text[], pay_min double precision,
        pay_max double precision, pay_currency text, place_ids uuid[], countries text[],
        source_tiers text[], source_keys text[], first_listed_at timestamptz,
        last_seen_at timestamptz, sponsorship text, ghost_score double precision,
        early_career_kind text, early_career_asked_too_much boolean, content_hash text)
     ORDER BY role_id
    ON CONFLICT (role_id) DO UPDATE SET
      primary_job_id = EXCLUDED.primary_job_id, company_id = EXCLUDED.company_id,
      doc = EXCLUDED.doc, title_id = EXCLUDED.title_id, seniority = EXCLUDED.seniority,
      remote_type = EXCLUDED.remote_type, remote_countries = EXCLUDED.remote_countries,
      pay_min_annual = EXCLUDED.pay_min_annual, pay_max_annual = EXCLUDED.pay_max_annual,
      pay_currency = EXCLUDED.pay_currency, place_ids = EXCLUDED.place_ids,
      countries = EXCLUDED.countries, source_tiers = EXCLUDED.source_tiers,
      source_keys = EXCLUDED.source_keys, first_listed_at = EXCLUDED.first_listed_at,
      last_seen_at = EXCLUDED.last_seen_at, sponsorship = EXCLUDED.sponsorship,
      ghost_score = EXCLUDED.ghost_score, early_career_kind = EXCLUDED.early_career_kind,
      early_career_asked_too_much = EXCLUDED.early_career_asked_too_much,
      content_hash = EXCLUDED.content_hash, refreshed_at = now()
    WHERE job_search.content_hash <> EXCLUDED.content_hash
    RETURNING role_id`);
  return written.rows.length;
}

function recordOf({ roleId, row, hash, lastSeen }: PendingRow) {
  return {
    role_id: roleId,
    primary_job_id: row.primaryJobId,
    company_id: row.companyId,
    title: row.title,
    company_name: row.companyName,
    synonyms: row.synonyms,
    skills: row.skills,
    description: row.description,
    title_id: row.titleId,
    seniority: row.seniority,
    remote_type: row.remoteType,
    remote_countries: row.remoteCountries,
    pay_min: row.payMin,
    pay_max: row.payMax,
    pay_currency: row.payCurrency,
    place_ids: row.placeIds,
    countries: row.countries,
    source_tiers: row.sourceTiers,
    source_keys: row.sourceKeys,
    first_listed_at: row.firstListedAt,
    last_seen_at: lastSeen,
    sponsorship: row.sponsorship,
    ghost_score: row.ghostScore,
    early_career_kind: row.earlyCareerKind,
    early_career_asked_too_much: row.earlyCareerAskedTooMuch,
    content_hash: hash,
  };
}

/** Rows built and sent together: each carries up to 8,000 characters of posting text. */
const SEARCH_CHUNK = 200;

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
  for (const ids of chunks([...new Set(roleIds)].sort(), SEARCH_CHUNK)) {
    const roles = await tx.execute<{ id: string; primary_job_id: string }>(sql`
      SELECT id, ${mainCopy('job_roles')} AS primary_job_id FROM job_roles
       WHERE id = ANY(${idArray(ids)}) AND open AND merged_into IS NULL
         AND ${mainCopy('job_roles')} IS NOT NULL AND NOT ${primaryOnUnconfirmedBoard('job_roles')}
       ORDER BY id`);
    const live: LiveRole[] = roles.rows.map((r) => ({
      roleId: r.id,
      primaryJobId: r.primary_job_id,
    }));
    const primaries = await loadPrimaries(
      tx,
      live.map((r) => r.primaryJobId),
    );
    const copies = await loadCopies(
      tx,
      live.map((r) => r.roleId),
    );
    const rows: PendingRow[] = [];
    const startInputs: StartRoleInput[] = [];
    for (const { roleId, primaryJobId } of live) {
      const primary = primaries.get(primaryJobId);
      if (primary === undefined) continue;
      const mine = copies.get(roleId) ?? [];
      const row = buildSearchRow(primaryJobId, primary, mine, now);
      const lastSeen = latest(mine.map((c) => c.last_seen_at));
      rows.push({ roleId, row, hash: searchContentHash(row), lastSeen });
      startInputs.push({ roleId, search: row, description: primary.description ?? '' });
    }
    const shown = new Set(rows.map((r) => r.roleId));
    const hidden = ids.filter((id) => !shown.has(id));
    if (hidden.length > 0) {
      const gone = await tx.execute(
        sql`DELETE FROM job_search WHERE role_id = ANY(${idArray(hidden)}) RETURNING role_id`,
      );
      changed += gone.rows.length;
    }
    changed += await writeRows(tx, rows);
    await writeStartRoles(tx, startInputs);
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
        AND NOT ${primaryOnUnconfirmedBoard('r')}
        AND ${mainCopy('r')} IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM job_search s WHERE s.role_id = r.id) LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN job_roles r ON r.id = s.role_id
      WHERE ${primaryOnUnconfirmedBoard('r')} LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN job_roles r ON r.id = s.role_id
      WHERE NOT r.open OR r.merged_into IS NOT NULL LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN jobs j ON j.id = s.primary_job_id
      WHERE ${autoFlagged('j')} LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s
      WHERE NOT EXISTS (SELECT 1 FROM start_roles w WHERE w.role_id = s.role_id) LIMIT ${limit})
    UNION
    (SELECT s.role_id FROM job_search s JOIN jobs j ON j.role_id = s.role_id
      WHERE j.content_changed_at > s.refreshed_at OR j.closed_at > s.refreshed_at LIMIT ${limit})
    LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

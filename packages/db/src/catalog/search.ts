/**
 * Title search (T-201). Candidates come from Postgres pg_trgm (GIN index on
 * title_catalog.normalized); the final order is computed here from the
 * trigram scores, token coverage and how authoritative the source is.
 */
import { sql } from 'drizzle-orm';
import { textArray } from '../sql-arrays.js';
import type { Tx } from '../tx.js';
import { normalizeTitle } from '../seed/titles/normalize.js';
import { parseSeniority } from '../seed/titles/seniority.js';

export interface TitleHit {
  readonly id: string;
  readonly title: string;
  readonly familyId: string;
  readonly familyName: string;
  readonly onetCode: string | null;
  readonly source: string | null;
  readonly attribution: string | null;
  readonly seniority: string | null;
  readonly score: number;
}

type Row = {
  id: string;
  title: string;
  normalized: string;
  family_id: string;
  family_name: string;
  onet_code: string | null;
  // Both columns are nullable in title_catalog (rows added outside the importer may lack them).
  source: string | null;
  attribution: string | null;
  synonyms: unknown;
  sim: number;
  wsim: number;
};

/** Curated titles beat O*NET occupations, which beat alternate and reported spellings. */
const SOURCE_WEIGHT: Readonly<Record<string, number>> = {
  overlay: 0.12,
  'onet-occupation': 0.06,
  'overlay-alias': 0.04,
  'onet-reported': 0.02,
  'onet-alternate': 0,
};

const CANDIDATES = 200;
const MAX_QUERY_LENGTH = 120;

/** Share of query tokens that appear in the title as a whole word or word prefix. */
function coverage(queryTokens: readonly string[], titleTokens: readonly string[]): number {
  if (queryTokens.length === 0) return 0;
  const hit = queryTokens.filter((q) => titleTokens.some((t) => t === q || t.startsWith(q))).length;
  return hit / queryTokens.length;
}

export function scoreTitleRow(query: string, queryTokens: readonly string[], row: Row): number {
  const titleTokens = row.normalized.split(' ');
  const exact = row.normalized === query ? 0.5 : 0;
  // Extra title words the query did not ask for dilute the match.
  const extra = Math.max(0, titleTokens.length - queryTokens.length) * 0.02;
  return (
    exact +
    0.35 * row.sim +
    0.25 * row.wsim +
    0.3 * coverage(queryTokens, titleTokens) +
    (row.source === null ? 0 : (SOURCE_WEIGHT[row.source] ?? 0)) -
    extra
  );
}

const ACRONYM = /^[A-Z][A-Z0-9&]{1,5}$/;

/** Acronym aliases (CTO, SRE) show the canonical title in synonyms[0]; every other row shows its own title. */
function displayTitle(row: Row): string {
  const first = Array.isArray(row.synonyms) ? (row.synonyms as unknown[])[0] : undefined;
  const acronym = row.source === 'overlay-alias' && ACRONYM.test(row.title);
  return acronym && typeof first === 'string' ? first : row.title;
}

/** Orders, dedupes and trims the candidate rows for one normalized query. */
function rankRows(query: string, rows: readonly Row[], limit: number): TitleHit[] {
  const queryTokens = query.split(' ');
  const seen = new Set<string>();
  return rows
    .map((row) => ({ row, score: scoreTitleRow(query, queryTokens, row) }))
    .sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title))
    .filter(({ row }) => {
      const key = `${normalizeTitle(displayTitle(row))}|${row.family_id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(({ row, score }) => ({
      id: row.id,
      title: displayTitle(row),
      familyId: row.family_id,
      familyName: row.family_name,
      onetCode: row.onet_code,
      source: row.source,
      attribution: row.attribution,
      seniority: parseSeniority(displayTitle(row)),
      score: Math.round(score * 1000) / 1000,
    }));
}

const clampLimit = (limit: number | undefined): number => Math.min(Math.max(limit ?? 10, 1), 50);

/** Ranked title matches for free text. Returns [] for an empty or over-long query. */
export async function searchTitles(
  tx: Tx,
  rawQuery: string,
  options: { limit?: number } = {},
): Promise<TitleHit[]> {
  if (rawQuery.length > MAX_QUERY_LENGTH) return [];
  const query = normalizeTitle(rawQuery);
  if (query === '') return [];
  const result = await tx.execute<Row>(sql`
    SELECT c.id, c.title, c.normalized, c.family_id, f.name AS family_name, c.onet_code,
           c.source, c.attribution, c.synonyms,
           similarity(c.normalized, ${query})::float8 AS sim,
           word_similarity(${query}, c.normalized)::float8 AS wsim
      FROM title_catalog c
      JOIN title_families f ON f.id = c.family_id
     WHERE c.normalized % ${query} OR ${query} <% c.normalized
     ORDER BY GREATEST(similarity(c.normalized, ${query}), word_similarity(${query}, c.normalized)) DESC
     LIMIT ${CANDIDATES}`);
  return rankRows(query, result.rows, clampLimit(options.limit));
}

/**
 * T-714 §5: `searchTitles` for many queries in one statement (unnest plus a lateral candidate scan
 * per distinct query, the same candidate scan as `searchTitles`). The result maps each raw query to
 * its hits; an empty or over-long query maps to []. map.int and batch.int tests pin the two equal.
 */
export async function searchTitlesMany(
  tx: Tx,
  rawQueries: readonly string[],
  options: { limit?: number } = {},
): Promise<Map<string, TitleHit[]>> {
  const limit = clampLimit(options.limit);
  const normalized = new Map<string, string>();
  for (const raw of rawQueries) {
    normalized.set(raw, raw.length > MAX_QUERY_LENGTH ? '' : normalizeTitle(raw));
  }
  const distinct = [...new Set([...normalized.values()].filter((q) => q !== ''))];
  const byQuery = new Map<string, Row[]>();
  if (distinct.length > 0) {
    const result = await tx.execute<Row & { query: string }>(sql`
      SELECT q.query, c.*
        FROM unnest(${textArray(distinct)}) AS q(query)
        CROSS JOIN LATERAL (
          SELECT c.id, c.title, c.normalized, c.family_id, f.name AS family_name, c.onet_code,
                 c.source, c.attribution, c.synonyms,
                 similarity(c.normalized, q.query)::float8 AS sim,
                 word_similarity(q.query, c.normalized)::float8 AS wsim
            FROM title_catalog c
            JOIN title_families f ON f.id = c.family_id
           WHERE c.normalized % q.query OR q.query <% c.normalized
           ORDER BY GREATEST(similarity(c.normalized, q.query),
                             word_similarity(q.query, c.normalized)) DESC
           LIMIT ${CANDIDATES}) c`);
    for (const row of result.rows) {
      const list = byQuery.get(row.query);
      if (list === undefined) byQuery.set(row.query, [row]);
      else list.push(row);
    }
  }
  const out = new Map<string, TitleHit[]>();
  for (const [raw, query] of normalized) {
    out.set(raw, query === '' ? [] : rankRows(query, byQuery.get(query) ?? [], limit));
  }
  return out;
}

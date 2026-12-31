/**
 * Dedupe, freshness and ghost-risk queries (T-307). Global tables only (`jobs`, `companies`,
 * `job_locations`); run under system scope `discovery`.
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import { idArray, waitsForRoles } from './processing-stages.js';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export interface FingerprintCandidate {
  id: string;
  company: string;
  companyDomain: string | null;
  normalizedTitle: string;
  rawLocation: string | null;
  description: string;
  canonicalUrl: string | null;
  postedAt: Date | null;
  firstSeenAt: Date | null;
  closedAt: Date | null;
  /** What `duplicate_of` is before this pass runs (T-961: tells a split from a first placement). */
  duplicateOf: string | null;
  locations: Array<{
    city: string | null;
    region: string | null;
    country: string | null;
    kind: string;
  }>;
}

/**
 * T-824: the named jobs that still wait for their role, oldest first, with their places. The rows
 * are locked for the transaction and one that another worker holds is left out. The caller holds the
 * company's lock (`tryCompanyLocks`).
 */
export async function lockForRoles(
  tx: Tx,
  ids: readonly string[],
): Promise<FingerprintCandidate[]> {
  const jobs = await tx.execute<{
    id: string;
    company: string | null;
    domain: string | null;
    normalized_title: string;
    location: string | null;
    description_text: string;
    canonical_url: string | null;
    posted_at: string | null;
    first_seen_at: string | null;
    closed_at: string | null;
    duplicate_of: string | null;
  }>(sql`
    SELECT j.id,
           CASE WHEN b.confirmed_via IS NULL AND b.id IS NOT NULL THEN 'board:' || b.id::text
                ELSE c.name END AS company,
           c.domain, j.normalized_title, j.location, j.description_text,
           j.canonical_url, j.posted_at, j.first_seen_at, j.closed_at, j.duplicate_of
      FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
      LEFT JOIN company_boards b ON b.id = j.board_id
     WHERE j.id = ANY(${idArray(ids)}) AND ${waitsForRoles('j')}
     ORDER BY j.first_seen_at, j.id FOR UPDATE OF j SKIP LOCKED`);
  const places = await tx.execute<{
    job_id: string;
    city: string | null;
    region: string | null;
    country: string | null;
    kind: string;
  }>(sql`
    SELECT job_id, city, region, country, kind FROM job_locations
     WHERE job_id = ANY(${idArray(jobs.rows.map((r) => r.id))})`);
  const by = new Map<string, FingerprintCandidate['locations']>();
  for (const { job_id, ...place } of places.rows) {
    const list = by.get(job_id);
    if (list === undefined) by.set(job_id, [place]);
    else list.push(place);
  }
  return jobs.rows.map((r) => ({
    id: r.id,
    company: r.company ?? '',
    companyDomain: r.domain,
    normalizedTitle: r.normalized_title,
    rawLocation: r.location,
    description: r.description_text,
    canonicalUrl: r.canonical_url,
    postedAt: date(r.posted_at),
    firstSeenAt: date(r.first_seen_at),
    closedAt: date(r.closed_at),
    duplicateOf: r.duplicate_of,
    locations: by.get(r.id) ?? [],
  }));
}

/**
 * Puts the copies of these jobs back in line and returns them. A copy was linked by comparing the
 * two texts, so when its original is read again the link has to be decided again: the original may
 * be a different job now, or a copy itself. The caller holds the company's lock, which covers the
 * copies too. An archived copy (T-827) has no text to compare and keeps its link.
 */
export async function releaseCopies(tx: Tx, originals: readonly string[]): Promise<string[]> {
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET dedupe_fingerprint = NULL
     WHERE duplicate_of = ANY(${idArray(originals)}) AND dedupe_fingerprint IS NOT NULL
       AND description_text IS NOT NULL
    RETURNING id`);
  return r.rows.map((x) => x.id);
}

export interface BlockPeer {
  id: string;
  fingerprint: string;
  firstSeenAt: Date | null;
  closedAt: Date | null;
  duplicateOf: string | null;
  repostCount: number;
}

/**
 * Every fingerprinted job in these blocks (company, title and location), oldest first, by block. A
 * block is 16 hex characters.
 */
export async function findBlockPeers(
  tx: Tx,
  blocks: readonly string[],
): Promise<Map<string, BlockPeer[]>> {
  if (blocks.some((b) => !/^[0-9a-f]{16}$/.test(b))) throw new Error('invalid dedupe block');
  const res = await tx.execute<{
    id: string;
    dedupe_fingerprint: string;
    first_seen_at: string | null;
    closed_at: string | null;
    duplicate_of: string | null;
    repost_count: number;
  }>(sql`
    SELECT id, dedupe_fingerprint, first_seen_at, closed_at, duplicate_of, repost_count
      FROM jobs WHERE left(dedupe_fingerprint, 16) = ANY(${textArray(blocks)})
     ORDER BY first_seen_at, id`);
  const out = new Map<string, BlockPeer[]>();
  for (const r of res.rows) {
    const block = r.dedupe_fingerprint.slice(0, 16);
    const peer: BlockPeer = {
      id: r.id,
      fingerprint: r.dedupe_fingerprint,
      firstSeenAt: date(r.first_seen_at),
      closedAt: date(r.closed_at),
      duplicateOf: r.duplicate_of,
      repostCount: r.repost_count,
    };
    const list = out.get(block);
    if (list === undefined) out.set(block, [peer]);
    else list.push(peer);
  }
  return out;
}

export interface DedupeResult {
  id: string;
  fingerprint: string;
  duplicateOf: string | null;
  repostCount: number;
  ghostScore: number;
  ghostReasons: string[];
}

export async function applyDedupeResults(tx: Tx, results: readonly DedupeResult[]): Promise<void> {
  if (results.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET
      dedupe_fingerprint = r.fingerprint, duplicate_of = r.duplicate_of,
      repost_count = r.repost_count, ghost_score = r.ghost_score, ghost_reasons = r.ghost_reasons,
      -- T-961 D4: the search row's safety net looks at postings whose facts moved.
      content_changed_at = CASE WHEN jobs.duplicate_of IS DISTINCT FROM r.duplicate_of
                                  OR jobs.ghost_score IS DISTINCT FROM r.ghost_score
                                THEN now() ELSE jobs.content_changed_at END
    FROM jsonb_to_recordset(${jsonRows(
      results.map((r) => ({
        id: r.id,
        fingerprint: r.fingerprint,
        duplicate_of: r.duplicateOf,
        repost_count: r.repostCount,
        ghost_score: r.ghostScore,
        ghost_reasons: r.ghostReasons,
      })),
    )}::jsonb) AS r(id uuid, fingerprint text, duplicate_of uuid, repost_count integer,
                    ghost_score double precision, ghost_reasons text[])
    WHERE jobs.id = r.id`);
}

/** Points each job at its new original (an older posting was fingerprinted after newer ones). */
export async function repointDuplicates(tx: Tx, roots: ReadonlyMap<string, string>): Promise<void> {
  const rows = [...roots].filter(([id, root]) => id !== root);
  if (rows.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET duplicate_of = r.root, content_changed_at = now()
      FROM jsonb_to_recordset(${jsonRows(
        rows.map(([id, root]) => ({ id, root })),
      )}::jsonb) AS r(id uuid, root uuid)
     WHERE jobs.id = r.id`);
}

const date = (v: string | Date | null): Date | null => (v === null ? null : new Date(v));

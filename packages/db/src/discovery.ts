/**
 * Discovery repository (T-301): source registry, board claiming for the
 * scheduler, and the minimal job upsert that stores each job with its source's
 * terms flags (AC 3). T-306 extends the upsert with dedupe, content hashing and
 * versions. Call inside withSystemTx(scope 'discovery'); never do network I/O
 * inside that transaction (claim, fetch outside, then record).
 */
import { TermsFlagsSchema, type TermsFlags } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface JobSourceDef {
  readonly key: string;
  readonly name: string;
  readonly terms: TermsFlags;
  readonly licenceNote: string;
}

export type DueBoard = {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly url: string | null;
  readonly etag: string | null;
};

export type BoardCheck =
  | { readonly status: 'ok'; readonly etag: string | null }
  | { readonly status: 'not_modified' }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed' };

export interface DiscoveredJob {
  readonly externalId: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly location?: string | undefined;
  readonly remoteType?: 'onsite' | 'hybrid' | 'remote' | undefined;
  readonly compMin?: number | undefined;
  readonly compMax?: number | undefined;
  readonly compCurrency?: string | undefined;
  readonly descriptionText?: string | undefined;
  readonly postedAt?: Date | undefined;
  readonly termsFlags: TermsFlags;
}

export const BOARD_REFRESH_SECONDS = 3600;
export const BOARD_BACKOFF_MAX_SECONDS = 7 * 24 * 3600;

/** Upserts the registered sources (terms flags validated) and returns key -> id. */
export async function ensureJobSources(
  tx: Tx,
  defs: readonly JobSourceDef[],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const def of defs) {
    const terms = TermsFlagsSchema.parse(def.terms);
    if (terms.source !== def.key) throw new Error(`terms flags of ${def.key} name ${terms.source}`);
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO job_sources (key, name, terms_flags, licence_note)
      VALUES (${def.key}, ${def.name}, ${JSON.stringify(terms)}::jsonb, ${def.licenceNote})
      ON CONFLICT (key) DO UPDATE
        SET name = EXCLUDED.name, terms_flags = EXCLUDED.terms_flags,
            licence_note = EXCLUDED.licence_note
      RETURNING id`);
    const id = r.rows[0]?.id;
    if (id !== undefined) ids.set(def.key, id);
  }
  return ids;
}

/**
 * Claims up to `limit` due boards: never checked, or last checked longer ago than the
 * refresh interval doubled per consecutive failure (capped at a week). Claiming stamps
 * last_checked_at, so concurrent workers skip them (SKIP LOCKED) and a crashed worker's
 * boards come due again after one interval.
 */
export async function claimDueBoards(tx: Tx, limit: number): Promise<DueBoard[]> {
  const r = await tx.execute<DueBoard>(sql`
    UPDATE company_boards SET last_checked_at = now()
    WHERE id IN (
      SELECT id FROM company_boards
      WHERE retired_at IS NULL
        AND (last_checked_at IS NULL OR last_checked_at <= now() - make_interval(secs =>
              least(${BOARD_REFRESH_SECONDS} * power(2, least(failure_count, 16)),
                    ${BOARD_BACKOFF_MAX_SECONDS})))
      ORDER BY last_checked_at ASC NULLS FIRST
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, ats, slug, url, etag`);
  return r.rows;
}

export async function recordBoardCheck(tx: Tx, boardId: string, check: BoardCheck): Promise<void> {
  switch (check.status) {
    case 'ok':
      await tx.execute(sql`UPDATE company_boards
        SET health = 'ok', failure_count = 0, etag = ${check.etag} WHERE id = ${boardId}`);
      return;
    case 'not_modified':
      await tx.execute(sql`UPDATE company_boards
        SET health = 'ok', failure_count = 0 WHERE id = ${boardId}`);
      return;
    case 'unsupported':
      await tx.execute(sql`UPDATE company_boards
        SET health = 'unsupported', failure_count = failure_count + 1 WHERE id = ${boardId}`);
      return;
    case 'failed':
      await tx.execute(sql`UPDATE company_boards
        SET health = 'failing', failure_count = failure_count + 1 WHERE id = ${boardId}`);
      return;
  }
}

/** Inserts or refreshes jobs seen on a board. Every row gets the source's terms flags. */
export async function upsertDiscoveredJobs(
  tx: Tx,
  input: {
    readonly sourceId: string;
    readonly boardId: string;
    readonly jobs: readonly DiscoveredJob[];
  },
): Promise<number> {
  let n = 0;
  for (const job of input.jobs) {
    const terms = TermsFlagsSchema.parse(job.termsFlags);
    await tx.execute(sql`
      INSERT INTO jobs (source_id, board_id, company_id, external_id, canonical_url, title,
                        location, remote_type, comp_min, comp_max, comp_currency,
                        description_text, posted_at, first_seen_at, last_seen_at, terms_flags)
      VALUES (${input.sourceId}, ${input.boardId},
              (SELECT company_id FROM company_boards WHERE id = ${input.boardId}),
              ${job.externalId}, ${job.canonicalUrl}, ${job.title}, ${job.location ?? null},
              ${job.remoteType ?? null}, ${job.compMin ?? null}, ${job.compMax ?? null},
              ${job.compCurrency ?? null}, ${job.descriptionText ?? null},
              ${job.postedAt?.toISOString() ?? null}, now(), now(),
              ${JSON.stringify(terms)}::jsonb)
      ON CONFLICT (source_id, external_id) DO UPDATE SET
        canonical_url = EXCLUDED.canonical_url, title = EXCLUDED.title,
        location = EXCLUDED.location, remote_type = EXCLUDED.remote_type,
        comp_min = EXCLUDED.comp_min, comp_max = EXCLUDED.comp_max,
        comp_currency = EXCLUDED.comp_currency, description_text = EXCLUDED.description_text,
        posted_at = EXCLUDED.posted_at, last_seen_at = now(), closed_at = NULL,
        terms_flags = EXCLUDED.terms_flags`);
    n += 1;
  }
  return n;
}

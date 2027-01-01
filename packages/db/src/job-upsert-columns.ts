/** What the job upsert in discovery.ts writes, and when, kept apart for that file's length. */
import type { EmploymentType } from '@autopilot/contracts';
import { readEmploymentType } from '@autopilot/core';
import { sql, type SQL } from 'drizzle-orm';
import { movesCompany } from './board-owner.js';

type DetailAdds = readonly ('pay' | 'text' | 'form')[];

/** T-830: what the posting states, else what its title says, else nothing; with where it came from. */
export const employmentColumns = (job: {
  readonly employmentType?: EmploymentType | undefined;
  readonly title: string;
}) => {
  const read = readEmploymentType(job.employmentType, job.title);
  return { employment_type: read?.type ?? null, employment_type_source: read?.source ?? null };
};

/**
 * T-826: whether a listed posting (`r`) differs from the job stored for it (`j`). The list entry's
 * hash covers everything the site said; the other columns are compared because our own reading of
 * the same entry can change with a release. Columns the rules step rewrites (pay, work type) are
 * left out: they would differ on every refresh. An entry without a hash cannot be compared. A job
 * that another board owns is written each time: this board's mark does not speak for it.
 */
export const needsWrite = (boardId: string, whole: boolean): SQL => sql`(
  j.board_id IS DISTINCT FROM ${boardId}::uuid OR
  j.closed_at IS NOT NULL OR j.missing_count > 0 OR r.listing_hash IS NULL
  OR (j.listing_hash, j.canonical_url, j.terms_flags)
     IS DISTINCT FROM (r.listing_hash, r.canonical_url, r.terms_flags)
  -- T-830: a type this release reads for the first time is stored although the entry is the same.
  OR (j.employment_type, j.employment_type_source)
     IS DISTINCT FROM (r.employment_type, r.employment_type_source)
  ${whole ? sql`OR j.content_hash IS DISTINCT FROM r.content_hash OR j.enrich_status = 'skipped'` : sql``})`;

/** The same title, place and text as stored, as far as this record carries them. */
const sameContent = (adds: DetailAdds | undefined): SQL =>
  adds === undefined
    ? sql`jobs.content_hash IS NOT DISTINCT FROM EXCLUDED.content_hash`
    : sql`(jobs.title, jobs.location) IS NOT DISTINCT FROM (EXCLUDED.title, EXCLUDED.location)
          ${adds.includes('text') ? sql`` : sql`AND jobs.description_hash IS NOT DISTINCT FROM EXCLUDED.description_hash`}`;

/**
 * The work type the rules read from the text stays when the posting did not change and its list
 * entry states none: nothing would read it again (the rules run once per content hash).
 */
export const keptRemoteType = (adds: DetailAdds | undefined): SQL =>
  sql`CASE WHEN EXCLUDED.remote_type IS NULL AND ${sameContent(adds)}
           THEN jobs.remote_type ELSE EXCLUDED.remote_type END`;

/** T-826: pay as the rules left it (yearly, or read from the text) stays with unchanged content. */
const pay = (column: string): SQL => {
  const c = sql.raw(column);
  return sql`${c} = CASE WHEN jobs.content_hash IS NOT DISTINCT FROM EXCLUDED.content_hash
                         THEN jobs.${c} ELSE EXCLUDED.${c} END`;
};

/** The plain upsert: the record is the whole posting, so the content hash and what hangs on it move. */
export const WHOLE_POSTING = (boardId: string): SQL => sql`
        ${pay('comp_min')}, ${pay('comp_max')}, ${pay('pay_min')}, ${pay('pay_max')},
        ${pay('comp_currency')}, ${pay('comp_period')}, ${pay('pay_orig_min')}, ${pay('pay_orig_max')},
        description_text = EXCLUDED.description_text,
        -- T-821: pay the posting states is marked as such, also where it replaces pay read from the text.
        comp_source = CASE WHEN EXCLUDED.pay_min IS NOT NULL OR EXCLUDED.pay_max IS NOT NULL
                           THEN 'ats' ELSE jobs.comp_source END,
        description_hash = EXCLUDED.description_hash,
        content_hash = EXCLUDED.content_hash,
        -- T-961: only new text or a reopen counts as a change; a crawl touch never moves it.
        content_changed_at = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                                    OR jobs.closed_at IS NOT NULL OR ${movesCompany('jobs', boardId)}
                                  THEN now() ELSE jobs.content_changed_at END,
        dedupe_fingerprint = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                                    OR ${movesCompany('jobs', boardId)}
                                  THEN NULL ELSE jobs.dedupe_fingerprint END,
        version = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                       THEN coalesce(jobs.version, 0) + 1 ELSE coalesce(jobs.version, 1) END,
        enrich_status = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                              OR jobs.enrich_status = 'skipped' THEN 'pending'
                             ELSE jobs.enrich_status END,
        enrich_attempts = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                                OR jobs.enrich_status = 'skipped' THEN 0
                               ELSE jobs.enrich_attempts END`;

/**
 * Pay read out of the posting's text (`comp_source = 'text'`) is no part of what a list states, so a
 * list entry without pay has nothing to say about it. It stays until the detail or the rules that
 * read the new text settle it.
 */
const textPayOnly = sql`jobs.comp_source = 'text'
  AND EXCLUDED.pay_min IS NULL AND EXCLUDED.pay_max IS NULL`;

const listed = (column: string): SQL => {
  const c = sql.raw(column);
  return sql`${c} = CASE WHEN ${textPayOnly} THEN jobs.${c} ELSE EXCLUDED.${c} END`;
};

const listPay = sql`${listed('comp_min')}, ${listed('comp_max')}, ${listed('pay_min')},
  ${listed('pay_max')}, ${listed('comp_currency')}, ${listed('comp_period')},
  ${listed('pay_orig_min')}, ${listed('pay_orig_max')},
  comp_source = CASE WHEN EXCLUDED.pay_min IS NOT NULL OR EXCLUDED.pay_max IS NOT NULL
                     THEN 'ats' ELSE jobs.comp_source END`;

/**
 * T-821 D2, list mode: on a posting already stored, the list step writes only what the list
 * carries. The columns the detail owns are kept, and the content hash, version, fingerprint and
 * enrichment state are left alone: they move once, when the posting's queue row ends
 * (`commitDetailBatch`), over the columns stored then. What the list wrote is searchable at once
 * (T-961 D4): a changed list entry or a reopen marks the change, the same entry again does not.
 */
export function listColumns(adds: DetailAdds, boardId: string) {
  const payColumns = adds.includes('pay') ? sql`pay_min = jobs.pay_min` : listPay;
  const text = adds.includes('text')
    ? sql`description_text = jobs.description_text`
    : sql`description_text = EXCLUDED.description_text,
        description_hash = EXCLUDED.description_hash`;
  return sql`${payColumns}, ${text},
        content_changed_at = CASE WHEN jobs.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                                    OR jobs.closed_at IS NOT NULL OR ${movesCompany('jobs', boardId)}
                                  THEN now() ELSE jobs.content_changed_at END,
        dedupe_fingerprint = CASE WHEN ${movesCompany('jobs', boardId)} THEN NULL
                                  ELSE jobs.dedupe_fingerprint END`;
}

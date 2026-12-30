/** The two SET lists of the job upsert in discovery.ts, kept apart for that file's length. */
import { sql } from 'drizzle-orm';

/** The plain upsert: the record is the whole posting, so the content hash and what hangs on it move. */
export const WHOLE_POSTING = sql`
        comp_min = EXCLUDED.comp_min, comp_max = EXCLUDED.comp_max,
        pay_min = EXCLUDED.pay_min, pay_max = EXCLUDED.pay_max,
        comp_currency = EXCLUDED.comp_currency, description_text = EXCLUDED.description_text,
        -- T-821: pay the posting states is marked as such, also where it replaces pay read from the text.
        comp_source = CASE WHEN EXCLUDED.pay_min IS NOT NULL OR EXCLUDED.pay_max IS NOT NULL
                           THEN 'ats' ELSE jobs.comp_source END,
        description_hash = EXCLUDED.description_hash,
        content_hash = EXCLUDED.content_hash,
        -- T-961: only new text or a reopen counts as a change; a crawl touch never moves it.
        content_changed_at = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
                                    OR jobs.closed_at IS NOT NULL
                                  THEN now() ELSE jobs.content_changed_at END,
        dedupe_fingerprint = CASE WHEN jobs.content_hash IS DISTINCT FROM EXCLUDED.content_hash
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
 * T-821 D2, list mode: on a posting already stored, the list step writes only what the list
 * carries. The columns the detail owns are kept, and the content hash, version, fingerprint and
 * enrichment state are left alone: they move once, when the posting's queue row ends
 * (`commitDetailBatch`), over the columns stored then. What the list wrote is searchable at once
 * (T-961 D4): a changed list entry or a reopen marks the change, the same entry again does not.
 */
export function listColumns(adds: readonly ('pay' | 'text' | 'form')[]) {
  const pay = adds.includes('pay')
    ? sql`pay_min = jobs.pay_min`
    : sql`comp_min = EXCLUDED.comp_min, comp_max = EXCLUDED.comp_max,
        pay_min = EXCLUDED.pay_min, pay_max = EXCLUDED.pay_max,
        comp_source = CASE WHEN EXCLUDED.pay_min IS NOT NULL OR EXCLUDED.pay_max IS NOT NULL
                           THEN 'ats' ELSE jobs.comp_source END,
        comp_currency = EXCLUDED.comp_currency`;
  const text = adds.includes('text')
    ? sql`description_text = jobs.description_text`
    : sql`description_text = EXCLUDED.description_text,
        description_hash = EXCLUDED.description_hash`;
  return sql`${pay}, ${text},
        content_changed_at = CASE WHEN jobs.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                                    OR jobs.closed_at IS NOT NULL
                                  THEN now() ELSE jobs.content_changed_at END`;
}

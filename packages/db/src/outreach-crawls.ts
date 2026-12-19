/**
 * Outreach crawl record (T-604 part 9d). One row per user and company: when the outreach agent
 * last read that company's pages for this user, how many pages and how many candidates (counts
 * only; no page text or contact). `loadProspectRows` flags a company crawled within
 * `OUTREACH_CRAWL_COOLDOWN_MS` and the agent does not crawl it again. Runs in the user's own
 * transaction (RLS). companies is a shared catalogue, not user-owned, so the company id needs no
 * ownership check; the foreign key rejects an unknown one.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** A company crawled for a user within this window is not crawled again for that user. */
export const OUTREACH_CRAWL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export interface OutreachCrawl {
  readonly companyId: string;
  readonly crawledAt: Date;
  /** Requests made, robots.txt included; at least 1 (a crawl that read nothing is not recorded). */
  readonly pagesRead: number;
  readonly found: number;
}

export async function recordOutreachCrawl(
  tx: Tx,
  userId: string,
  crawl: OutreachCrawl,
): Promise<void> {
  const res = await tx.execute(sql`
    INSERT INTO outreach_crawls (user_id, company_id, crawled_at, pages_read, found)
    VALUES (${userId}, ${crawl.companyId}, ${crawl.crawledAt.toISOString()}::timestamptz,
            ${crawl.pagesRead}, ${crawl.found})
    ON CONFLICT (user_id, company_id) DO UPDATE
       SET crawled_at = EXCLUDED.crawled_at, pages_read = EXCLUDED.pages_read,
           found = EXCLUDED.found
    RETURNING id`);
  if (res.rows.length !== 1) throw new Error('outreach crawl was not recorded');
}

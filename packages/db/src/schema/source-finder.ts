/** Domain: discovery, the crawler that finds new job sources (T-971). Classes from docs/security/register. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { pk, TZ } from './columns.js';
import { companyBoards } from './discovery.js';

/**
 * source_candidates (global, T-971 D2). One row per source key a finder proposed; the checker
 * accepts it into `company_boards` or records why not. It holds no user data: a candidate that came
 * from a person's submission carries only `found_by_user`. Retention: kept (the registry's history).
 */
export const sourceCandidates = pgTable(
  'source_candidates',
  {
    id: pk(),
    sourceKey: text('source_key').notNull(), // S0
    url: text('url').notNull(), // S0
    finder: text('finder').notNull(), // S0
    foundAt: timestamp('found_at', TZ).defaultNow().notNull(), // S0
    evidenceUrl: text('evidence_url'), // S0 U
    companyHint: text('company_hint'), // S0 U
    foundByUser: boolean('found_by_user').default(false).notNull(), // S0
    status: text('status').default('proposed').notNull(), // S0
    reason: text('reason'), // S0
    attempts: integer('attempts').default(0).notNull(), // S0
    nextCheckAt: timestamp('next_check_at', TZ).defaultNow(), // S0
    decidedAt: timestamp('decided_at', TZ), // S0
    boardId: uuid('board_id').references(() => companyBoards.id), // S0
    seenCount: integer('seen_count').default(1).notNull(), // S0
    lastSeenAt: timestamp('last_seen_at', TZ).defaultNow().notNull(), // S0
    /** T-971 D4 step 5: the retired or failing board whose employer this accepted board is. */
    movedFromBoardId: uuid('moved_from_board_id').references(() => companyBoards.id), // S0
  },
  (t) => [
    uniqueIndex('source_candidates_source_key_key').on(t.sourceKey),
    index('source_candidates_next_check_idx')
      .on(t.nextCheckAt)
      .where(sql`${t.status} = 'proposed'`),
    index('source_candidates_board_idx').on(t.boardId),
    index('source_candidates_moved_from_idx').on(t.movedFromBoardId),
    check(
      'source_candidates_moved_only_accepted',
      sql`${t.movedFromBoardId} IS NULL OR ${t.status} = 'accepted'`,
    ),
    check(
      'source_candidates_key_shape',
      sql`${t.sourceKey} ~ '^(ats|site):[^[:space:]]+$' AND length(${t.sourceKey}) <= 300`,
    ),
    check(
      'source_candidates_finder_known',
      sql`${t.finder} IN ('common_crawl', 'homepage', 'posting_link', 'user', 'employer', 'directory', 'board_move')`,
    ),
    check(
      'source_candidates_status_known',
      sql`${t.status} IN ('proposed', 'accepted', 'rejected', 'duplicate')`,
    ),
    check(
      'source_candidates_reason_known',
      sql`${t.reason} IS NULL OR ${t.reason} IN ('forbidden_host', 'terms', 'robots_disallowed', 'robots_unreadable', 'not_live', 'no_jobs', 'bot_check', 'unsupported') OR ${t.reason} ~ '^same_jobs_as:[0-9a-f-]{36}$'`,
    ),
    check(
      'source_candidates_accepted_has_board',
      sql`(${t.status} = 'accepted') = (${t.boardId} IS NOT NULL)`,
    ),
    check(
      'source_candidates_lengths',
      sql`length(${t.url}) <= 2048 AND length(${t.evidenceUrl}) <= 2048 AND length(${t.companyHint}) <= 200`,
    ),
    check('source_candidates_counts', sql`${t.attempts} >= 0 AND ${t.seenCount} >= 1`),
  ],
);

/**
 * source_finder_runs (global, T-971 D3). One row per finder run: where it stopped (`cursor`), what
 * it used and why it stopped, so the next run resumes there. Retention: 90 days.
 */
export const sourceFinderRuns = pgTable(
  'source_finder_runs',
  {
    id: pk(),
    finder: text('finder').notNull(), // S0
    cursor: jsonb('cursor'), // S0
    requests: integer('requests').default(0).notNull(), // S0
    bytes: bigint('bytes', { mode: 'number' }).default(0).notNull(), // S0
    startedAt: timestamp('started_at', TZ).defaultNow().notNull(), // S0
    stoppedAt: timestamp('stopped_at', TZ), // S0
    stopReason: text('stop_reason'), // S0
    // Part 2: the run is its own lease; one unfinished run per finder.
    leasedBy: text('leased_by'), // S0
    leaseUntil: timestamp('lease_until', TZ), // S0
  },
  (t) => [
    index('source_finder_runs_finder_idx').on(t.finder, t.startedAt),
    uniqueIndex('source_finder_runs_live_key')
      .on(t.finder)
      .where(sql`${t.stoppedAt} IS NULL`),
    check(
      'source_finder_runs_finder_known',
      sql`${t.finder} IN ('common_crawl', 'homepage', 'posting_link')`,
    ),
    check(
      'source_finder_runs_stop_reason_known',
      sql`${t.stopReason} IS NULL OR ${t.stopReason} IN ('done', 'requests', 'bytes', 'time', 'lease_lost', 'error')`,
    ),
    check(
      'source_finder_runs_stop_shape',
      sql`(${t.stoppedAt} IS NULL) = (${t.stopReason} IS NULL)`,
    ),
    check('source_finder_runs_counts', sql`${t.requests} >= 0 AND ${t.bytes} >= 0`),
  ],
);

/**
 * source_finder_reports (global, T-971 D6): one row a week with the finder's figures. Counts only.
 * Retention: kept (the registry's history).
 */
export const sourceFinderReports = pgTable(
  'source_finder_reports',
  {
    id: pk(), // S0
    weekStart: date('week_start').notNull(), // S0
    figures: jsonb('figures').notNull(), // S0
    createdAt: timestamp('created_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [
    uniqueIndex('source_finder_reports_week_key').on(t.weekStart),
    check('source_finder_reports_figures_object', sql`jsonb_typeof(${t.figures}) = 'object'`),
    check('source_finder_reports_week_is_monday', sql`extract(isodow FROM ${t.weekStart}) = 1`),
  ],
);

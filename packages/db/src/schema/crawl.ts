/** Domain: crawl state (T-950). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  primaryKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { companies, companyBoards, jobs, jobSources } from './discovery.js';
import { users } from './identity.js';

/** crawl_host_holds (global, T-950 §D4). Claims skip every board on a held host. Overwritten, never purged. */
export const crawlHostHolds = pgTable(
  'crawl_host_holds',
  {
    hostKey: text('host_key').primaryKey(), // S0
    until: timestamp('until', TZ).notNull(), // S0
    reason: text('reason').notNull(), // S0
    setBy: text('set_by').notNull(), // S0
    setAt: timestamp('set_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [
    check(
      'crawl_host_holds_reason_known',
      sql`${t.reason} IN ('budget_paused', 'hourly_cap', 'robots_disallowed', 'bot_check')`,
    ),
  ],
);

/** crawl_board_events (global, T-950 §D5). Append-only: one row per pause and resume. Retention: 1 year. */
export const crawlBoardEvents = pgTable(
  'crawl_board_events',
  {
    id: pk(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id), // S0
    kind: text('kind').notNull(), // S0
    reason: text('reason'), // S0
    pauseCount: integer('pause_count').notNull(), // S0
    pausedUntil: timestamp('paused_until', TZ), // S0
    leaseSeq: bigint('lease_seq', { mode: 'number' }), // S0
    traceId: text('trace_id'), // S0
    createdAt: timestamp('created_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [
    check('crawl_board_events_kind_known', sql`${t.kind} IN ('paused', 'resumed')`),
    check(
      'crawl_board_events_trace_id_w3c',
      sql`${t.traceId} IS NULL OR ${t.traceId} ~ '^[0-9a-f]{32}$'`,
    ),
    index('crawl_board_events_board_idx').on(t.boardId, t.createdAt),
  ],
);

/**
 * crawl_board_runs (global, T-828 D2). The crawl ledger: one row per run that learned something,
 * written inside the refresh transaction behind the lease check. Append-only; retention 30 days.
 */
export const crawlBoardRuns = pgTable(
  'crawl_board_runs',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v7()`)
      .notNull(), // S0: the retention job deletes by id
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    leaseSeq: bigint('lease_seq', { mode: 'number' }).notNull(), // S0
    ats: text('ats').notNull(), // S0
    endedAt: timestamp('ended_at', TZ).defaultNow().notNull(), // S0
    traceId: text('trace_id'), // S0
    outcome: text('outcome').notNull(), // S0
    reason: text('reason'), // S0
    listed: integer('listed').default(0).notNull(), // S0
    elsewhere: integer('elsewhere').default(0).notNull(), // S0
    written: integer('written').default(0).notNull(), // S0
    unchanged: integer('unchanged').default(0).notNull(), // S0
    quarantined: integer('quarantined').default(0).notNull(), // S0
    detailsQueued: integer('details_queued').default(0).notNull(), // S0
    markedMissing: integer('marked_missing').default(0).notNull(), // S0
    closed: integer('closed').default(0).notNull(), // S0
    held: boolean('held').default(false).notNull(), // S0
    complete: boolean('complete').default(true).notNull(), // S0
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.leaseSeq] }),
    uniqueIndex('crawl_board_runs_id_key').on(t.id),
    check('crawl_board_runs_outcome_known', sql`${t.outcome} IN ('ok', 'failed', 'paused')`),
    index('crawl_board_runs_ended_idx').on(t.endedAt),
  ],
);

/**
 * crawl_latency_hourly (global, T-828 D4). Per hour, hiring system and kind (searchable, closed): how many
 * finished within the threshold and how many over it. Added to by the role step and the closing step in their
 * own transaction. Retention 90 days.
 */
export const crawlLatencyHourly = pgTable(
  'crawl_latency_hourly',
  {
    hour: timestamp('hour', TZ).notNull(), // S0
    ats: text('ats').notNull(), // S0
    kind: text('kind').notNull(), // S0
    withinN: integer('within_n').default(0).notNull(), // S0
    overN: integer('over_n').default(0).notNull(), // S0
  },
  (t) => [
    primaryKey({ columns: [t.hour, t.ats, t.kind] }),
    check('crawl_latency_hourly_kind_known', sql`${t.kind} IN ('searchable', 'closed')`),
  ],
);

/**
 * crawl_measures (global, T-828 D5). One row per hour and hiring system, written by the `crawl.measures` pass:
 * counts only, never ratios. The hour's row is overwritten until the hour ends. Retention 400 days.
 */
export const crawlMeasures = pgTable(
  'crawl_measures',
  {
    hour: timestamp('hour', TZ).notNull(), // S0
    ats: text('ats').notNull(), // S0
    boardsActive: integer('boards_active').default(0).notNull(), // S0
    boardsNeverRead: integer('boards_never_read').default(0).notNull(), // S0
    boardsFresh: integer('boards_fresh').default(0).notNull(), // S0
    boardsPaused: integer('boards_paused').default(0).notNull(), // S0
    boardsFailing: integer('boards_failing').default(0).notNull(), // S0
    boardsCutOff: integer('boards_cut_off').default(0).notNull(), // S0
    listed: integer('listed').default(0).notNull(), // S0
    elsewhere: integer('elsewhere').default(0).notNull(), // S0
    stored: integer('stored').default(0).notNull(), // S0
    covered: integer('covered').default(0).notNull(), // S0
    leftover: integer('leftover').default(0).notNull(), // S0
    jobsOpen: integer('jobs_open').default(0).notNull(), // S0
    jobsUnconfirmed: integer('jobs_unconfirmed').default(0).notNull(), // S0
    quarantined: integer('quarantined').default(0).notNull(), // S0
    detailsWaiting: integer('details_waiting').default(0).notNull(), // S0
    searchableWithin: integer('searchable_within').default(0).notNull(), // S0
    searchableOver: integer('searchable_over').default(0).notNull(), // S0
    searchableWaiting: integer('searchable_waiting').default(0).notNull(), // S0
    closedWithin: integer('closed_within').default(0).notNull(), // S0
    closedOver: integer('closed_over').default(0).notNull(), // S0
    closedWaiting: integer('closed_waiting').default(0).notNull(), // S0
    listedNowCohort: integer('listed_now_cohort').default(0).notNull(), // S0
    listedThenCohort: integer('listed_then_cohort').default(0).notNull(), // S0
    measuredAt: timestamp('measured_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [primaryKey({ columns: [t.hour, t.ats] })],
);

/**
 * posting_quarantine (global, T-822). One row per posting a board's list names but that could not
 * be read: why (a reason code) and where (a field path of our own schemas). It never holds posting
 * text. A row goes when the posting reads again, leaves a complete listing, or with its board.
 */
export const postingQuarantine = pgTable(
  'posting_quarantine',
  {
    id: pk(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    sourceId: uuid('source_id')
      .notNull()
      .references(() => jobSources.id), // S0
    externalId: text('external_id').notNull(), // S0
    reason: text('reason').notNull(), // S0
    fieldPath: text('field_path').default('').notNull(), // S0
    firstSeenAt: timestamp('first_seen_at', TZ).defaultNow().notNull(), // S0
    lastSeenAt: timestamp('last_seen_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [
    uniqueIndex('posting_quarantine_posting_key').on(t.boardId, t.sourceId, t.externalId),
    index('posting_quarantine_source_idx').on(t.sourceId),
    check(
      'posting_quarantine_reason_known',
      sql`${t.reason} IN ('entry_unreadable', 'normalize_failed', 'record_invalid', 'no_link')`,
    ),
    check(
      'posting_quarantine_external_id_len',
      sql`char_length(${t.externalId}) BETWEEN 1 AND 200`,
    ),
    check('posting_quarantine_field_path_safe', sql`${t.fieldPath} ~ '^[A-Za-z0-9_.-]{0,200}$'`),
  ],
);

/**
 * detail_request_windows (user, T-821 D5). How many postings one person moved to the front of the
 * detail queue since `window_start`; `requestPostingDetails` (queue.ts) is its only writer and
 * starts the count again when the window has passed. One row per person, a count and two times.
 * Retention: 24 hours after its last change, and with the account.
 */
export const detailRequestWindows = pgTable(
  'detail_request_windows',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    windowStart: timestamp('window_start', TZ).notNull(), // S1
    moved: integer('moved').notNull().default(0), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('detail_request_windows_user_key').on(t.userId),
    check('detail_request_windows_moved_ck', sql`${t.moved} >= 0`),
  ],
);

/**
 * posting_detail_queue (global, T-821 D3). One row per posting whose detail (form, pay or text) is
 * waiting to be read, or whose read ended in a final state (`given_up`, `gone`) that readers must
 * still see. A row is deleted when its detail is read, and with its job or its board. `lease_seq`
 * comes from the sequence `posting_detail_lease_seq`, so a number is never issued twice. Holds ids
 * and hashes only, never posting text and no user data.
 */
export const postingDetailQueue = pgTable(
  'posting_detail_queue',
  {
    jobId: uuid('job_id')
      .primaryKey()
      .references(() => jobs.id, { onDelete: 'cascade' }), // S0
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    crawlLane: text('crawl_lane').notNull(), // S0
    hostKey: text('host_key').notNull(), // S0
    detailRef: jsonb('detail_ref').notNull(), // S0
    listingHash: text('listing_hash').notNull(), // S0
    reason: text('reason').notNull(), // S0
    state: text('state').default('waiting').notNull(), // S0
    priority: smallint('priority').notNull(), // S0
    queuedAt: timestamp('queued_at', TZ).notNull(), // S0
    claimAt: timestamp('claim_at', TZ).notNull(), // S0
    unreadableCount: smallint('unreadable_count').default(0).notNull(), // S0
    transitFailures: smallint('transit_failures').default(0).notNull(), // S0
    leaseSeq: bigint('lease_seq', { mode: 'number' }).notNull(), // S0
    leasedBy: text('leased_by'), // S0
    leaseUntil: timestamp('lease_until', TZ), // S0
  },
  (t) => [
    index('posting_detail_queue_claim_idx')
      .on(t.crawlLane, t.hostKey, t.priority, t.claimAt, t.boardId)
      .where(sql`${t.state} = 'waiting'`),
    index('posting_detail_queue_board_idx').on(t.boardId),
    index('posting_detail_queue_leased_idx')
      .on(t.boardId)
      .where(sql`${t.leaseUntil} IS NOT NULL`),
    check('posting_detail_queue_reason_known', sql`${t.reason} IN ('new', 'changed', 'sweep')`),
    check('posting_detail_queue_state_known', sql`${t.state} IN ('waiting', 'given_up', 'gone')`),
    check('posting_detail_queue_priority_range', sql`${t.priority} BETWEEN 0 AND 3`),
    check('posting_detail_queue_ref_small', sql`pg_column_size(${t.detailRef}) <= 1024`),
  ],
);

/**
 * board_proposals (global, T-829 part 2). A board that may be where an employer moved to after its
 * board was retired as gone, with the evidence. Only a proposal: nothing registers or crawls it.
 * Retention: kept.
 */
export const boardProposals = pgTable(
  'board_proposals',
  {
    id: pk(),
    retiredBoardId: uuid('retired_board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    companyId: uuid('company_id').references(() => companies.id), // S0
    ats: text('ats').notNull(), // S0
    slug: text('slug').notNull(), // S0
    evidence: text('evidence').notNull(), // S0
    detail: text('detail'), // S0
    status: text('status').default('open').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    check('board_proposals_evidence_known', sql`${t.evidence} IN ('same_slug', 'careers_link')`),
    check('board_proposals_status_known', sql`${t.status} IN ('open', 'accepted', 'dismissed')`),
    uniqueIndex('board_proposals_board_ats_slug_key').on(t.retiredBoardId, t.ats, t.slug),
    index('board_proposals_company_idx').on(t.companyId),
  ],
);

/** Domain: crawl state (T-950). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk } from './columns.js';
import { companyBoards, jobSources } from './discovery.js';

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

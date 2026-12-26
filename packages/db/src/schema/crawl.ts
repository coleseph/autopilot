/** Domain: crawl state (T-950). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { TZ, pk } from './columns.js';
import { companyBoards } from './discovery.js';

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

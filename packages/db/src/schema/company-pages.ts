/** Domain: discovery (doc 04 section 3), user-added careers pages (T-951). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { companyBoards, jobs } from './discovery.js';
import { users } from './identity.js';

/**
 * company_page_requests (user, T-951). Retention: with the account. A careers page a user asked to
 * add; the API only records it, a worker checks it on its own fetch stack and writes the outcome.
 * The board it created (if any) is a global `company_boards` row and stays.
 */
export const companyPageRequests = pgTable(
  'company_page_requests',
  {
    id: pk(), // S0
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    company: text('company').notNull(), // S1
    url: text('url').notNull(), // S1
    state: text('state').notNull().default('pending'), // S1
    reason: text('reason'), // S1
    decidedAt: timestamp('decided_at', TZ), // S1
    claimedAt: timestamp('claimed_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    check(
      'company_page_requests_state_ck',
      sql`${t.state} in ('pending', 'added', 'exists', 'rejected')`,
    ),
    check(
      'company_page_requests_reason_ck',
      sql`${t.reason} is null or ${t.reason} in ('limit', 'invalid_url', 'aggregator', 'not_a_board', 'robots', 'unreachable', 'no_jobs', 'unsupported')`,
    ),
    check(
      'company_page_requests_decided_ck',
      sql`(${t.state} = 'pending') = (${t.decidedAt} is null) and (${t.state} = 'rejected') = (${t.reason} is not null)`,
    ),
    check(
      'company_page_requests_len_ck',
      sql`char_length(${t.company}) between 1 and 200 and char_length(${t.url}) between 1 and 2000`,
    ),
    index('company_page_requests_user_idx').on(t.userId, t.createdAt),
    index('company_page_requests_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.state} = 'pending'`),
  ],
);

/**
 * user_boards (user, T-894 D3). Retention: with the account. Who added a board, kept apart from
 * `company_page_requests` because those rows are deleted 30 days after the decision. A person sees
 * the jobs of a board that is not confirmed only through a row here.
 */
export const userBoards = pgTable(
  'user_boards',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S1
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [
    unique('user_boards_user_id_board_id_key').on(t.userId, t.boardId),
    index('user_boards_board_idx').on(t.boardId),
  ],
);

/** saved_links (user, T-408). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const savedLinks = pgTable(
  'saved_links',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    url: text('url'), // S1 UF
    title: text('title'), // S1 UF
    resolvedJobId: uuid('resolved_job_id').references(() => jobs.id), // S0
    resolutionStatus: text('resolution_status'), // S1
    ...timestamps(),
  },
  (t) => [
    index('saved_links_resolved_job_id_idx').on(t.resolvedJobId),
    index('saved_links_user_idx').on(t.userId),
  ],
);

/** Domain: discovery (doc 04 section 3), user-added careers pages (T-951). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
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

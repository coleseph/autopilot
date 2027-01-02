/**
 * Saved searches and their alerts (T-963, docs/plan/08 T-963). A saved search is the person's own
 * filter set over the job search read model; `seen_seq` is how far through the index it has been
 * matched, so a new job is matched once as it arrives and never by re-running the search. An alert
 * row is the one time a role was found for a person: unique per user and role, so a job that matches
 * three searches, or comes back as a duplicate, alerts once. The name and the filters are S2 (the
 * text query can hold personal details) and never_llm.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { users } from './identity.js';
import { jobRoles } from './job-roles.js';
import { companyBoards } from './discovery.js';

/** saved_searches (user, T-963). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const savedSearches = pgTable(
  'saved_searches',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    name: text('name').notNull(), // S2
    filters: jsonb('filters').notNull(), // S2
    cadence: text('cadence').default('daily').notNull(), // S1
    byEmail: boolean('by_email').default(false).notNull(), // S1
    byPush: boolean('by_push').default(false).notNull(), // S1
    paused: boolean('paused').default(false).notNull(), // S1
    seenSeq: bigint('seen_seq', { mode: 'number' }).default(0).notNull(), // S1
    boardsCheckedAt: timestamp('boards_checked_at', TZ), // S1; T-963: when `saved_search_boards` was last refreshed
    ...timestamps(),
  },
  (t) => [
    index('saved_searches_user_idx').on(t.userId),
    // The matcher walks the live searches in order of how far behind they are.
    index('saved_searches_live_idx')
      .on(t.seenSeq)
      .where(sql`not paused`),
    // T-963: the live searches whose boards are due for a refresh, never-checked first.
    index('saved_searches_boards_due_idx')
      .on(sql`${t.boardsCheckedAt} nulls first`)
      .where(sql`not paused`),
    check('saved_searches_cadence_ck', sql`${t.cadence} in ('instant', 'daily', 'weekly')`),
    check('saved_searches_name_ck', sql`char_length(${t.name}) between 1 and 80`),
  ],
);

/** saved_search_alerts (user, T-963). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const savedSearchAlerts = pgTable(
  'saved_search_alerts',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    roleId: uuid('role_id')
      .notNull()
      .references(() => jobRoles.id, { onDelete: 'cascade' }), // S0
    searchId: uuid('search_id').references(() => savedSearches.id, { onDelete: 'set null' }), // S1
    foundAt: timestamp('found_at', TZ).defaultNow().notNull(), // S1
    readAt: timestamp('read_at', TZ), // S1
    emailedAt: timestamp('emailed_at', TZ), // S1
    pushedAt: timestamp('pushed_at', TZ), // S1
  },
  (t) => [
    uniqueIndex('saved_search_alerts_user_role_key').on(t.userId, t.roleId),
    index('saved_search_alerts_user_found_idx').on(t.userId, t.foundAt),
    index('saved_search_alerts_search_idx').on(t.searchId),
    index('saved_search_alerts_role_idx').on(t.roleId),
  ],
);

/**
 * saved_search_boards (user, T-963): the boards (at most 20) of the open jobs a live search covers.
 * Read only by `app_crawl_board_demand`, so a live search makes its boards count as in demand.
 * Retention: with the search or the account (cascade).
 */
export const savedSearchBoards = pgTable(
  'saved_search_boards',
  {
    searchId: uuid('search_id')
      .notNull()
      .references(() => savedSearches.id, { onDelete: 'cascade' }), // S1
    boardId: uuid('board_id')
      .notNull()
      .references(() => companyBoards.id, { onDelete: 'cascade' }), // S0
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    roles: smallint('roles').notNull(), // S1
  },
  (t) => [
    primaryKey({ name: 'saved_search_boards_pk', columns: [t.searchId, t.boardId] }),
    index('saved_search_boards_board_idx').on(t.boardId),
    index('saved_search_boards_user_idx').on(t.userId),
    check('saved_search_boards_roles_ck', sql`${t.roles} > 0`),
  ],
);

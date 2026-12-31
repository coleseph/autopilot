/** Domain: discovery, start page counts (T-865). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ } from './columns.js';
import { jobSearch } from './job-roles.js';

/**
 * start_roles (global, T-865 D2). One narrow row for each role that may be counted for a visitor of
 * the start page, written by refreshRoleSearch in the same transaction as the search row. It holds
 * no text and nothing a visitor said. Retention: with its search row.
 */
export const startRoles = pgTable(
  'start_roles',
  {
    roleId: uuid('role_id')
      .primaryKey()
      .references((): AnyPgColumn => jobSearch.roleId, { onDelete: 'cascade' }), // S0
    /** The canonical catalogue title: an alias row is mapped when the row is written. */
    titleId: uuid('title_id'), // S0
    level: text('level'), // S0
    /** Empty until T-830 stores what the posting says. */
    workType: text('work_type'), // S0
    refusesSponsor: boolean('refuses_sponsor').notNull(), // S0
    needsUsPerson: boolean('needs_us_person').notNull(), // S0
    needsClearance: boolean('needs_clearance').notNull(), // S0
    payTopUsd: bigint('pay_top_usd', { mode: 'number' }), // S0
    mode: text('mode'), // S0
    remoteUs: boolean('remote_us').notNull(), // S0
    inUs: boolean('in_us').notNull(), // S0
    placeIds: uuid('place_ids')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    states: text('states')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    firstListedAt: timestamp('first_listed_at', TZ).notNull(), // S0
    hidden: boolean('hidden').default(false).notNull(), // S0
  },
  (t) => [
    check(
      'start_roles_level_ck',
      sql`${t.level} is null or ${t.level} in ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'distinguished', 'manager', 'senior_manager', 'director', 'senior_director', 'vp', 'c_level')`,
    ),
    check(
      'start_roles_work_type_ck',
      sql`${t.workType} is null or ${t.workType} in ('permanent', 'contract', 'temporary', 'internship')`,
    ),
    check(
      'start_roles_mode_ck',
      sql`${t.mode} is null or ${t.mode} in ('remote', 'hybrid', 'onsite')`,
    ),
    index('start_roles_title_idx')
      .on(t.titleId)
      .where(sql`not ${t.hidden}`),
  ],
);

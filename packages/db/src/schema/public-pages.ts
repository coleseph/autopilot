/** Domain: discovery, public job and company pages (T-964). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk } from './columns.js';
import { jobRoles } from './job-roles.js';

/**
 * public_roles (global, T-964 D3): what a signed-out visitor may see of one role, kept by the
 * writers (refreshRoleSearch, the flag functions, the takedown definers). Only the three public
 * views read it. `description` holds text for an employer copy only (a check constraint), so a
 * crawled description cannot be stored here. Retention: a closed row goes to `gone` after 90 days.
 */
export const publicRoles = pgTable(
  'public_roles',
  {
    roleId: uuid('role_id')
      .primaryKey()
      .references((): AnyPgColumn => jobRoles.id, { onDelete: 'cascade' }), // S0
    state: text('state').notNull(), // S0
    movedTo: uuid('moved_to'), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    tier: text('tier'), // S0
    primaryJobId: uuid('primary_job_id'), // S0
    title: text('title'), // S0
    companyId: uuid('company_id'), // S0
    companyName: text('company_name'), // S0
    locations: text('locations')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    placeIds: uuid('place_ids')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    remoteType: text('remote_type'), // S0
    remoteCountries: text('remote_countries')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    payMin: bigint('pay_min', { mode: 'number' }), // S0
    payMax: bigint('pay_max', { mode: 'number' }), // S0
    payCurrency: text('pay_currency'), // S0
    seniority: text('seniority'), // S0
    sponsorship: text('sponsorship'), // S0
    firstListedAt: timestamp('first_listed_at', TZ), // S0
    lastSeenAt: timestamp('last_seen_at', TZ), // S0
    skills: text('skills')
      .array()
      .default(sql`'{}'`)
      .notNull(), // S0
    summary: text('summary'), // S0
    description: text('description'), // S0
    postings: jsonb('postings')
      .default(sql`'[]'`)
      .notNull(), // S0
    ghostHigh: boolean('ghost_high').default(false).notNull(), // S0
    flagged: boolean('flagged').default(false).notNull(), // S0
    takenDown: boolean('taken_down').default(false).notNull(), // S0
    refreshedAt: timestamp('refreshed_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [
    check('public_roles_state_ck', sql`${t.state} in ('open', 'closed', 'moved', 'gone')`),
    check(
      'public_roles_description_tier_ck',
      sql`${t.description} is null or ${t.tier} in ('employer_posted', 'employer_claimed')`,
    ),
    check(
      'public_roles_tier_ck',
      sql`${t.tier} is null or ${t.tier} in ('employer_posted', 'employer_claimed', 'company_site', 'job_board')`,
    ),
    index('public_roles_state_idx').on(t.state, t.roleId),
    index('public_roles_company_idx')
      .on(t.companyId)
      .where(sql`${t.state} = 'open'`),
  ],
);

/**
 * public_companies (global, T-964 D3): one row per company with at least one public role. It holds
 * no column taken from a user: a company that only a user added has no row.
 */
export const publicCompanies = pgTable(
  'public_companies',
  {
    companyId: uuid('company_id').primaryKey(), // S0
    name: text('name').notNull(), // S0
    slug: text('slug').notNull(), // S0
    domain: text('domain'), // S0
    openRoleCount: integer('open_role_count').default(0).notNull(), // S0
    takenDown: boolean('taken_down').default(false).notNull(), // S0
    refreshedAt: timestamp('refreshed_at', TZ).defaultNow().notNull(), // S0
  },
  (t) => [check('public_companies_count_ck', sql`${t.openRoleCount} between 0 and 1000`)],
);

/**
 * public_takedowns (global, T-964 D8): a request to hide a role or company from the public pages.
 * Written only by the two support definer functions; append-only except that `lifted_*` is set once.
 */
export const publicTakedowns = pgTable(
  'public_takedowns',
  {
    id: pk(), // S0
    subjectKind: text('subject_kind').notNull(), // S0
    subjectId: uuid('subject_id').notNull(), // S0
    reason: text('reason').notNull(), // S0
    requestedVia: text('requested_via').notNull(), // S0
    note: text('note'), // S1
    createdBy: uuid('created_by').notNull(), // S0
    createdAt: timestamp('created_at', TZ).defaultNow().notNull(), // S0
    liftedAt: timestamp('lifted_at', TZ), // S0
    liftedBy: uuid('lifted_by'), // S0
  },
  (t) => [
    check('public_takedowns_kind_ck', sql`${t.subjectKind} in ('role', 'company')`),
    check(
      'public_takedowns_reason_ck',
      sql`${t.reason} in ('employer_request', 'legal', 'inaccurate', 'abuse', 'other')`,
    ),
    check('public_takedowns_via_ck', sql`${t.requestedVia} in ('email', 'employer_app', 'staff')`),
    check('public_takedowns_note_ck', sql`${t.note} is null or char_length(${t.note}) <= 500`),
    check(
      'public_takedowns_lifted_ck',
      sql`(${t.liftedAt} is null) = (${t.liftedBy} is null)`,
    ),
    uniqueIndex('public_takedowns_active_uq')
      .on(t.subjectKind, t.subjectId)
      .where(sql`${t.liftedAt} is null`),
  ],
);

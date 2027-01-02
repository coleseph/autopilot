/** Domain: discovery, roles (T-961). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { jobs } from './discovery.js';

/** job_roles (global, T-961). Retention: kept; a merged role stays and points at its survivor. */
export const jobRoles = pgTable(
  'job_roles',
  {
    id: pk(), // S0
    open: boolean('open').default(true).notNull(), // S0
    primaryJobId: uuid('primary_job_id').references((): AnyPgColumn => jobs.id, {
      onDelete: 'set null',
    }), // S0
    mergedInto: uuid('merged_into').references((): AnyPgColumn => jobRoles.id), // S0
    splitFrom: uuid('split_from').references((): AnyPgColumn => jobRoles.id), // S0
    ...timestamps(),
  },
  (t) => [
    check('job_roles_merged_into_ck', sql`${t.mergedInto} is null or ${t.mergedInto} <> ${t.id}`),
    check('job_roles_merged_closed_ck', sql`${t.mergedInto} is null or not ${t.open}`),
    index('job_roles_merged_into_idx').on(t.mergedInto),
    index('job_roles_primary_job_idx').on(t.primaryJobId),
    index('job_roles_split_from_idx').on(t.splitFrom),
  ],
);

/** job_role_events (global, T-961). Append-only; kept as long as the role. */
export const jobRoleEvents = pgTable(
  'job_role_events',
  {
    id: pk(), // S0
    roleId: uuid('role_id')
      .notNull()
      .references((): AnyPgColumn => jobRoles.id), // S0
    kind: text('kind').notNull(), // S0
    otherRoleId: uuid('other_role_id'), // S0
    otherJobId: uuid('other_job_id'), // S0
    reason: text('reason').notNull(), // S0
    traceId: text('trace_id').notNull(), // S1
    occurredAt: timestamp('occurred_at', TZ)
      .default(sql`clock_timestamp()`)
      .notNull(), // S0
  },
  (t) => [
    index('job_role_events_role_idx').on(t.roleId, t.occurredAt),
    check(
      'job_role_events_kind_ck',
      sql`${t.kind} in ('created', 'merged', 'split', 'primary_changed', 'closed', 'reopened')`,
    ),
  ],
);

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export const jobSearchSeq = pgSequence('job_search_seq');

const emptyUuids = sql`'{}'`;

/** job_search (global, T-961 D4). One row per open role: a read model, rebuilt from jobs. */
export const jobSearch = pgTable(
  'job_search',
  {
    roleId: uuid('role_id')
      .primaryKey()
      .references((): AnyPgColumn => jobRoles.id, { onDelete: 'cascade' }), // S0
    primaryJobId: uuid('primary_job_id')
      .notNull()
      .references((): AnyPgColumn => jobs.id, { onDelete: 'cascade' }), // S0
    companyId: uuid('company_id'), // S0
    doc: tsvector('doc').notNull(), // S0 U
    titleId: uuid('title_id'), // S0
    seniority: text('seniority'), // S0
    remoteType: text('remote_type'), // S0
    remoteCountries: text('remote_countries').array().default(emptyUuids).notNull(), // S0
    payMinAnnual: bigint('pay_min_annual', { mode: 'number' }), // S0
    payMaxAnnual: bigint('pay_max_annual', { mode: 'number' }), // S0
    payCurrency: text('pay_currency'), // S0
    placeIds: uuid('place_ids').array().default(emptyUuids).notNull(), // S0
    countries: text('countries').array().default(emptyUuids).notNull(), // S0
    sourceTiers: text('source_tiers').array().default(emptyUuids).notNull(), // S0
    sourceKeys: text('source_keys').array().default(emptyUuids).notNull(), // S0
    firstListedAt: timestamp('first_listed_at', TZ).notNull(), // S0
    lastSeenAt: timestamp('last_seen_at', TZ), // S0
    sponsorship: text('sponsorship').notNull(), // S0
    ghostScore: doublePrecision('ghost_score'), // S0
    earlyCareerKind: text('early_career_kind'), // S0
    earlyCareerAskedTooMuch: boolean('early_career_asked_too_much'), // S0
    contentHash: text('content_hash').notNull(), // S0
    refreshedAt: timestamp('refreshed_at', TZ).defaultNow().notNull(), // S0
    indexedSeq: bigint('indexed_seq', { mode: 'number' })
      .default(sql`nextval('job_search_seq')`)
      .notNull(), // S0
  },
  (t) => [
    index('job_search_indexed_seq_idx').on(t.indexedSeq),
    check(
      'job_search_remote_type_ck',
      sql`${t.remoteType} is null or ${t.remoteType} in ('onsite', 'hybrid', 'remote')`,
    ),
    check(
      'job_search_sponsorship_ck',
      sql`${t.sponsorship} in ('stated_yes', 'stated_no', 'unknown')`,
    ),
    check(
      'job_search_early_career_kind_ck',
      sql`${t.earlyCareerKind} is null or ${t.earlyCareerKind} in ('internship', 'co_op', 'graduate_program', 'entry_level')`,
    ),
    check(
      'job_search_early_career_pair_ck',
      sql`(${t.earlyCareerKind} is null) = (${t.earlyCareerAskedTooMuch} is null)`,
    ),
    index('job_search_doc_idx').using('gin', t.doc),
    index('job_search_place_ids_idx').using('gin', t.placeIds),
    index('job_search_source_tiers_idx').using('gin', t.sourceTiers),
    index('job_search_countries_idx').using('gin', t.countries),
    index('job_search_listed_idx').on(t.firstListedAt.desc(), t.roleId),
    index('job_search_pay_idx').on(t.payMinAnnual),
    index('job_search_seniority_idx').on(t.seniority),
    index('job_search_company_idx').on(t.companyId),
    index('job_search_title_idx').on(t.titleId),
    index('job_search_primary_job_idx').on(t.primaryJobId),
  ],
);

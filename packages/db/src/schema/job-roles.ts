/** Domain: discovery, roles (T-961). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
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

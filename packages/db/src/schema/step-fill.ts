/**
 * What we keep when we fill a step and the person sends (T-754 part 3, docs/design/T-754.md
 * section 6). Four user-owned tables with forced RLS (migration 0166). None holds a label, a value
 * or any text of a page: ids, counts, keys and times only.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { applications } from './applying.js';
import { TZ, pk } from './columns.js';
import { users } from './identity.js';

const SYSTEMS = sql.raw(
  "('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims')",
);

/** step_fill_sessions (user, T-754). Retention: with the application, or the account (crypto-shred, D-16). */
export const stepFillSessions = pgTable(
  'step_fill_sessions',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    system: text('system').notNull(), // S0
    tenant: text('tenant').notNull(), // S1
    jobRef: text('job_ref').notNull(), // S1
    openedAt: timestamp('opened_at', TZ).defaultNow().notNull(), // S1
    lastPressAt: timestamp('last_press_at', TZ), // S1
    trustedPressAt: timestamp('trusted_press_at', TZ), // S1
    endedAt: timestamp('ended_at', TZ), // S1
    endedReason: text('ended_reason'), // S1
    traceId: text('trace_id').notNull(), // S1
  },
  (t) => [
    // One open session per application.
    uniqueIndex('step_fill_sessions_open_key')
      .on(t.applicationId)
      .where(sql`${t.endedAt} IS NULL`),
    // Every session of an application, ended ones too (the open key above is partial).
    index('step_fill_sessions_application_idx').on(t.applicationId),
    index('step_fill_sessions_user_idx').on(t.userId),
    index('step_fill_sessions_system_idx').on(t.system, t.openedAt),
    check('step_fill_sessions_system_ck', sql`${t.system} in ${SYSTEMS}`),
    check('step_fill_sessions_tenant_ck', sql`${t.tenant} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'`),
    check(
      'step_fill_sessions_job_ref_ck',
      sql`${t.jobRef} ~ '^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$'`,
    ),
    check('step_fill_sessions_ended_ck', sql`(${t.endedAt} IS NULL) = (${t.endedReason} IS NULL)`),
    check(
      'step_fill_sessions_reason_ck',
      sql`${t.endedReason} IS NULL OR ${t.endedReason} in ('site_confirmed', 'user_reported', 'check', 'blocked', 'closed_tab', 'off_tenant', 'permission_removed', 'timeout', 'stopped', 'superseded')`,
    ),
  ],
);

/** step_fills (user, T-754). One row per press. Retention: with its session. */
export const stepFills = pgTable(
  'step_fills',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    sessionId: uuid('session_id')
      .notNull()
      .references(() => stepFillSessions.id, { onDelete: 'cascade' }), // S1
    stepNo: integer('step_no').notNull(), // S1
    filled: integer('filled').notNull(), // S1
    hadValue: integer('had_value').notNull(), // S1
    yours: integer('yours').notNull(), // S1
    neverFilled: integer('never_filled').notNull(), // S1
    s3Keys: text('s3_keys')
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(), // S1
    traceId: text('trace_id').notNull(), // S1
    createdAt: timestamp('created_at', TZ).defaultNow().notNull(), // S1
  },
  (t) => [
    uniqueIndex('step_fills_session_step_key').on(t.sessionId, t.stepNo),
    index('step_fills_user_idx').on(t.userId),
    check('step_fills_step_ck', sql`${t.stepNo} between 1 and 200`),
    check(
      'step_fills_counts_ck',
      sql`${t.filled} between 0 and 1000 AND ${t.hadValue} between 0 and 1000 AND ${t.yours} between 0 and 1000 AND ${t.neverFilled} between 0 and 1000`,
    ),
    check('step_fills_s3_ck', sql`cardinality(${t.s3Keys}) <= 20`),
  ],
);

/** step_fill_checks (user, T-754 D16). A visible check or block page was met for this application, for good. */
export const stepFillChecks = pgTable(
  'step_fill_checks',
  {
    id: pk(), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    seenAt: timestamp('seen_at', TZ).defaultNow().notNull(), // S1
  },
  (t) => [
    // One row per application, for good (D16).
    uniqueIndex('step_fill_checks_application_key').on(t.applicationId),
    index('step_fill_checks_user_idx').on(t.userId),
    check('step_fill_checks_kind_ck', sql`${t.kind} in ('check', 'blocked')`),
  ],
);

/** fill_notices_seen (user, T-754 section 3 step 4). Retention: until the account is deleted. */
export const fillNoticesSeen = pgTable(
  'fill_notices_seen',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    system: text('system').notNull(), // S0
    noticeVersion: text('notice_version').notNull(), // S0
    seenAt: timestamp('seen_at', TZ).defaultNow().notNull(), // S1
  },
  (t) => [
    uniqueIndex('fill_notices_seen_key').on(t.userId, t.system, t.noticeVersion),
    check('fill_notices_seen_system_ck', sql`${t.system} in ${SYSTEMS}`),
    check('fill_notices_seen_version_ck', sql`${t.noticeVersion} ~ '^fill-notice-v[0-9]{1,4}$'`),
  ],
);

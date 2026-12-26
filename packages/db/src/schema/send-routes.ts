/**
 * Domain: platform, automatic-send pilot (T-959, docs/design/T-959.md). Classes from
 * docs/security/register/classification.py. Created in migration 0102; no role reads or writes
 * these tables directly. The definer functions there are the only way in, so this file exists for
 * the register check and for types, not for queries.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { pk, TZ } from './columns.js';

/** send_routes (system, T-959). Retention: kept. */
export const sendRoutes = pgTable(
  'send_routes',
  {
    ats: text('ats').notNull(), // S0
    route: text('route').notNull(), // S0
    audience: text('audience').default('nobody').notNull(), // S0
    passiveChecks: boolean('passive_checks').default(false).notNull(), // S0
    closedReason: text('closed_reason'), // S0
    closedAt: timestamp('closed_at', TZ), // S0
    changedAt: timestamp('changed_at', TZ).defaultNow().notNull(), // S0
    changedBy: text('changed_by').default('migration').notNull(), // S1
    traceId: text('trace_id'), // S1
  },
  (t) => [primaryKey({ name: 'send_routes_pk', columns: [t.ats, t.route] })],
);

/** send_pilot_owner (system, T-959). Retention: kept. */
export const sendPilotOwner = pgTable('send_pilot_owner', {
  singleton: boolean('singleton').default(true).primaryKey(), // S0
  pilotUserId: uuid('pilot_user_id').notNull(), // S1
  setAt: timestamp('set_at', TZ).defaultNow().notNull(), // S0
  setBy: text('set_by').notNull(), // S1
});

/** send_pilot_census (system, T-959). Retention: kept. */
export const sendPilotCensus = pgTable('send_pilot_census', {
  id: pk(), // S0
  ats: text('ats').notNull(), // S0
  reportSha256: text('report_sha256').notNull(), // S0
  sample: integer('sample').notNull(), // S0
  measuredOn: date('measured_on').notNull(), // S0
  recordedBy: text('recorded_by').notNull(), // S1
  traceId: text('trace_id').notNull(), // S1
  recordedAt: timestamp('recorded_at', TZ)
    .default(sql`clock_timestamp()`)
    .notNull(), // S0
});

/** send_pilot_runs (system, T-959). Retention: kept. */
export const sendPilotRuns = pgTable('send_pilot_runs', {
  id: pk(), // S0
  ats: text('ats').notNull(), // S0
  route: text('route').notNull(), // S0
  attemptId: uuid('attempt_id').notNull(), // S1
  pilotUserId: uuid('pilot_user_id').notNull(), // S1
  verdict: text('verdict').notNull(), // S0
  checkClass: text('check_class'), // S0
  confirmedOnPage: boolean('confirmed_on_page').notNull(), // S0
  confirmedByEmail: boolean('confirmed_by_email').notNull(), // S0
  recordedBy: text('recorded_by').notNull(), // S1
  traceId: text('trace_id').notNull(), // S1
  recordedAt: timestamp('recorded_at', TZ)
    .default(sql`clock_timestamp()`)
    .notNull(), // S0
});

/** send_pilot_reviews (system, T-959). Retention: kept. */
export const sendPilotReviews = pgTable('send_pilot_reviews', {
  id: pk(), // S0
  ats: text('ats').notNull(), // S0
  route: text('route').notNull(), // S0
  commitSha: text('commit_sha').notNull(), // S0
  reviewedOn: date('reviewed_on').notNull(), // S0
  recordedBy: text('recorded_by').notNull(), // S1
  traceId: text('trace_id').notNull(), // S1
  recordedAt: timestamp('recorded_at', TZ)
    .default(sql`clock_timestamp()`)
    .notNull(), // S0
});

/** deploy_state (system, T-959). Retention: kept. */
export const deployState = pgTable('deploy_state', {
  singleton: boolean('singleton').default(true).primaryKey(), // S0
  commitSha: text('commit_sha').notNull(), // S0
  setAt: timestamp('set_at', TZ).defaultNow().notNull(), // S0
});

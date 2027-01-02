/**
 * Domain: platform, automatic-send pilot (T-959, docs/design/T-959.md). Classes from
 * docs/security/register/classification.py. Created in migrations 0107 and 0109; no role reads or writes
 * these tables directly. The definer functions there are the only way in, so this file exists for
 * the register check and for types, not for queries.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  numeric,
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

/**
 * send_pilot_runs (system, T-959). Retention: kept. For the in-app route (T-969) `attemptId` is the
 * application, `confirmedOnPage` says the stored copy is the one on the receipt, and
 * `confirmedByEmail` that the employer opened it within 72 hours.
 */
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

/** send_pilot_run_measures (system, T-759 AC 8). Retention: kept. */
export const sendPilotRunMeasures = pgTable('send_pilot_run_measures', {
  id: pk(), // S0
  ats: text('ats').notNull(), // S0
  route: text('route').notNull(), // S0
  attemptId: uuid('attempt_id').notNull(), // S1
  runnerMinutes: numeric('runner_minutes', { precision: 6, scale: 2 }).notNull(), // S0
  imageBytes: bigint('image_bytes', { mode: 'number' }).notNull(), // S0
  checkMet: text('check_met').notNull(), // S0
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

/** deploy_environment (system, T-969). Retention: kept. No row means the database is not prod. */
export const deployEnvironment = pgTable('deploy_environment', {
  singleton: boolean('singleton').default(true).primaryKey(), // S0
  env: text('env').notNull(), // S0
  setAt: timestamp('set_at', TZ).defaultNow().notNull(), // S0
});

/**
 * send_route_health (system, T-959 part 2, D7). Retention: kept. One row per system, route and day:
 * the counts the window read itself, the decision and the fit spread of both arms. No user ids.
 */
export const sendRouteHealth = pgTable('send_route_health', {
  id: pk(), // S0
  ats: text('ats').notNull(), // S0
  route: text('route').notNull(), // S0
  ranOn: date('ran_on').notNull(), // S0
  windowStart: timestamp('window_start', TZ).notNull(), // S0
  windowEnd: timestamp('window_end', TZ).notNull(), // S0
  nAuto: integer('n_auto').notNull(), // S0
  confirmedAuto: integer('confirmed_auto').notNull(), // S0
  nHand: integer('n_hand').notNull(), // S0
  confirmedHand: integer('confirmed_hand').notNull(), // S0
  incident: text('incident'), // S0
  decision: text('decision').notNull(), // S0
  reason: text('reason'), // S0
  upperBound: doublePrecision('upper_bound'), // S0
  fitAutoP25: doublePrecision('fit_auto_p25'), // S0
  fitAutoP50: doublePrecision('fit_auto_p50'), // S0
  fitAutoP75: doublePrecision('fit_auto_p75'), // S0
  fitHandP25: doublePrecision('fit_hand_p25'), // S0
  fitHandP50: doublePrecision('fit_hand_p50'), // S0
  fitHandP75: doublePrecision('fit_hand_p75'), // S0
  recordedBy: text('recorded_by').notNull(), // S1
  traceId: text('trace_id').notNull(), // S1
  recordedAt: timestamp('recorded_at', TZ)
    .default(sql`clock_timestamp()`)
    .notNull(), // S0
});

/**
 * fill_switches (system, T-754 D14). Retention: kept. Who may be filled for on a hiring system where
 * the person sends. Never a row of send_routes: no fill switch is permission to send.
 */
export const fillSwitches = pgTable('fill_switches', {
  system: text('system').primaryKey(), // S0
  audience: text('audience').default('nobody').notNull(), // S0
  entryHash: text('entry_hash'), // S0
  pilotUserId: uuid('pilot_user_id'), // S1
  closedReason: text('closed_reason'), // S0
  closedAt: timestamp('closed_at', TZ), // S0
  changedAt: timestamp('changed_at', TZ).defaultNow().notNull(), // S0
  changedBy: text('changed_by').default('migration').notNull(), // S1
  traceId: text('trace_id'), // S1
});

/** fill_pilot_results (system, T-754 section 9). Retention: kept. Append-only. */
export const fillPilotResults = pgTable(
  'fill_pilot_results',
  {
    id: pk(), // S0
    system: text('system').notNull(), // S0
    result: text('result').notNull(), // S0
    recordedBy: text('recorded_by').notNull(), // S1
    traceId: text('trace_id').notNull(), // S1
    recordedAt: timestamp('recorded_at', TZ)
      .default(sql`clock_timestamp()`)
      .notNull(), // S0
  },
  (t) => [index('fill_pilot_results_system_idx').on(t.system, t.recordedAt)],
);

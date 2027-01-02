/**
 * Who may send automatically, per hiring system and route (T-959 part 1, docs/design/T-959.md).
 *
 * - `sendRouteAllows` is the send path's reader. It runs in the caller's user transaction, with no
 *   cache. It answers for the signed-in user only, and a missing row answers no. A throw goes to
 *   the caller, which must treat it as closed (`routeAnswerOrClosed`). An open route that has had
 *   no daily health row (and no change of its own) for 48 hours also answers no: a hold, not a
 *   close, which the next good row lifts (migration 0110, T-959 part 2b).
 * - Every write goes through a migrator-owned definer (migration 0102). Opening a route to
 *   everyone is refused unless the pilot record is complete in that same call. Run the writers
 *   inside `withOpsTx` (role `autopilot_ops`, scope `ops_switch`), with the operator taken from the
 *   staff session and never from a request body.
 * - Nothing here, and no seed, fixture or migration, records evidence or opens a route
 *   (send-routes.test.ts greps for it).
 */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Tx } from './tx.js';

/** `autopilot` is a job an employer wrote in the app: it has the one route `in_app` (T-969). */
export const SEND_ATS = ['greenhouse', 'lever', 'ashby', 'autopilot'] as const;
export type SendAts = (typeof SEND_ATS)[number];
export const SEND_ROUTES = ['extension', 'runner', 'in_app'] as const;
export type SendRoute = (typeof SEND_ROUTES)[number];
/** The routes that exist: an outside system never goes in the app, and an in-app job goes no other way. */
export const routesOf = (ats: SendAts): readonly SendRoute[] =>
  ats === 'autopilot' ? ['in_app'] : ['extension', 'runner'];
/** The route a send without a person takes from our side: the runner, or the app itself. */
export const unattendedRoute = (ats: SendAts): SendRoute =>
  ats === 'autopilot' ? 'in_app' : 'runner';
export const SEND_AUDIENCES = ['nobody', 'owner', 'everyone'] as const;
export type SendAudience = (typeof SEND_AUDIENCES)[number];
/** The verdicts a watcher, or the send path itself, may record. `ok` is only ever computed. */
export const PILOT_BAD_VERDICTS = ['wrong_submit', 'unclear', 'check_mishandled'] as const;
export type PilotBadVerdict = (typeof PILOT_BAD_VERDICTS)[number];
export type PilotVerdict = 'ok' | PilotBadVerdict;
export const CHECK_CLASSES = ['none', 'passive', 'interactive'] as const;
export type CheckClass = (typeof CHECK_CLASSES)[number];
export const CLOSE_REASONS = [
  'confirmations_dropped',
  'submit_without_intent',
  'duplicate_send',
  'check_mishandled',
  'operator',
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

export interface RouteAnswer {
  readonly allowed: boolean;
  /** True only when the route allows this user and lets a passive bot check through (T-954). */
  readonly passiveChecks: boolean;
}

export const ROUTE_CLOSED: RouteAnswer = Object.freeze({ allowed: false, passiveChecks: false });

function oneOf<T extends string>(list: readonly T[], value: string, what: string): T {
  if (!(list as readonly string[]).includes(value)) throw new Error(`unknown ${what}`);
  return value as T;
}

/** Reads the route for the signed-in user of `tx`. Throws on a read error (callers fail closed). */
export async function sendRouteAllows(
  tx: Tx,
  ats: SendAts,
  route: SendRoute,
): Promise<RouteAnswer> {
  oneOf(SEND_ATS, ats, 'hiring system');
  if (!routesOf(ats).includes(oneOf(SEND_ROUTES, route, 'route'))) throw new Error('unknown route');
  const res = await tx.execute<{ allowed: boolean | null; passive_checks: boolean | null }>(
    sql`SELECT allowed, passive_checks FROM app_send_route_allows(${ats}, ${route})`,
  );
  const row = res.rows[0];
  if (row?.allowed !== true) return ROUTE_CLOSED;
  return { allowed: true, passiveChecks: row.passive_checks === true };
}

/** `sendRouteAllows`, with any error read as closed. */
export async function routeAnswerOrClosed(read: () => Promise<RouteAnswer>): Promise<RouteAnswer> {
  try {
    return await read();
  } catch {
    return ROUTE_CLOSED;
  }
}

const STAFF = /^support:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function staffId(actor: string): string {
  const m = STAFF.exec(actor);
  if (m?.[1] === undefined) throw new Error('actor must be support:<uuid>');
  return m[1];
}

interface OpsChange {
  /** `support:<staff uuid>`, from the staff session. */
  readonly actor: string;
  readonly traceId: string;
}

export async function setSendRoute(
  tx: Tx,
  change: OpsChange & {
    readonly ats: SendAts;
    readonly route: SendRoute;
    readonly audience: SendAudience;
    readonly passiveChecks: boolean;
  },
): Promise<void> {
  const staff = staffId(change.actor);
  oneOf(SEND_AUDIENCES, change.audience, 'audience');
  await tx.execute(
    sql`SELECT app_set_send_route(${change.ats}, ${change.route}, ${change.audience}, ${change.passiveChecks}, ${staff}::uuid, ${change.traceId})`,
  );
}

export async function closeSendRoute(
  tx: Tx,
  change: { readonly ats: SendAts; readonly route: SendRoute; readonly reason: CloseReason } & {
    /** `support:<staff uuid>` or `system:send_pilot` (the monitor). */
    readonly actor: string;
    readonly traceId: string;
  },
): Promise<void> {
  oneOf(CLOSE_REASONS, change.reason, 'close reason');
  if (change.actor !== 'system:send_pilot') staffId(change.actor);
  await tx.execute(
    sql`SELECT app_close_send_route(${change.ats}, ${change.route}, ${change.reason}, ${change.actor}, ${change.traceId})`,
  );
}

export async function setSendPilotOwner(
  tx: Tx,
  change: OpsChange & { readonly userId: string },
): Promise<void> {
  const staff = staffId(change.actor);
  await tx.execute(
    sql`SELECT app_set_send_pilot_owner(${change.userId}::uuid, ${staff}::uuid, ${change.traceId})`,
  );
}

export async function recordPilotCensus(
  tx: Tx,
  change: OpsChange & {
    readonly ats: SendAts;
    readonly reportSha256: string;
    readonly sample: number;
    /** YYYY-MM-DD. */
    readonly measuredOn: string;
  },
): Promise<void> {
  const staff = staffId(change.actor);
  await tx.execute(
    sql`SELECT app_record_pilot_census(${change.ats}, ${change.reportSha256}, ${change.sample}, ${change.measuredOn}::date, ${staff}::uuid, ${change.traceId})`,
  );
}

/**
 * Records a watched run. With no verdict the definer computes `ok` (submitted on the page and an
 * employer email within 72 hours) or refuses; a watcher may pass only a bad verdict.
 */
export async function recordPilotRun(
  tx: Tx,
  change: OpsChange & {
    readonly attemptId: string;
    readonly verdict: PilotBadVerdict | null;
    readonly checkClass: CheckClass | null;
  },
): Promise<PilotVerdict> {
  const staff = staffId(change.actor);
  if (change.verdict !== null) oneOf(PILOT_BAD_VERDICTS, change.verdict, 'verdict');
  if (change.checkClass !== null) oneOf(CHECK_CLASSES, change.checkClass, 'check class');
  const res = await tx.execute<{ v: PilotVerdict }>(
    sql`SELECT app_record_pilot_run(${change.attemptId}::uuid, ${change.verdict}, ${change.checkClass}, ${staff}::uuid, ${change.traceId}) AS v`,
  );
  const v = res.rows[0]?.v;
  if (v === undefined) throw new Error('no verdict recorded');
  return v;
}

/**
 * Records a watched in-app send of the pilot owner (T-969). With no verdict the definer computes `ok`:
 * sent by the worker to a test organisation, whose member opened the copy within 72 hours.
 */
export async function recordInAppPilotRun(
  tx: Tx,
  change: OpsChange & {
    readonly applicationId: string;
    readonly verdict: Exclude<PilotBadVerdict, 'check_mishandled'> | null;
  },
): Promise<PilotVerdict> {
  const staff = staffId(change.actor);
  const res = await tx.execute<{ v: PilotVerdict }>(
    sql`SELECT app_record_in_app_pilot_run(${change.applicationId}::uuid, ${change.verdict}, ${staff}::uuid, ${change.traceId}) AS v`,
  );
  const v = res.rows[0]?.v;
  if (v === undefined) throw new Error('no verdict recorded');
  return v;
}

/** The largest runner image the record takes: 20 GiB, far above any real one. */
export const PILOT_IMAGE_BYTES_MAX = 20 * 1024 ** 3;

/**
 * T-759 AC 8: records what a watched runner attempt cost. The definer computes the minutes from
 * the attempt's own times and copies the check the runner reported; the operator gives only the
 * size of the runner image. One row an attempt, and nothing about the person. Returns the minutes.
 */
export async function recordPilotMeasure(
  tx: Tx,
  change: OpsChange & { readonly attemptId: string; readonly imageBytes: number },
): Promise<number> {
  const staff = staffId(change.actor);
  if (
    !Number.isSafeInteger(change.imageBytes) ||
    change.imageBytes <= 0 ||
    change.imageBytes > PILOT_IMAGE_BYTES_MAX
  )
    throw new Error('the runner image size in bytes is required');
  const res = await tx.execute<{ m: string }>(
    sql`SELECT app_record_pilot_measure(${change.attemptId}::uuid, ${change.imageBytes}::bigint, ${staff}::uuid, ${change.traceId}) AS m`,
  );
  const m = res.rows[0]?.m;
  if (m === undefined) throw new Error('no measure recorded');
  return Number(m);
}

export async function recordPilotReview(
  tx: Tx,
  change: OpsChange & {
    readonly ats: SendAts;
    readonly route: SendRoute;
    readonly commitSha: string;
    /** YYYY-MM-DD. */
    readonly reviewedOn: string;
  },
): Promise<void> {
  const staff = staffId(change.actor);
  await tx.execute(
    sql`SELECT app_record_pilot_review(${change.ats}, ${change.route}, ${change.commitSha}, ${change.reviewedOn}::date, ${staff}::uuid, ${change.traceId})`,
  );
}

/** For admin views (ops role): whether opening to everyone would pass right now. */
export async function isRouteRecordComplete(
  tx: Tx,
  ats: SendAts,
  route: SendRoute,
  passiveChecks: boolean,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT send_route_record_complete(${ats}, ${route}, ${passiveChecks}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

/**
 * The send path's own bad verdict for an attempt, in the signed-in user's transaction. It does
 * nothing (false) unless the user is the pilot owner. It never records `ok`.
 */
export async function flagPilotAttempt(
  tx: Tx,
  attemptId: string,
  verdict: PilotBadVerdict,
  traceId: string,
): Promise<boolean> {
  oneOf(PILOT_BAD_VERDICTS, verdict, 'verdict');
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT app_pilot_flag_attempt(${attemptId}::uuid, ${verdict}, ${traceId}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

export const COMMIT_SHA = /^[0-9a-f]{40}$/;

/** Records the deployed commit. Only the migrator login may run it (the migrate task, T-702). */
export async function setDeployedCommit(pool: pg.Pool, commitSha: string | null): Promise<void> {
  if (commitSha !== null && !COMMIT_SHA.test(commitSha))
    throw new Error('commit must be 40 lowercase hex characters');
  await pool.query('SELECT app_set_deployed_commit($1)', [commitSha]);
}

export const DEPLOY_ENVS = ['dev', 'staging', 'prod'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** Anything but a known environment name is null, which the database reads as "not prod" (T-969 condition 1). */
export function deployEnvOf(value: string | undefined): DeployEnv | null {
  return DEPLOY_ENVS.find((e) => e === value) ?? null;
}

/** Records which environment this database serves. Only the migrator login may run it (the migrate task). */
export async function setDeployEnv(pool: pg.Pool, env: DeployEnv | null): Promise<void> {
  await pool.query('SELECT app_set_deploy_env($1)', [env]);
}

// T-1011: the stored press of Send, exported with the other send tables.
export * from './send-press.js';

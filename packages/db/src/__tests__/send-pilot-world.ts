/**
 * The T-959 test world: a fresh database, an app and an ops login, two users and the helpers both
 * send-route int test files share. Call it inside the top-level describe.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from '../client.js';
import {
  isRouteRecordComplete,
  recordPilotCensus,
  recordPilotReview,
  recordPilotRun,
  sendRouteAllows,
  setSendPilotOwner,
  setSendRoute,
  type CheckClass,
  type SendAts,
  type SendRoute,
} from '../send-routes.js';
import { withOpsTx, withUserTx } from '../tx.js';
import { createTestDatabase, loginDatabase, seedApplication, type TestDatabase } from './db.js';

export const COMMIT = 'a'.repeat(40);
export const OTHER_COMMIT = 'b'.repeat(40);
export const TABLES = [
  'send_routes',
  'send_pilot_owner',
  'send_pilot_census',
  'send_pilot_runs',
  'send_pilot_reviews',
  'deploy_state',
];

export function today(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

// eslint-disable-next-line max-lines-per-function -- one closure holds the shared test world
export function sendPilotWorld() {
  let tdb: TestDatabase;
  let db: Database;
  let odb: Database;
  const cole = randomUUID();
  const other = randomUUID();
  const staff = `support:${randomUUID()}`;
  const trace = () => testTraceOrigin().traceId;
  const ops = <T>(fn: Parameters<typeof withOpsTx<T>>[2]) =>
    withOpsTx(odb, { reason: 'pilot', trace: testTraceOrigin() }, fn);
  const allows = (userId: string, ats: SendAts = 'greenhouse', route: SendRoute = 'runner') =>
    withUserTx(db, userId, (tx) => sendRouteAllows(tx, ats, route));
  const route = async (ats: SendAts, r: SendRoute) =>
    (
      await tdb.pool.query<{ audience: string; passive_checks: boolean }>(
        'SELECT audience, passive_checks FROM send_routes WHERE ats = $1 AND route = $2',
        [ats, r],
      )
    ).rows[0];
  const open = (
    ats: SendAts,
    audience: 'nobody' | 'owner' | 'everyone',
    passiveChecks = false,
    r: SendRoute = 'runner',
  ) =>
    ops((tx) =>
      setSendRoute(tx, { ats, route: r, audience, passiveChecks, actor: staff, traceId: trace() }),
    );
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'ok';
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      return e.code ?? e.cause?.code ?? 'error';
    }
  };

  /** A settled, submitted attempt of `userId`, with an employer email linked within 72 hours. */
  async function settledAttempt(
    userId: string,
    host = 'boards.greenhouse.io',
    withEmail = true,
    /** T-957: an extension attempt, with the check class of the permit it used (null: no permit). */
    extension?: { readonly permit: 'none' | 'passive' | null },
  ): Promise<string> {
    const applicationId = await seedApplication(tdb.pool, {
      userId,
      state: 'queued',
      lane: 'auto',
    });
    const id = randomUUID();
    await tdb.pool.query(
      `INSERT INTO auto_attempts (id, user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at, submit_intent_at, channel, pairing_id)
       VALUES ($1, $2, $3, $4, $5, 'settled', '{"outcome":"submitted"}', now(), now() + interval '15 minutes', now(), $6, $7)`,
      [
        id,
        userId,
        applicationId,
        'c'.repeat(64),
        host,
        extension === undefined ? 'runner' : 'extension',
        extension === undefined ? null : randomUUID(),
      ],
    );
    if (extension?.permit != null)
      await tdb.pool.query(
        `INSERT INTO send_permits (user_id, attempt_id, pairing_id, permit_hash, target_host, path_prefix, env, check_class, state, expires_at, used_at)
         VALUES ($1, $2, gen_random_uuid(), $3, $4, '/acme/jobs/1', 'prod', $5, 'used', now() + interval '60 seconds', now())`,
        [userId, id, 'e'.repeat(64), host, extension.permit],
      );
    if (withEmail)
      await tdb.pool.query(
        `INSERT INTO email_events (user_id, linked_application_id, category, method, received_at)
         VALUES ($1, $2, 'auto_ack', 'rule', now() + interval '2 hours')`,
        [userId, applicationId],
      );
    return id;
  }
  const watched = (attemptId: string, checkClass: CheckClass | null = 'none') =>
    ops((tx) =>
      recordPilotRun(tx, { attemptId, verdict: null, checkClass, actor: staff, traceId: trace() }),
    );
  /** A watched run of the owner that went wrong: the count of ok runs starts again. */
  const badRun = async (userId = cole) =>
    ops(async (tx) =>
      recordPilotRun(tx, {
        attemptId: await settledAttempt(userId),
        verdict: 'wrong_submit',
        checkClass: null,
        actor: staff,
        traceId: trace(),
      }),
    );
  async function okRuns(n: number, checkClass: CheckClass = 'none', userId = cole) {
    for (let i = 0; i < n; i++) await watched(await settledAttempt(userId), checkClass);
  }
  const census = (sample = 200, measuredOn = today(), ats: SendAts = 'greenhouse') =>
    ops((tx) =>
      recordPilotCensus(tx, {
        ats,
        reportSha256: 'd'.repeat(64),
        sample,
        measuredOn,
        actor: staff,
        traceId: trace(),
      }),
    );
  const review = (commitSha = COMMIT) =>
    ops((tx) =>
      recordPilotReview(tx, {
        ats: 'greenhouse',
        route: 'runner',
        commitSha,
        reviewedOn: today(),
        actor: staff,
        traceId: trace(),
      }),
    );
  const complete = (passive = false) =>
    ops((tx) => isRouteRecordComplete(tx, 'greenhouse', 'runner', passive));
  /** What the deploy step records: the commit now running. A review is of this commit. */
  const deployed = (commitSha = COMMIT) =>
    tdb.pool.query('SELECT app_set_deployed_commit($1)', [commitSha]);
  const setOwner = (userId: string) =>
    ops((tx) => setSendPilotOwner(tx, { userId, actor: staff, traceId: trace() }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    odb = await loginDatabase(tdb, 'ops');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email)
       VALUES ($1, 'wos_cole', 'cole@example.test'), ($2, 'wos_other', 'other@example.test')`,
      [cole, other],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  return {
    tdb: () => tdb,
    pool: () => tdb.pool,
    db: () => db,
    cole,
    other,
    staff,
    trace,
    ops,
    allows,
    route,
    open,
    code,
    settledAttempt,
    watched,
    okRuns,
    badRun,
    census,
    review,
    complete,
    deployed,
    setOwner,
  };
}

/**
 * The shared world of the route health tests (T-959 part 2): one database with the pilot owner, ten
 * connected people and one without Gmail, and helpers that make sends in either arm.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from '../client.js';
import { readRouteWindow, recordRouteHealth, type RouteHealthDecision } from '../route-health.js';
import {
  sendRouteAllows,
  setSendPilotOwner,
  setSendRoute,
  type SendAts,
  type SendRoute,
} from '../send-routes.js';
import { withOpsTx, withSystemTx, withUserTx } from '../tx.js';
import { createTestDatabase, loginDatabase, TEST_TERMS_FLAGS, type TestDatabase } from './db.js';

/** Registers the hooks; call it once at the top of a describe block. */
// eslint-disable-next-line max-lines-per-function -- one closure holds the shared test world
export function routeHealthWorld() {
  let tdb: TestDatabase;
  let worker: Database;
  let app: Database;
  let ops: Database;
  let support: Database;
  const owner = randomUUID();
  const people = Array.from({ length: 10 }, () => randomUUID());
  const unconnected = randomUUID();
  const staff = `support:${randomUUID()}`;
  let company = '';
  let jobId = '';
  const trace = () => testTraceOrigin().traceId;
  const q = (text: string, values: unknown[] = []) => tdb.pool.query(text, values);

  const asSystem = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(worker, { scope: 'send_health', reason: 'test', trace: testTraceOrigin() }, fn);
  const window = (ats: SendAts = 'greenhouse', route: SendRoute = 'runner', asOf = new Date()) =>
    asSystem((tx) => readRouteWindow(tx, ats, route, asOf));
  const record = (
    decision: RouteHealthDecision,
    asOf = new Date(),
    ats: SendAts = 'greenhouse',
    route: SendRoute = 'runner',
    upperBound: number | null = null,
  ) =>
    asSystem((tx) =>
      recordRouteHealth(tx, { ats, route, asOf, decision, upperBound, traceId: trace() }),
    );
  const openToOwner = (route: SendRoute = 'runner') =>
    withOpsTx(ops, { reason: 'pilot', trace: testTraceOrigin() }, (tx) =>
      setSendRoute(tx, {
        ats: 'greenhouse',
        route,
        audience: 'owner',
        passiveChecks: false,
        actor: staff,
        traceId: trace(),
      }),
    );
  const routeRow = async () =>
    (
      await q(
        "SELECT audience, closed_reason, closed_at FROM send_routes WHERE ats = 'greenhouse' AND route = 'runner'",
      )
    ).rows[0] as { audience: string; closed_reason: string | null; closed_at: Date | null };
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'ok';
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      return e.code ?? e.cause?.code ?? 'error';
    }
  };

  /**
   * `n` sends in one arm on `ats`, `confirmed` of them with an employer email `emailAfterHours`
   * after the send, sent `ageHours` ago, spread over `users`. Auto sends are settled runner attempts.
   */
  async function sends(
    arm: 'auto' | 'hand',
    n: number,
    confirmed: number,
    opts: {
      ageHours?: number;
      users?: string[];
      emailAfterHours?: number;
      ats?: SendAts;
      job?: string;
      /** Which route the automatic arm used (T-957); the runner when absent. */
      channel?: SendRoute;
    } = {},
  ): Promise<{ id: string; user_id: string }[]> {
    const age = opts.ageHours ?? 96;
    const { rows } = await q(
      `INSERT INTO applications (user_id, lane, ats, state, submitted_at, job_id)
       SELECT ($1::uuid[])[1 + (g % cardinality($1::uuid[]))], $3, $5, 'queued',
              now() - make_interval(hours => $4::int), $6::uuid
         FROM generate_series(1, $2::int) g RETURNING id, user_id`,
      [
        opts.users ?? people,
        n,
        arm === 'auto' ? 'auto' : 'one_tap',
        age,
        opts.ats ?? 'greenhouse',
        opts.job ?? null,
      ],
    );
    const apps = rows as { id: string; user_id: string }[];
    if (arm === 'auto')
      await q(
        `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at, submit_intent_at, channel, pairing_id)
         SELECT user_id, id, $2, 'boards.greenhouse.io', 'settled', '{"outcome":"submitted"}',
                now() - make_interval(hours => $3::int), now(), now() - make_interval(hours => $3::int),
                $4::text, CASE WHEN $4::text = 'extension' THEN gen_random_uuid() END
           FROM applications WHERE id = ANY ($1::uuid[])`,
        [apps.map((a) => a.id), 'c'.repeat(64), age, opts.channel ?? 'runner'],
      );
    await q(
      `INSERT INTO email_events (user_id, linked_application_id, category, method, received_at)
       SELECT user_id, id, 'auto_ack', 'rule', now() - make_interval(hours => $2::int)
         FROM applications WHERE id = ANY ($1::uuid[])`,
      [apps.slice(0, confirmed).map((a) => a.id), age - (opts.emailAfterHours ?? 2)],
    );
    return apps;
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDatabase(tdb, 'worker');
    app = await loginDatabase(tdb, 'app');
    ops = await loginDatabase(tdb, 'ops');
    support = await loginDatabase(tdb, 'support');
    const everyone = [owner, ...people, unconnected];
    for (const [i, id] of everyone.entries()) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${i}`,
        `u${i}@example.test`,
      ]);
      if (id !== unconnected)
        await q(
          "INSERT INTO gmail_connections (user_id, email, status) VALUES ($1, $2, 'active')",
          [id, `u${i}@mail.example.test`],
        );
    }
    company = (
      (await q("INSERT INTO companies (name, domain) VALUES ('Acme', 'acme.example') RETURNING id"))
        .rows[0] as { id: string }
    ).id;
    jobId = (
      (
        await q(
          `INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h1') RETURNING id`,
          [company, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      ).rows[0] as { id: string }
    ).id;
    await withOpsTx(ops, { reason: 'pilot', trace: testTraceOrigin() }, (tx) =>
      setSendPilotOwner(tx, { userId: owner, actor: staff, traceId: trace() }),
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    for (const t of ['send_route_health', 'send_pilot_runs']) await q(`TRUNCATE ${t}`);
    for (const t of ['email_events', 'auto_attempts', 'applications']) await q(`DELETE FROM ${t}`);
    await q(
      "UPDATE send_routes SET audience = 'nobody', passive_checks = false, closed_reason = NULL, closed_at = NULL",
    );
  });
  /** The send path's answer for one user on greenhouse's runner route, through the app login. */
  const allows = (userId: string) =>
    withUserTx(app, userId, (tx) => sendRouteAllows(tx, 'greenhouse', 'runner'));
  /** The window read under another system scope (it must refuse). */
  /** Any read under a system scope of the worker login (T-959 part 3). */
  const underScope = <T>(
    scope: 'ops_metrics' | 'send_health',
    fn: Parameters<typeof withSystemTx<T>>[2],
  ) => withSystemTx(worker, { scope, reason: 't', trace: testTraceOrigin() }, fn);
  const windowUnderScope = (scope: 'ops_metrics') =>
    withSystemTx(worker, { scope, reason: 't', trace: testTraceOrigin() }, (tx) =>
      readRouteWindow(tx, 'greenhouse', 'runner', new Date()),
    );
  return {
    allows,
    windowUnderScope,
    underScope,
    q,
    code,
    sends,
    window,
    record,
    openToOwner,
    routeRow,
    asSystem,
    trace,
    owner,
    people,
    unconnected,
    staff,
    get app(): Database {
      return app;
    },
    /** The admin console's login (T-959 part 3). */
    get support(): Database {
      return support;
    },
    get worker(): Database {
      return worker;
    },
    get jobId(): string {
      return jobId;
    },
  };
}

/**
 * T-959 part 2 (docs/design/T-959.md D7-D9): the route health window and the daily record. The
 * window counts only sends at least 72 hours old, from the last 28 days and after the route's last
 * close, by users with Gmail connected, in both arms. The record recounts the window itself, can
 * only close a route, and closes once per day.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from './client.js';
import { readRouteWindow, recordRouteHealth, type RouteHealthDecision } from './route-health.js';
import { setSendPilotOwner, setSendRoute, type SendAts, type SendRoute } from './send-routes.js';
import { withOpsTx, withSystemTx } from './tx.js';
import {
  createTestDatabase,
  loginDatabase,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

const DATABASE_URL = process.env['DATABASE_URL'];

describe.skipIf(DATABASE_URL === undefined)('send route health (T-959 part 2)', () => {
  let tdb: TestDatabase;
  let worker: Database;
  let app: Database;
  let ops: Database;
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
  ) =>
    asSystem((tx) =>
      recordRouteHealth(tx, { ats, route, asOf, decision, upperBound: -0.1, traceId: trace() }),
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
        `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at, submit_intent_at)
         SELECT user_id, id, $2, 'boards.greenhouse.io', 'settled', '{"outcome":"submitted"}',
                now() - make_interval(hours => $3::int), now(), now() - make_interval(hours => $3::int)
           FROM applications WHERE id = ANY ($1::uuid[])`,
        [apps.map((a) => a.id), 'c'.repeat(64), age],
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

  it('T-959 AC 3: a window where automatic sends drop clearly below hand sends closes the route', async () => {
    await openToOwner();
    await sends('auto', 300, 120);
    await sends('hand', 300, 180);
    const w = await window();
    expect(w).toMatchObject({
      audience: 'owner',
      auto: { sends: 300, confirmed: 120 },
      hand: { sends: 300, confirmed: 180 },
      incident: null,
    });
    expect(await record({ decision: 'close', reason: 'confirmations_dropped' })).toBe('close');
    expect(await routeRow()).toMatchObject({
      audience: 'nobody',
      closed_reason: 'confirmations_dropped',
    });
    const day = (
      await q(
        "SELECT n_auto, confirmed_auto, n_hand, confirmed_hand, decision, reason FROM send_route_health WHERE ats = 'greenhouse' AND route = 'runner'",
      )
    ).rows;
    expect(day).toEqual([
      {
        n_auto: 300,
        confirmed_auto: 120,
        n_hand: 300,
        confirmed_hand: 180,
        decision: 'close',
        reason: 'confirmations_dropped',
      },
    ]);
    const audit = await q(
      "SELECT actor, reason FROM audit_events WHERE action = 'send_route.closed' AND target_id = 'greenhouse:runner=nobody'",
    );
    expect(audit.rows).toContainEqual({
      actor: 'system:send_pilot',
      reason: 'confirmations_dropped',
    });
    // A second run the same day records and closes nothing more.
    expect(await record({ decision: 'close', reason: 'confirmations_dropped' })).toBe(
      'already_recorded',
    );
  });
  it('counts only old enough, recent, connected sends, and only an email within 72 hours', async () => {
    await openToOwner();
    await sends('auto', 3, 3); // counted, confirmed
    await sends('auto', 2, 2, { ageHours: 48 }); // too young
    await sends('auto', 2, 2, { ageHours: 30 * 24 }); // older than 28 days
    await sends('auto', 2, 2, { users: [unconnected] }); // no Gmail
    await sends('auto', 2, 2, { emailAfterHours: 80 }); // counted, email too late
    await sends('hand', 4, 1);
    await sends('hand', 2, 2, { ats: 'lever' }); // another system
    const w = await window();
    expect(w.auto).toMatchObject({ sends: 5, confirmed: 3 });
    expect(w.hand).toMatchObject({ sends: 4, confirmed: 1 });
    expect(w.windowEnd.getTime()).toBeLessThan(Date.now() - 71 * 3_600_000);
  });

  it('counts an application with a submitted automatic attempt in the automatic arm only', async () => {
    const [a] = await sends('hand', 1, 1);
    await q(
      `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at)
       VALUES ($1, $2, $3, 'boards.greenhouse.io', 'settled', '{"outcome":"submitted"}', now() - interval '96 hours', now())`,
      [a?.user_id, a?.id, 'c'.repeat(64)],
    );
    expect((await window()).hand.sends).toBe(0);
    expect((await window()).auto.sends).toBe(1);
  });

  it('has no automatic arm on the extension route until attempts carry a channel (T-957)', async () => {
    await sends('auto', 3, 3);
    await sends('hand', 3, 3);
    const w = await window('greenhouse', 'extension');
    expect(w.auto.sends).toBe(0);
    expect(w.hand.sends).toBe(3);
  });

  it("starts the window at the route's last close (condition 4 of #757)", async () => {
    await q(
      "UPDATE send_routes SET closed_at = now() - interval '5 days', closed_reason = 'operator' WHERE ats = 'greenhouse' AND route = 'runner'",
    );
    await sends('auto', 2, 2, { ageHours: 6 * 24 });
    await sends('auto', 3, 3, { ageHours: 4 * 24 });
    await sends('hand', 2, 2, { ageHours: 6 * 24 });
    const w = await window();
    expect(w.auto.sends).toBe(3);
    expect(w.hand.sends).toBe(0);
  });

  it('reports the fit-score spread of each arm and stores it with the day', async () => {
    await openToOwner();
    const hand = await sends('hand', 4, 0, { users: people.slice(0, 4) });
    for (const [i, a] of hand.entries()) {
      const m = await q(
        "INSERT INTO matches (user_id, job_id, score, policy_version, status) VALUES ($1, $2, $3, 'p1', 'scored') RETURNING id",
        [a.user_id, jobId, 20 * (i + 1)],
      );
      await q('UPDATE applications SET match_id = $2 WHERE id = $1', [
        a.id,
        (m.rows[0] as { id: string }).id,
      ]);
    }
    const w = await window();
    expect(w.hand.fit).toEqual({ p25: 35, p50: 50, p75: 65 });
    expect(w.auto.fit).toBeNull();
    expect(await record({ decision: 'insufficient_sample' })).toBe('insufficient_sample');
    const { rows } = await q(
      'SELECT fit_hand_p25, fit_hand_p50, fit_hand_p75, fit_auto_p50 FROM send_route_health',
    );
    const row: unknown = rows[0];
    expect(row).toEqual({
      fit_hand_p25: 35,
      fit_hand_p50: 50,
      fit_hand_p75: 65,
      fit_auto_p50: null,
    });
    expect((await routeRow()).audience).toBe('owner');
  });

  it('an incident closes at once, and the record refuses a day that ignores it', async () => {
    await openToOwner();
    const [a] = await sends('hand', 1, 0);
    await q(
      `INSERT INTO auto_attempts (user_id, application_id, token_hash, target_host, state, result, settled_at, expires_at)
       VALUES ($1, $2, $3, 'boards.greenhouse.io', 'settled', '{"outcome":"refused","reasons":["submit_without_intent"]}', now(), now())`,
      [a?.user_id, a?.id, 'c'.repeat(64)],
    );
    expect((await window()).incident).toBe('submit_without_intent');
    expect(await code(record({ decision: 'no_change' }))).toBe('23514');
    expect(await code(record({ decision: 'close', reason: 'confirmations_dropped' }))).toBe(
      '23514',
    );
    const yesterday = new Date(Date.now() - 86_400_000);
    expect(await record({ decision: 'close', reason: 'submit_without_intent' }, yesterday)).toBe(
      'close',
    );
    expect(await routeRow()).toMatchObject({
      audience: 'nobody',
      closed_reason: 'submit_without_intent',
    });
    // After the close the old incident no longer counts, and a closed route only records.
    expect((await window()).incident).toBeNull();
    expect(await record({ decision: 'no_change' })).toBe('already_closed');
  });

  it('trips on a duplicate send to one job and on a mishandled check', async () => {
    await openToOwner();
    const [first] = await sends('auto', 1, 0, { users: [people[0] ?? ''], job: jobId });
    await sends('auto', 1, 0, { users: [first?.user_id ?? ''], job: jobId });
    expect((await window()).incident).toBe('duplicate_send');
    for (const t of ['email_events', 'auto_attempts', 'applications']) await q(`DELETE FROM ${t}`);
    await q(
      `INSERT INTO send_pilot_runs (ats, route, attempt_id, pilot_user_id, verdict, check_class, confirmed_on_page, confirmed_by_email, recorded_by, trace_id)
       VALUES ('greenhouse', 'runner', $1, $2, 'check_mishandled', 'interactive', true, false, $3, 't')`,
      [randomUUID(), owner, staff],
    );
    expect((await window()).incident).toBe('check_mishandled');
    expect((await window('greenhouse', 'extension')).incident).toBeNull();
  });

  it('answers only the worker under scope send_health with no user, as of about now', async () => {
    expect(
      await code(
        withSystemTx(
          worker,
          { scope: 'ops_metrics', reason: 't', trace: testTraceOrigin() },
          (tx) => readRouteWindow(tx, 'greenhouse', 'runner', new Date()),
        ),
      ),
    ).toBe('42501');
    expect(
      await code(
        app.execute(sql`SELECT * FROM app_send_route_window('greenhouse', 'runner', now())`),
      ),
    ).toBe('42501');
    expect(await code(window('greenhouse', 'runner', new Date(Date.now() - 3 * 86_400_000)))).toBe(
      '22023',
    );
    expect(await code(asSystem((tx) => tx.execute(sql`SELECT * FROM send_route_health`)))).toBe(
      '42501',
    );
    expect(
      await code(
        asSystem((tx) =>
          tx.execute(
            sql`SELECT app_record_route_health('greenhouse', 'runner', now(), 'widen', NULL, NULL, 't')`,
          ),
        ),
      ),
    ).toBe('22023');
  });
});

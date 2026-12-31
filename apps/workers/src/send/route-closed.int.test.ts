/**
 * T-959 AC 3 (design D9): closing a send route moves the queued automatic sends on that hiring
 * system to one click with the reason, and queues one notice per affected user with the count. The
 * close definer queues the step in its own transaction; the step runs through the outbox dispatcher
 * on the worker login, as in production.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyTransition, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
  browserAttempt,
  pairBrowser,
} from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { sendRouteClosedHandler } from './route-closed.js';

const it = originIt(vitestIt);
const TRACE = 'a'.repeat(32);

describe.skipIf(DATABASE_URL === undefined)('send route closed step (T-959 D9)', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  const [ann, ben, cat] = [randomUUID(), randomUUID(), randomUUID()];
  let jobId = '';

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  /** The route opened straight in the table: the pilot record is send-routes.int.test.ts's. */
  const openRunner = (audience: 'everyone' | 'nobody' = 'everyone', route = 'runner') =>
    q(
      "UPDATE send_routes SET audience = $1, changed_at = now() WHERE ats = 'greenhouse' AND route = $2",
      [audience, route],
    );
  const close = (route = 'runner') =>
    q(
      "SELECT app_close_send_route('greenhouse', $1, 'confirmations_dropped', 'system:send_pilot', $2)",
      [route, TRACE],
    );
  /** An application walked through the state machine to `auto_ready`, or on to `submitting`. */
  const newApp = async (
    user: string,
    state: 'auto_ready' | 'submitting' = 'auto_ready',
    ats = 'greenhouse',
  ) => {
    const id = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'auto', $3) RETURNING id",
        [user, jobId, ats],
      )
    )[0]?.id as string;
    const events = ['start_draft', 'draft_ready', 'route_to_lane'] as const;
    await app.withUserTx(user, async (tx) => {
      for (const event of state === 'submitting' ? [...events, 'start_submit' as const] : events)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    return id;
  };
  const stateOf = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const steps = () =>
    q<{ user_id: string; payload: { userId: string; ats: string }; trace_id: string | null }>(
      "SELECT user_id, payload, trace_id FROM outbox WHERE topic = 'send_route.closed' ORDER BY created_at",
    );
  const notices = () =>
    q<{ user_id: string; payload: { ats: string; count: number } }>(
      "SELECT user_id, payload FROM outbox WHERE topic = 'notify.send_route_paused'",
    );
  const drain = () =>
    drainOutboxOnce(worker, { 'send_route.closed': sendRouteClosedHandler(worker) }, 50, {
      error: () => undefined,
    });

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    for (const [i, id] of [ann, ben, cat].entries())
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_rc_${String(i)}`,
        `rc${String(i)}@x.test`,
      ]);
    jobId = (
      await q<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-rc') RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS)],
      )
    )[0]?.id as string;
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker', { max: 4 });
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await q("DELETE FROM outbox WHERE topic IN ('send_route.closed', 'notify.send_route_paused')");
    await openRunner('nobody');
    await openRunner('nobody', 'extension');
  });

  it('T-959 AC 3: a close moves queued sends on that system to one click with the reason and queues the notices', async () => {
    await openRunner();
    const annQueued = [await newApp(ann), await newApp(ann)];
    const annSending = await newApp(ann, 'submitting');
    const annLever = await newApp(ann, 'auto_ready', 'lever');
    const benQueued = await newApp(ben);
    await close();

    const queuedSteps = await steps();
    expect(queuedSteps.map((s) => s.user_id).sort()).toEqual([ann, ben].sort());
    expect(queuedSteps.every((s) => s.payload.ats === 'greenhouse' && s.trace_id === TRACE)).toBe(
      true,
    );

    const res = await drain();
    expect(res.failed).toBe(0);
    for (const id of [...annQueued, benQueued]) expect(await stateOf(id)).toBe('awaiting_review');
    expect(await stateOf(annSending)).toBe('submitting');
    expect(await stateOf(annLever)).toBe('auto_ready');
    const events = await q<{ reason: string; actor: string }>(
      "SELECT reason, actor FROM application_events WHERE application_id = ANY($1) AND event = 'demote_lane'",
      [[...annQueued, benQueued]],
    );
    expect(events).toHaveLength(3);
    expect(
      events.every((e) => e.reason === 'send_route_closed' && e.actor === 'worker:send_route'),
    ).toBe(true);
    const lanes = await q<{ lane: string }>('SELECT lane FROM applications WHERE id = ANY($1)', [
      [...annQueued, benQueued],
    ]);
    expect(lanes.every((l) => l.lane === 'one_tap')).toBe(true);
    const sent = (await notices()).map((n) => [n.user_id, n.payload.count]).sort();
    expect(sent).toEqual(
      [
        [ann, 2],
        [ben, 1],
      ].sort(),
    );
    // A second drain finds nothing left to do.
    expect((await drain()).failed).toBe(0);
    expect(await notices()).toHaveLength(2);
  });

  it('queues nothing for a route that was already closed', async () => {
    await newApp(cat);
    await close(); // already nobody
    await close('extension'); // the same
    expect(await steps()).toEqual([]);
  });

  it('moves nothing when the route allows the user again before the step runs', async () => {
    await openRunner();
    const id = await newApp(cat);
    await close();
    await openRunner();
    await drain();
    expect(await stateOf(id)).toBe('auto_ready');
    expect(await notices()).toEqual([]);
  });

  it('T-957: a closed browser route burns the unused permits and moves the queue when no other route is left', async () => {
    await openRunner('everyone', 'extension');
    await pairBrowser(tdb.pool, ben);
    const id = await newApp(ben);
    const attempt = await browserAttempt(tdb.pool, ben, id, 'permit_issued');
    await q(
      `INSERT INTO send_permits (user_id, attempt_id, pairing_id, permit_hash, target_host, path_prefix, env, check_class, expires_at)
       VALUES ($1, $2, gen_random_uuid(), $3, 'boards.greenhouse.io', '/x', 'prod', 'none', now() + interval '60 seconds')`,
      [ben, attempt, 'd'.repeat(64)],
    );
    await close('extension');
    expect((await steps()).map((s) => s.user_id)).toContain(ben);
    expect((await drain()).failed).toBe(0);
    const permits = await q<{ state: string }>(
      'SELECT state FROM send_permits WHERE attempt_id = $1',
      [attempt],
    );
    expect(permits).toEqual([{ state: 'revoked' }]);
    expect(await stateOf(id)).toBe('awaiting_review');
  });

  it('T-957: a closed route moves nothing while the other one is open for the person', async () => {
    await openRunner();
    await openRunner('everyone', 'extension');
    await q('DELETE FROM extension_pairings');
    await pairBrowser(tdb.pool, ben);
    const [waits, moves] = [await newApp(ben), await newApp(cat)];
    await close();
    expect((await drain()).failed).toBe(0);
    expect(await stateOf(waits)).toBe('auto_ready'); // ben's browser can still send it
    expect(await stateOf(moves)).toBe('awaiting_review'); // cat has no browser paired
  });
});

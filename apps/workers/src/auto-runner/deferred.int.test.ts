/**
 * T-956 part 4 at the Auto orchestrator, against real Postgres: a send the click gate moved to a
 * later day (`defer_send`) launches nothing while it waits, and a refusal at the click is left as
 * the click gate placed it (conditions on #785).
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import {
  applyTransition,
  claimBundle,
  parseAttemptToken,
  settleWithToken,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runAutoAttempt, type AutoControl, type RunnerLauncher } from './attempt.js';

const it = originIt(vitestIt);
const ctl: AutoControl = { step: (_n, fn) => fn(), sleep: () => Promise.resolve() };
const U = randomUUID();
const HOST = 'boards.greenhouse.io';

describe.skipIf(DATABASE_URL === undefined)('T-956 a deferred send at the orchestrator', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let jobId = '';
  let launches = 0;
  /** What the click gate does to the application while the runner holds its bundle. */
  let atClick: ((applicationId: string) => Promise<void>) | null = null;
  /** The runner dies without a report, and the click gate acts only from this launch on. */
  let dies: { readonly clickFrom: number } | null = null;

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const sys = {
    scope: 'workflow_step' as const,
    userId: U,
    reason: 'test',
    trace: testTraceOrigin(),
  };
  const move = (id: string, event: 'defer_send' | 'demote_lane') =>
    data.withUserTx(U, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event,
        actor: 'worker:auto_runner',
        reason: event === 'defer_send' ? 'daily_limit' : 'lane_policy',
        trace: testTraceOrigin(),
      }),
    );
  /** A runner that takes its bundle, is refused at the click and reports that, with no reasons. */
  const launcher: RunnerLauncher = {
    launch: async (req) => {
      launches += 1;
      const p = parseAttemptToken(req.token);
      if (p === null) throw new Error('bad token');
      await data.withSystemTx(sys, (tx) => claimBundle(tx, p));
      if (dies === null || launches >= dies.clickFrom) await atClick?.(req.applicationId);
      if (dies !== null) return { taskArn: `arn:task/${req.attemptId}` };
      await data.withSystemTx(sys, (tx) =>
        settleWithToken(tx, p, {
          outcome: 'refused',
          challenge: null,
          endHost: HOST,
          filled: 1,
          needsYou: 0,
          issues: 0,
        }),
      );
      return { taskArn: `arn:task/${req.attemptId}` };
    },
    status: () => Promise.resolve('stopped'),
    release: () => Promise.resolve(),
  };
  const run = (id: string) =>
    runAutoAttempt(
      {
        data,
        launcher,
        autoAvailable: () => Promise.resolve(true),
        autoKilled: () => Promise.resolve(false),
      },
      ctl,
      { userId: U, applicationId: id },
    );
  const newApp = async (): Promise<string> => {
    const id =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2) RETURNING id",
          [U, jobId],
        )
      )[0]?.id ?? '';
    await data.withUserTx(U, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane'] as const)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    return id;
  };
  const head = async (id: string) =>
    (
      await q<{ state: string; lane: string; waiting: boolean }>(
        'SELECT state, lane, coalesce(send_after > now(), false) AS waiting FROM applications WHERE id = $1',
        [id],
      )
    )[0];
  const events = async (id: string, event: string) =>
    (
      await q('SELECT 1 FROM application_events WHERE application_id = $1 AND event = $2', [
        id,
        event,
      ])
    ).length;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_u', 'u@x.test')", [U]);
    jobId =
      (
        await q<{ id: string }>(
          "INSERT INTO jobs (title, external_id, canonical_url, terms_flags) VALUES ('Engineer', '123', $1, $2::jsonb) RETURNING id",
          [`https://${HOST}/acme/jobs/123`, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      )[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-956 AC 3: a send deferred after its submit was queued launches nothing before send_after', async () => {
    launches = 0;
    atClick = null;
    const id = await newApp();
    // Entering auto_ready queued the submit; the deferral comes before that submit runs.
    expect(
      await q(
        "SELECT 1 FROM outbox WHERE topic = 'workflow.submit' AND payload ->> 'applicationId' = $1",
        [id],
      ),
    ).toHaveLength(1);
    await move(id, 'defer_send');
    expect(await run(id)).toBe('skipped');
    expect(launches).toBe(0);
    expect(await head(id)).toEqual({ state: 'auto_ready', lane: 'auto', waiting: true });
    expect(await events(id, 'start_submit')).toBe(0);
    expect(await q('SELECT 1 FROM auto_attempts WHERE application_id = $1', [id])).toHaveLength(0);
    // The deferral queued the later-day submit, which can not be claimed before send_after.
    expect(
      await q(
        `SELECT o.available_at = a.send_after AS at_day, o.available_at > now() AS later
           FROM outbox o JOIN applications a ON a.id = (o.payload ->> 'applicationId')::uuid
          WHERE o.topic = 'workflow.submit' AND a.id = $1 ORDER BY o.available_at NULLS FIRST`,
        [id],
      ),
    ).toEqual([
      { at_day: null, later: null },
      { at_day: true, later: true },
    ]);
    // The next day: the wait is over (the test moves the clock by moving the stored time, which
    // only a session that bypasses the guard trigger can do), and that submit launches a runner.
    const c = await tdb.pool.connect();
    try {
      await c.query('SET session_replication_role = replica');
      await c.query(
        "UPDATE applications SET send_after = now() - interval '1 minute' WHERE id = $1",
        [id],
      );
    } finally {
      await c.query('SET session_replication_role = DEFAULT');
      c.release();
    }
    await run(id);
    expect(launches).toBe(1);
  });

  it('T-956 AC 3: a click refused with a wait leaves the application waiting in Auto: no retry, no review', async () => {
    launches = 0;
    atClick = (id) => move(id, 'defer_send').then(() => undefined);
    const id = await newApp();
    expect(await run(id)).toBe('skipped');
    expect(launches).toBe(1);
    expect(await head(id)).toEqual({ state: 'auto_ready', lane: 'auto', waiting: true });
    expect(await events(id, 'demote_lane')).toBe(0);
  });

  it('T-956 part 6 (W2 on #899): a last attempt that dies after the gate deferred the send leaves it waiting, not in review', async () => {
    launches = 0;
    dies = { clickFrom: 2 };
    atClick = (id) => move(id, 'defer_send').then(() => undefined);
    try {
      const id = await newApp();
      expect(await run(id)).toBe('skipped');
      expect(launches).toBe(2);
      expect(await head(id)).toEqual({ state: 'auto_ready', lane: 'auto', waiting: true });
      expect(await events(id, 'demote_lane')).toBe(0);
    } finally {
      dies = null;
    }
  });

  it('a click the gate sent to review is not moved a second time', async () => {
    launches = 0;
    atClick = (id) => move(id, 'demote_lane').then(() => undefined);
    const id = await newApp();
    expect(await run(id)).toBe('skipped');
    expect(launches).toBe(1);
    expect(await head(id)).toEqual({ state: 'awaiting_review', lane: 'one_tap', waiting: false });
    expect(await events(id, 'demote_lane')).toBe(1);
  });
});

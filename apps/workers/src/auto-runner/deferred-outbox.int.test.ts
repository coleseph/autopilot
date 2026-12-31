/**
 * T-956 part 6 (W3's condition on #899): a deferred send goes out through the real consumer. Real
 * Postgres, the outbox dispatcher, the `workflow.submit` handler of production
 * (`autoAttemptHandler`) and the `auto.attempt` workflow on DBOS in-process; only the runner
 * launcher is a fake. Before its day the delayed row cannot be claimed and nothing launches; on
 * its day the dispatcher delivers it, the workflow runs under the row's key, and one runner starts.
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
import { drainOutboxOnce, type OutboxHandlers } from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import type { RunnerLauncher } from './attempt.js';
import { autoAttemptHandler, registerAutoAttempt } from './workflow.js';

const it = originIt(vitestIt);
const U = randomUUID();
const HOST = 'boards.greenhouse.io';

describe.skipIf(DATABASE_URL === undefined)('T-956 a deferred send through the outbox', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerAutoAttempt>;
  let handlers: OutboxHandlers;
  let jobId = '';
  const launched: string[] = [];

  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;
  const sys = {
    scope: 'workflow_step' as const,
    userId: U,
    reason: 'test',
    trace: testTraceOrigin(),
  };
  /** A runner that takes its bundle and reports a click the gate refused, with no reasons. */
  const launcher: RunnerLauncher = {
    launch: async (req) => {
      launched.push(req.applicationId);
      const p = parseAttemptToken(req.token);
      if (p === null) throw new Error('bad token');
      await data.withSystemTx(sys, (tx) => claimBundle(tx, p));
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
  /** The application's `workflow.submit` rows, oldest first. */
  const rows = (id: string) =>
    q<{ key: string; status: string; delayed: boolean }>(
      `SELECT idempotency_key AS key, status, available_at IS NOT NULL AS delayed FROM outbox
        WHERE topic = 'workflow.submit' AND payload ->> 'applicationId' = $1
        ORDER BY available_at NULLS FIRST`,
      [id],
    );
  /** Joins the run the dispatcher started for this row and returns its result. */
  const resultOf = (id: string, key: string) =>
    workflow.run({ userId: U, applicationId: id }, { workflowId: key });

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
    configureEngine({
      systemDatabaseUrl: new URL(`/${tdb.name}`, DATABASE_URL).href,
      logLevel: 'error',
    });
    workflow = registerAutoAttempt({
      data,
      launcher,
      autoAvailable: () => Promise.resolve(true),
      autoKilled: () => Promise.resolve(false),
    });
    handlers = { 'workflow.submit': autoAttemptHandler(workflow) };
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('nothing launches before the day; on the day the delayed row starts the workflow and one runner', async () => {
    const id =
      (
        await q<{ id: string }>(
          "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'auto', 'greenhouse', $2) RETURNING id",
          [U, jobId],
        )
      )[0]?.id ?? '';
    await data.withUserTx(U, async (tx) => {
      for (const event of ['start_draft', 'draft_ready', 'route_to_lane', 'defer_send'] as const)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: event === 'defer_send' ? 'worker:auto_runner' : 'system',
          ...(event === 'defer_send' ? { reason: 'daily_limit' } : {}),
          trace: testTraceOrigin(),
        });
    });
    const [first, delayed] = await rows(id);
    expect([first?.delayed, delayed?.delayed]).toEqual([false, true]);

    // Before the day: the dispatcher delivers only the row queued on entering auto_ready, and
    // its workflow launches nothing because the application waits.
    expect(await drainOutboxOnce(data, handlers)).toEqual({ delivered: 1, failed: 0 });
    expect(await resultOf(id, first?.key ?? '')).toBe('skipped');
    expect(await drainOutboxOnce(data, handlers)).toEqual({ delivered: 0, failed: 0 });
    expect(launched).toEqual([]);
    expect((await rows(id)).map((r) => r.status)).toEqual(['delivered', 'pending']);

    // The day comes (the test moves the stored times, which only a session that bypasses the
    // guard trigger can do).
    const c = await tdb.pool.connect();
    try {
      await c.query('SET session_replication_role = replica');
      await c.query(
        "UPDATE applications SET send_after = now() - interval '1 minute' WHERE id = $1",
        [id],
      );
      await c.query(
        "UPDATE outbox SET available_at = now() - interval '1 minute' WHERE idempotency_key = $1",
        [delayed?.key],
      );
    } finally {
      await c.query('SET session_replication_role = DEFAULT');
      c.release();
    }
    expect(await drainOutboxOnce(data, handlers)).toEqual({ delivered: 1, failed: 0 });
    expect(await resultOf(id, delayed?.key ?? '')).toBe('skipped');
    expect(launched).toEqual([id]);
    expect(await q('SELECT 1 FROM auto_attempts WHERE application_id = $1', [id])).toHaveLength(1);
    // Delivered again (an admin requeue, a lost settle), the same key joins the same run.
    await handlers['workflow.submit']?.({
      id: randomUUID(),
      userId: U,
      topic: 'workflow.submit',
      payload: { userId: U, applicationId: id, lane: 'auto' },
      idempotencyKey: delayed?.key ?? '',
      attempts: 1,
      leaseId: randomUUID(),
    });
    expect(await resultOf(id, delayed?.key ?? '')).toBe('skipped');
    expect(launched).toEqual([id]);
  }, 120_000);
});

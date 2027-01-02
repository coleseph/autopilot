/** T-957 AC 5 (server half) against real Postgres: a browser that went silent. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyTransition, type DataAccessHandle } from '@autopilot/db';
import {
  browserAttempt,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  seedQueuedAuto,
  seedSendablePosting,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runExtensionSweep } from './extension-sweep.js';

const it = originIt(vitestIt);
const A = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-957 silent browser sends', () => {
  let tdb: TestDatabase;
  let worker: DataAccessHandle;
  let seeded = { jobId: '', profileId: '' };
  const q = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(sql, args)).rows;

  /** An application a browser holds: `clicked` after the go-ahead, else before the permit. */
  const held = async (clicked: boolean, minutesAgo: number) => {
    const id = await seedQueuedAuto(tdb.pool, { userId: A, ...seeded });
    const events = ['start_draft', 'draft_ready', 'route_to_lane', 'start_submit'] as const;
    await worker.withUserTx(A, async (tx) => {
      for (const event of clicked ? events : events.slice(0, 3))
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    const attempt = await browserAttempt(tdb.pool, A, id, 'permit_issued');
    await q('ALTER TABLE auto_attempts DISABLE TRIGGER USER');
    await q(
      `UPDATE auto_attempts SET expires_at = now() + make_interval(mins => 15 - $2),
              state = CASE WHEN $3 THEN 'submit_intent' ELSE state END,
              submit_intent_at = CASE WHEN $3 THEN now() - make_interval(mins => $2) END
        WHERE id = $1`,
      [attempt, minutesAgo, clicked],
    );
    await q('ALTER TABLE auto_attempts ENABLE TRIGGER USER');
    return { id, attempt };
  };
  const stateOf = async (s: { id: string; attempt: string }) =>
    (
      await q<{ app: string; attempt: string }>(
        'SELECT a.state AS app, t.state AS attempt FROM applications a, auto_attempts t WHERE a.id = $1 AND t.id = $2',
        [s.id, s.attempt],
      )
    )[0];
  const resultOf = async (s: { attempt: string }) =>
    (await q<{ result: unknown }>('SELECT result FROM auto_attempts WHERE id = $1', [s.attempt]))[0]
      ?.result;
  const sweep = () => runExtensionSweep({ data: worker, log: { info: () => undefined } });

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    worker = await loginDataAccess(tdb, 'worker');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_sweep', 's@x.test')", [
      A,
    ]);
    seeded = await seedSendablePosting(tdb.pool, {
      userId: A,
      jobUrl: 'https://boards.greenhouse.io/acme/jobs/123',
      termsFlags: TEST_TERMS_FLAGS,
    });
  });
  afterAll(async () => {
    await worker.close();
    await tdb.drop();
  });

  it('T-957 AC 5: a send with no report after 15 minutes becomes "check this one", once', async () => {
    const s = await held(true, 16);
    expect(await sweep()).toEqual({ unclear: 1, expired: 0 });
    expect(await stateOf(s)).toEqual({ app: 'needs_you', attempt: 'settled' });
    expect(await resultOf(s)).toEqual({ outcome: 'unclear' });
    expect(await q('SELECT reason FROM needs_you_items WHERE application_id = $1', [s.id])).toEqual(
      [{ reason: 'outcome_unknown' }],
    );
    expect(await sweep()).toEqual({ unclear: 0, expired: 0 });
  });

  it('a browser that died before the go-ahead costs the application nothing', async () => {
    const s = await held(false, 16);
    expect(await sweep()).toEqual({ unclear: 0, expired: 1 });
    expect(await stateOf(s)).toEqual({ app: 'auto_ready', attempt: 'expired' });
    expect(await resultOf(s)).toEqual({ outcome: 'lost' });
  });

  it('a send that is still young is left alone', async () => {
    const s = await held(true, 10);
    expect(await sweep()).toEqual({ unclear: 0, expired: 0 });
    expect(await stateOf(s)).toEqual({ app: 'submitting', attempt: 'submit_intent' });
  });
});

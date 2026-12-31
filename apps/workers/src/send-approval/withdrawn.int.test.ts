/**
 * T-955 AC 2 (D9, D10, condition 7): withdrawing the approval stops every queued send within 30 seconds, and a send
 * already past its click is left alone. Real Postgres; the step runs through the outbox dispatcher on the worker
 * login, as in production. The API half (the route enqueues the step in the same transaction) is covered in
 * apps/api/src/send-approval.
 */
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION, type SendScope } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  applyTransition,
  enqueueOutbox,
  writeGrant,
  writeWithdraw,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer, originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { sendApprovalWithdrawnHandler } from './withdrawn.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('send approval withdrawn step (T-955)', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  const user = randomUUID();
  let profileId = '';
  let jobId = '';

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const scope = (): SendScope => ({
    profileIds: [profileId],
    dailyLimit: 5,
    minFit: 50,
    excludedCompanyIds: [],
    answerGroups: ['contact'],
  });
  const grant = () =>
    app.withUserTx(user, (tx) =>
      writeGrant(tx, user, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: scope(),
        client: 'web',
        at: new Date(),
      }),
    );
  /** What the withdraw route does in one transaction: the row, and the step for the queue. */
  const withdraw = () =>
    app.withUserTx(user, async (tx) => {
      await writeWithdraw(tx, user, new Date());
      await enqueueOutbox(tx, {
        userId: user,
        topic: 'send_approval.withdrawn',
        payload: { userId: user },
        trace: testTraceOrigin(),
        idempotencyKey: `send_approval.withdrawn:${randomUUID()}`,
      });
    });
  /** An application walked through the state machine to `auto_ready`, or on to `submitting` (a click already made). */
  const newApp = async (state: 'auto_ready' | 'submitting') => {
    const id = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'auto', 'greenhouse') RETURNING id",
        [user, jobId],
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
  const drain = () =>
    drainOutboxOnce(
      worker,
      { 'send_approval.withdrawn': sendApprovalWithdrawnHandler(worker) },
      50,
      { error: () => undefined },
    );

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'withdrawn@x.test',
    ]);
    // T-998: the gate refuses every automatic send until the person has said who they work for now.
    await tdb.pool.query("INSERT INTO employer_answers (user_id, kind) VALUES ($1, 'none')", [
      user,
    ]);
    profileId = (
      await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'main') RETURNING id",
        [user],
      )
    )[0]?.id as string;
    jobId = (
      await q<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-wd') RETURNING id",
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

  it('T-955 AC 2: withdrawing moves every queued send to review within 30 s and leaves the one already sending', async () => {
    await grant();
    const queued = [
      await newApp('auto_ready'),
      await newApp('auto_ready'),
      await newApp('auto_ready'),
    ];
    const sending = await newApp('submitting');
    const startedAt = Date.now();
    await withdraw();
    const res = await drain();
    expect(res.failed).toBe(0);
    for (const id of queued) expect(await stateOf(id)).toBe('awaiting_review');
    expect(await stateOf(sending)).toBe('submitting');
    expect(Date.now() - startedAt).toBeLessThan(30_000);
    const events = await q<{ reason: string }>(
      "SELECT reason FROM application_events WHERE application_id = ANY($1) AND event = 'demote_lane'",
      [queued],
    );
    expect(events.map((e) => e.reason)).toEqual([
      'send_approval_withdrawn',
      'send_approval_withdrawn',
      'send_approval_withdrawn',
    ]);
  });

  it('T-955 AC 2: a grant made before the step runs keeps the queue as it is (condition 9)', async () => {
    await grant();
    const id = await newApp('auto_ready');
    await withdraw();
    await grant();
    await drain();
    expect(await stateOf(id)).toBe('auto_ready');
  });
});

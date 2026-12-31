/**
 * T-956 part 6: the recovery of applications left in `drafted`, on real Postgres with the outbox
 * dispatcher, the production `workflow.prepare_answers` handler and DBOS in-process. The rig's
 * application has no profile and its job no form, so a placement that succeeds is by hand
 * (`manual_prep`) and one that goes to review unprepared is `awaiting_review`.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { applyTransition, resolveNeedsYouItem, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { prepareAnswersHandler, registerPrepareAnswers } from '../answers/workflow.js';
import { drainOutboxOnce, type OutboxHandlers } from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { runDraftedRecovery } from './recovery.js';

const it = originIt(vitestIt);
const ZERO = { queued: 0, queued_unprepared: 0, raised: 0, recent: 0, moved: 0 };

describe.skipIf(DATABASE_URL === undefined)('T-956 recovery of stuck drafted applications', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let prepare: ReturnType<typeof registerPrepareAnswers>;
  let handlers: OutboxHandlers;
  const user = randomUUID();
  const other = randomUUID();
  let job = '';
  /** While true the `place` step throws, as a database that refuses it would. */
  let placeFails = false;
  const logged: { event: string; applicationId: unknown; outcome: unknown }[] = [];

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  /** Statements only a session that bypasses the guard triggers can run (moving stored times). */
  const asOwner = async (text: string, values: unknown[]) => {
    const c = await tdb.pool.connect();
    try {
      await c.query('SET session_replication_role = replica');
      await c.query(text, values);
    } finally {
      await c.query('SET session_replication_role = DEFAULT');
      c.release();
    }
  };
  /** A drafted application of `owner`, as a run that stopped before placing leaves it. */
  const drafted = async (owner = user) => {
    const id = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
        [owner, job],
      )
    )[0]?.id as string;
    await data.withUserTx(owner, async (tx) => {
      for (const event of ['start_draft', 'draft_ready'] as const)
        await applyTransition(tx, {
          applicationId: id,
          event,
          actor: 'system',
          trace: testTraceOrigin(),
        });
    });
    return id;
  };
  /** Forty minutes pass for this application: its last change and its recovery rows grow older. */
  const later = async (id: string) => {
    await asOwner(
      "UPDATE applications SET updated_at = updated_at - interval '40 minutes' WHERE id = $1",
      [id],
    );
    await asOwner(
      "UPDATE outbox SET created_at = created_at - interval '40 minutes' WHERE payload->>'applicationId' = $1",
      [id],
    );
  };
  /** The recovery's rows of an application, oldest first. */
  const tries = (id: string) =>
    q<{ key: string; status: string; unprepared: boolean | null }>(
      `SELECT split_part(idempotency_key, ':', 2) || ':' || split_part(idempotency_key, ':', 3) AS key,
              status, (payload->>'mode' = 'unprepared') AS unprepared
         FROM outbox WHERE payload->>'applicationId' = $1 AND idempotency_key LIKE '%:recover:%'
        ORDER BY idempotency_key`,
      [id],
    );
  /** A run that ended in an error leaves its row delivered: the dispatcher started the workflow. */
  const ranAndFailed = (id: string) =>
    q("UPDATE outbox SET status = 'delivered' WHERE payload->>'applicationId' = $1", [id]);
  const head = async (id: string) =>
    (
      await q<{ state: string; lane: string; reasons: string[] | null; at: string }>(
        'SELECT state, lane, placement_reasons AS reasons, updated_at::text AS at FROM applications WHERE id = $1',
        [id],
      )
    )[0];
  const run = () =>
    runDraftedRecovery({
      data,
      log: {
        error: (event, fields) => {
          logged.push({ event, applicationId: fields?.applicationId, outcome: fields?.outcome });
        },
      },
    });
  const drain = () => drainOutboxOnce(data, handlers);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const id of [user, other])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@x.test`,
      ]);
    job = (
      await q<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-rec') RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS)],
      )
    )[0]?.id as string;
    const inner = await loginDataAccess(tdb, 'worker', { max: 6 });
    data = {
      ...inner,
      withUserTx: (u, fn) => inner.withUserTx(u, fn),
      withSystemTxIfAny: (req, fn, count) => inner.withSystemTxIfAny(req, fn, count),
      withGlobalReadTx: (fn) => inner.withGlobalReadTx(fn),
      withSystemTx: (req, fn) =>
        placeFails && req.reason === 'draft place'
          ? Promise.reject(new Error('place refused'))
          : inner.withSystemTx(req, fn),
      close: () => inner.close(),
    };
    configureEngine({
      systemDatabaseUrl: new URL(`/${tdb.name}`, DATABASE_URL).href,
      logLevel: 'error',
    });
    prepare = registerPrepareAnswers({
      data,
      gateway: {} as never,
      matcher: { match: () => Promise.resolve({ kind: 'unknown' }) },
      routeOpen: () => Promise.resolve(false),
    } as never);
    handlers = { 'workflow.prepare_answers': prepareAnswersHandler(prepare) };
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('kill test: a place step that fails for good leaves the application drafted; the recovery queues its preparation once and it is placed', async () => {
    const id = await drafted();
    const theirs = await drafted(other);
    placeFails = true;
    await expect(
      prepare.run({ applicationId: id, userId: user }, { workflowId: `prep-${randomUUID()}` }),
    ).rejects.toThrow();
    placeFails = false;
    expect((await head(id))?.state).toBe('drafted');
    // Not yet half an hour: nothing is found.
    expect(await run()).toEqual(ZERO);
    await later(id);
    await later(theirs);
    const before = await head(id);
    logged.length = 0;
    expect(await run()).toEqual({ ...ZERO, queued: 2 });
    expect(logged).toHaveLength(2);
    expect(logged).toContainEqual({
      event: METRIC_EVENTS.draftedStuck,
      applicationId: id,
      outcome: 'queued',
    });
    // Queueing moved nothing on the application, and a second run finds its pending row.
    expect(await head(id)).toEqual(before);
    expect(await run()).toEqual(ZERO);
    expect(await tries(id)).toEqual([{ key: 'recover:1', status: 'pending', unprepared: null }]);
    expect(await tries(theirs)).toHaveLength(1);
    expect(await drain()).toEqual({ delivered: 2, failed: 0 });
    await prepare.run({ applicationId: id, userId: user }, { workflowId: `prep-${randomUUID()}` });
    expect((await head(id))?.state).toBe('manual_prep');
  }, 180_000);

  it('a dead preparation row is found, and a try still under way is not doubled', async () => {
    const id = await drafted();
    await q(
      "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES ($1, 'workflow.prepare_answers', jsonb_build_object('applicationId', $2::text, 'userId', $1::uuid::text), $3, 'dead')",
      [user, id, `${randomUUID()}:workflow.prepare_answers`],
    );
    await later(id);
    expect(await run()).toEqual({ ...ZERO, queued: 1 });
    // The try was delivered a moment ago and its run may still be going.
    await ranAndFailed(id);
    logged.length = 0;
    expect(await run()).toEqual({ ...ZERO, recent: 1 });
    expect(logged).toEqual([]);
    expect(await tries(id)).toHaveLength(1);
  });

  it('the third try goes to review unprepared through the one writer', async () => {
    const id = await drafted();
    for (const n of [1, 2]) {
      await later(id);
      expect(await run()).toMatchObject({ queued: 1 });
      expect(await tries(id)).toHaveLength(n);
      await ranAndFailed(id);
    }
    await later(id);
    expect(await run()).toMatchObject({ queued: 0, queued_unprepared: 1 });
    expect((await tries(id)).map((t) => [t.key, t.unprepared])).toEqual([
      ['recover:1', null],
      ['recover:2', null],
      ['recover:3', true],
    ]);
    expect(await drain()).toMatchObject({ failed: 0 });
    const key = (
      await q<{ k: string }>(
        "SELECT idempotency_key AS k FROM outbox WHERE payload->>'applicationId' = $1 AND idempotency_key LIKE '%:recover:3'",
        [id],
      )
    )[0]?.k as string;
    expect(
      await prepare.run({ applicationId: id, userId: user, unprepared: true }, { workflowId: key }),
    ).toEqual({ status: 'skipped', reason: 'failed' });
    expect(await head(id)).toMatchObject({
      state: 'awaiting_review',
      lane: 'one_tap',
      reasons: ['policy_input_invalid'],
    });
  });

  it('still drafted after three tries: the person is told once, and their done places it', async () => {
    const id = await drafted();
    for (let n = 0; n < 3; n += 1) {
      await later(id);
      await run();
      await ranAndFailed(id);
    }
    await later(id);
    logged.length = 0;
    expect(await run()).toMatchObject({ raised: 1, queued: 0, queued_unprepared: 0 });
    expect(logged).toEqual([
      { event: METRIC_EVENTS.draftedStuck, applicationId: id, outcome: 'raised' },
    ]);
    expect((await head(id))?.state).toBe('needs_you');
    expect(
      await q(
        "SELECT actor, reason FROM application_events WHERE application_id = $1 AND event = 'raise_needs_you'",
        [id],
      ),
    ).toEqual([{ actor: 'worker:drafted_recovery', reason: 'draft_failed' }]);
    const items = await q<{ id: string; reason: string }>(
      'SELECT id, reason FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
    expect(items.map((i) => i.reason)).toEqual(['preparation_failed']);
    expect(
      await q(
        "SELECT actor, reason FROM audit_events WHERE action = 'application.drafted_recovery.raised' AND target_id = $1",
        [id],
      ),
    ).toEqual([{ actor: 'system:drafted_recovery', reason: 'policy' }]);
    expect(await tries(id)).toHaveLength(3);
    // Nothing more happens while it waits for the person.
    await later(id);
    logged.length = 0;
    expect(await run()).toMatchObject({ raised: 0, queued: 0, queued_unprepared: 0 });
    expect(logged).toEqual([]);
    // The person presses done: back to drafted with a preparation queued, which places it.
    await data.withUserTx(user, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId: items[0]?.id as string,
        actor: `user:${user}`,
        trace: testTraceOrigin(),
        resolution: { action: 'done' },
      }),
    );
    expect((await head(id))?.state).toBe('drafted');
    const row = await q<{ k: string }>(
      "SELECT idempotency_key AS k FROM outbox WHERE payload->>'applicationId' = $1 AND status = 'pending' AND topic = 'workflow.prepare_answers'",
      [id],
    );
    expect(row).toHaveLength(1);
    expect(await drain()).toMatchObject({ failed: 0 });
    await prepare.run({ applicationId: id, userId: user }, { workflowId: row[0]?.k as string });
    expect((await head(id))?.state).toBe('manual_prep');
  });

  it('two preparations of one drafted application at once place it once', async () => {
    const id = await drafted();
    const both = await Promise.all(
      [1, 2].map(() =>
        prepare.run({ applicationId: id, userId: user }, { workflowId: `prep-${randomUUID()}` }),
      ),
    );
    expect(both).toHaveLength(2);
    expect((await head(id))?.state).toBe('manual_prep');
    expect(
      await q(
        "SELECT 1 FROM application_events WHERE application_id = $1 AND from_state = 'drafted' AND to_state <> 'drafted'",
        [id],
      ),
    ).toHaveLength(1);
  });
});

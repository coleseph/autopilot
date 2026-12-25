/**
 * T-810 journey 6 (b): a dead `workflow.draft` row tells the user. Real Postgres on the worker
 * login; the hook runs through the dispatcher exactly as in production (no workflow engine: the
 * handler that fails is the DBOS start). Watchdog conditions: transition only, the row's trace,
 * an audit row with ids and codes only, one item however often the row dies, stale rows write
 * nothing.
 */
import { randomUUID } from 'node:crypto';
import {
  applyTransition,
  OUTBOX_MAX_ATTEMPTS,
  resolveNeedsYouItem,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { withWorkflowTrace } from '@autopilot/observability';
import { installTestTracer } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createOutboxDispatcher, drainOutboxOnce } from '../workflows/dispatcher.js';
import { draftDeadHook, raiseDeadDraft } from './dead.js';
import { draftStartEventId } from './workflow.js';

import { originIt } from '@autopilot/observability/testing';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const it = originIt(vitestIt);
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

describe.skipIf(DATABASE_URL === undefined)('dead workflow.draft delivery (T-810)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  let job = '';

  const q = async <T extends object>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;

  /** A matched application the user queues: one `queue` event and its workflow.draft row. */
  const queuedApp = async () => {
    const id = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'matched', 'one_tap', 'greenhouse') RETURNING id",
        [user, job],
      )
    )[0]?.id as string;
    await data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'queue',
        actor: `user:${user}`,
        trace: testTraceOrigin(TRACE_ID),
      }),
    );
    return id;
  };
  /** The application's workflow.draft rows, oldest first, as the dispatcher would claim them. */
  const draftRows = async (applicationId: string): Promise<OutboxMessage<'workflow.draft'>[]> =>
    (
      await q<{ id: string; payload: OutboxMessage<'workflow.draft'>['payload']; key: string }>(
        "SELECT id, payload, idempotency_key AS key FROM outbox WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $1 ORDER BY created_at, id",
        [applicationId],
      )
    ).map((r) => ({
      id: r.id,
      userId: user,
      topic: 'workflow.draft',
      payload: r.payload,
      idempotencyKey: r.key,
      attempts: OUTBOX_MAX_ATTEMPTS,
      leaseId: randomUUID(),
    }));
  const hook = (m: OutboxMessage<'workflow.draft'>) =>
    withWorkflowTrace(m.payload.trace, 'test dead hook', m.idempotencyKey, () =>
      raiseDeadDraft(data, m),
    );
  const state = async (id: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state;
  const openItems = (id: string) =>
    q<{ id: string; reason: string; workflow_id: string | null }>(
      'SELECT id, reason, workflow_id FROM needs_you_items WHERE application_id = $1 AND resolved_at IS NULL',
      [id],
    );
  const raised = (id: string) =>
    q<{ actor: string; reason: string; trace_id: string | null }>(
      "SELECT actor, reason, trace_id FROM application_events WHERE application_id = $1 AND event = 'raise_needs_you' ORDER BY created_at, id",
      [id],
    );
  const audits = (id: string) =>
    q<{ actor: string; target_type: string; reason: string; trace_id: string | null }>(
      "SELECT actor, target_type, reason, trace_id FROM audit_events WHERE action = 'outbox.dead.raised' AND target_id = $1",
      [id],
    );
  const resolve = async (itemId: string) =>
    data.withUserTx(user, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId,
        actor: `user:${user}`,
        trace: testTraceOrigin(),
        resolution: { action: 'done' },
      }),
    );

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'dead@x.test',
    ]);
    job = (
      await q<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-dead') RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS)],
      )
    )[0]?.id as string;
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('the row key names the queue event that wrote it', async () => {
    const id = await queuedApp();
    const [row] = await draftRows(id);
    const ev = await q<{ id: string }>(
      "SELECT id FROM application_events WHERE application_id = $1 AND event = 'queue'",
      [id],
    );
    expect(draftStartEventId(row?.idempotencyKey ?? '')).toBe(ev[0]?.id);
    expect(draftStartEventId('x:workflow.draft')).toBeNull();
    expect(draftStartEventId(`${randomUUID()}:workflow.submit`)).toBeNull();
  });

  it('the last failed delivery moves the application to needs_you with one item (dispatcher)', async () => {
    const id = await queuedApp();
    await tdb.pool.query(
      "UPDATE outbox SET attempts = $1 WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $2",
      [OUTBOX_MAX_ATTEMPTS - 1, id],
    );
    // The DBOS start failing is the handler failing (journey 6 revokes the insert grant).
    await drainOutboxOnce(
      data,
      { 'workflow.draft': () => Promise.reject(Object.assign(new Error('x'), { code: '42501' })) },
      50,
      { error: () => undefined },
    );
    // drainOutboxOnce has no dead hooks: the row is dead and nothing told the user (today's gap).
    expect(await state(id)).toBe('queued');
    expect(await openItems(id)).toEqual([]);

    await tdb.pool.query(
      "UPDATE outbox SET status = 'pending', attempts = $1, available_at = now() WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $2",
      [OUTBOX_MAX_ATTEMPTS - 1, id],
    );
    const d = createOutboxDispatcher(
      data,
      { 'workflow.draft': () => Promise.reject(new TypeError('boom')) },
      { deadHooks: { 'workflow.draft': draftDeadHook(data) }, log: { error: () => undefined } },
    );
    await d.pump();
    await d.settled();
    const status = await q<{ status: string }>(
      "SELECT status FROM outbox WHERE topic = 'workflow.draft' AND payload->>'applicationId' = $1",
      [id],
    );
    expect(status).toEqual([{ status: 'dead' }]);
    expect(await state(id)).toBe('needs_you');
    expect(await openItems(id)).toMatchObject([{ reason: 'delivery_failed', workflow_id: null }]);
    // Through core/state-machine.transition, by the outbox worker, inside the row's trace.
    expect(await raised(id)).toEqual([
      { actor: 'worker:outbox', reason: 'draft_failed', trace_id: TRACE_ID },
    ]);
    expect(await audits(id)).toEqual([
      {
        actor: 'system:outbox',
        target_type: 'application',
        reason: 'policy',
        trace_id: TRACE_ID,
      },
    ]);
    const notify = await q<{ topic: string }>(
      "SELECT topic FROM outbox WHERE topic = 'notify.needs_you' AND payload->>'applicationId' = $1",
      [id],
    );
    expect(notify).toHaveLength(1);
  });

  it('a requeued row that dies again changes nothing: one item, one event, one audit', async () => {
    const id = await queuedApp();
    const [row] = await draftRows(id);
    if (row === undefined) throw new Error('no row');
    expect(await hook(row)).toBe('raised');
    expect(await hook(row)).toBe('moved');
    expect(await openItems(id)).toHaveLength(1);
    expect(await raised(id)).toHaveLength(1);
    expect(await audits(id)).toHaveLength(1);
  });

  it('after the user retries, the old row is stale and a new row that dies upserts one item', async () => {
    const id = await queuedApp();
    const [first] = await draftRows(id);
    if (first === undefined) throw new Error('no row');
    expect(await hook(first)).toBe('raised');
    const [item] = await openItems(id);
    await resolve(item?.id as string);
    // "Done" resumes the application where it waited, which asks for a new draft.
    expect(await state(id)).toBe('queued');
    const rows = await draftRows(id);
    expect(rows).toHaveLength(2);
    // An admin requeue of the old dead row, dying again: superseded, so nothing is written.
    expect(await hook(first)).toBe('superseded');
    expect(await state(id)).toBe('queued');
    expect(await openItems(id)).toEqual([]);
    // The new attempt dies too: one open item again, never two.
    expect(await hook(rows[1] as OutboxMessage<'workflow.draft'>)).toBe('raised');
    expect(await openItems(id)).toHaveLength(1);
    expect(await hook(rows[1] as OutboxMessage<'workflow.draft'>)).toBe('moved');
    expect(await openItems(id)).toHaveLength(1);
  });

  it('an application the user already moved is left alone', async () => {
    const id = await queuedApp();
    const [row] = await draftRows(id);
    if (row === undefined) throw new Error('no row');
    await data.withUserTx(user, (tx) =>
      applyTransition(tx, {
        applicationId: id,
        event: 'withdraw',
        actor: `user:${user}`,
        trace: testTraceOrigin(),
      }),
    );
    expect(await hook(row)).toBe('moved');
    expect(await state(id)).toBe('withdrawn');
    expect(await openItems(id)).toEqual([]);
    expect(await audits(id)).toEqual([]);
  });
});

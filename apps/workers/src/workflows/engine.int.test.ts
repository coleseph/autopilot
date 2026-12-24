/**
 * T-107 in-process engine tests (real Postgres 16 + DBOS): outbox dispatch
 * starts workflows exactly once, the ghost timer fires, and a human wait
 * (needs_you) resumes when the user answers.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { listOpenNeedsYou, resolveNeedsYouItem, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from './define.js';
import { drainOutboxOnce, forwardNeedsYouResolution, startsWorkflow } from './dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from './engine.js';
import { registerGhostTimer } from './ghost.js';
import { NEEDS_YOU_TOPIC, transitionStep, waitForUser } from './steps.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-107 engine', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let ghost: ReturnType<typeof registerGhostTimer>;
  let needsYou: WorkflowDefinition<{ applicationId: string; userId: string }>;
  const user = randomUUID();
  const actor = `user:${user}` as const;

  const newApp = async (state: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, $2, 'one_tap', 'greenhouse') RETURNING id",
        [user, state],
      )
    ).rows[0]?.id as string;
  const stateOf = async (id: string) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const walk = async (id: string, events: string[]) => {
    const { applyTransition } = await import('@autopilot/db');
    if (events.includes('submit_succeeded')) await insertTestSnapshot(tdb.pool, user, id);
    for (const event of events) {
      await data.withUserTx(user, (tx) =>
        applyTransition(tx, {
          applicationId: id,
          event: event as never,
          actor,
          trace: testTraceOrigin(),
        }),
      );
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'e@x.test',
    ]);
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    ghost = registerGhostTimer(data, { msPerDay: 5 });
    needsYou = defineWorkflow(
      'test.needs_you',
      z.object({ applicationId: z.uuid(), userId: z.uuid() }),
      async (input) => {
        const outcome = await waitForUser(data, {
          ...input,
          worker: 'test',
          reason: 'missing_answer',
          timeoutSeconds: 30,
        });
        if (outcome === 'resolved') {
          await transitionStep(data, 'draft_ready', {
            ...input,
            event: 'draft_ready',
            worker: 'test',
          });
        }
        return outcome;
      },
    );
    await launchEngine();
  });
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('dispatches the ghost timer once per outbox row, and it ghosts a silent application', async () => {
    const id = await newApp('queued');
    await walk(id, [
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'approve',
      'start_submit',
      'submit_succeeded',
    ]);
    const handlers = {
      'workflow.ghost_timer': startsWorkflow('workflow.ghost_timer', ghost, (p) => ({
        applicationId: p.applicationId,
        userId: p.userId,
        days: p.days,
      })),
    };
    const first = await drainOutboxOnce(data, handlers);
    expect(first.delivered).toBe(1);

    // Re-deliver the same row (as after a lease expiry): the workflow id dedupes it.
    await tdb.pool.query(
      "UPDATE outbox SET status = 'pending', available_at = now() WHERE topic = 'workflow.ghost_timer'",
    );
    expect((await drainOutboxOnce(data, handlers)).delivered).toBe(1);
    const key = (
      await tdb.pool.query<{ k: string }>(
        "SELECT idempotency_key AS k FROM outbox WHERE topic = 'workflow.ghost_timer'",
      )
    ).rows[0]?.k as string;
    await DBOS.retrieveWorkflow(key).getResult();
    const runs = await tdb.pool.query(
      'SELECT 1 FROM dbos.workflow_status WHERE workflow_uuid = $1',
      [key],
    );
    expect(runs.rowCount).toBe(1);
    expect(await stateOf(id)).toBe('ghosted');
    const ghostEvents = await tdb.pool.query(
      "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'ghost_timeout'",
      [id],
    );
    expect(ghostEvents.rowCount).toBe(1);
  });

  it('the ghost timer does nothing if the application moved on', async () => {
    const id = await newApp('queued');
    await walk(id, [
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'approve',
      'start_submit',
      'submit_succeeded',
      'rejected',
    ]);
    const out = await ghost.run(
      { applicationId: id, userId: user, days: 1 },
      { workflowId: `g-${randomUUID()}` },
    );
    expect(out).toMatchObject({ kind: 'not_applicable' });
    expect(await stateOf(id)).toBe('rejected');
  });

  it('waits for the user in needs_you and resumes when they answer', async () => {
    const id = await newApp('queued');
    await walk(id, ['start_draft']);
    const wf = `ny-${randomUUID()}`;
    await needsYou.start({ applicationId: id, userId: user }, { workflowId: wf });
    for (let i = 0; i < 100 && (await stateOf(id)) !== 'needs_you'; i += 1)
      await new Promise((r) => setTimeout(r, 50));
    expect(await stateOf(id)).toBe('needs_you');
    await DBOS.send(wf, 'resolved', NEEDS_YOU_TOPIC);
    expect(await DBOS.retrieveWorkflow(wf).getResult()).toBe('resolved');
    expect(await stateOf(id)).toBe('drafted');
  });

  it('T-410: resolving the queue item resumes the waiting workflow through the outbox (AC 1)', async () => {
    const id = await newApp('queued');
    await walk(id, ['start_draft']);
    const wf = `ny-${randomUUID()}`;
    await needsYou.start({ applicationId: id, userId: user }, { workflowId: wf });
    let items: Awaited<ReturnType<typeof listOpenNeedsYou>> = [];
    for (let i = 0; i < 100 && items.length === 0; i += 1) {
      items = (await data.withUserTx(user, (tx) => listOpenNeedsYou(tx))).filter(
        (n) => n.applicationId === id,
      );
      if (items.length === 0) await new Promise((r) => setTimeout(r, 50));
    }
    expect(items.map((n) => [n.kind, n.reason])).toEqual([['application', 'missing_answer']]);
    const itemId = items[0]?.id ?? '';
    const out = await data.withUserTx(user, (tx) =>
      resolveNeedsYouItem(tx, {
        itemId,
        actor,
        trace: testTraceOrigin(),
        resolution: { action: 'done' },
      }),
    );
    expect(out.outcome).toBe('resuming');
    const handlers = { 'workflow.needs_you_resolved': forwardNeedsYouResolution(data) };
    expect(await drainOutboxOnce(data, handlers)).toEqual({ delivered: 1, failed: 0 });
    expect(await DBOS.retrieveWorkflow(wf).getResult()).toBe('resolved');
    expect(await stateOf(id)).toBe('drafted');
  });

  it('rejects workflow input with fields beyond ids and enums', async () => {
    await expect(
      needsYou.run({ applicationId: randomUUID(), userId: user, note: 'free text' } as never, {
        workflowId: `bad-${randomUUID()}`,
      }),
    ).rejects.toThrow();
  });
});

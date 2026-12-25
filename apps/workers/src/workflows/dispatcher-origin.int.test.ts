/**
 * T-805: the dispatcher makes its own workflow origin for every handler and dead hook. These use
 * plain vitest `it` on purpose: `originIt` would supply the origin and hide a dispatcher that did
 * not set one. The only ambient origin is the system origin the drain loop runs under.
 */
import { randomUUID } from 'node:crypto';
import { OUTBOX_MAX_ATTEMPTS, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { currentOrigin, withSystemTrace } from '@autopilot/observability';
import { installTestTracer } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOutboxDispatcher, type OutboxDeadHooks, type OutboxHandlers } from './dispatcher.js';

describe.skipIf(DATABASE_URL === undefined)(
  'T-805: dispatcher origins with no ambient help',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    const user = randomUUID();
    const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
    const trace = { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` };

    const enqueue = async (payload: Record<string, unknown>) => {
      const key = `test:${randomUUID()}`;
      await tdb.pool.query(
        "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at) VALUES ($1, 'workflow.ghost_timer', $2, $3, 'pending', now())",
        [
          user,
          JSON.stringify({ applicationId: randomUUID(), userId: user, days: 7, ...payload }),
          key,
        ],
      );
      return key;
    };
    // Drained the way the worker does: under the drain loop's system origin.
    const drain = (handlers: OutboxHandlers, deadHooks?: OutboxDeadHooks) =>
      withSystemTrace('outbox_drain', async () => {
        const d = createOutboxDispatcher(data, handlers, {
          concurrency: 50,
          perTopic: 50,
          perUser: 50,
          ...(deadHooks ? { deadHooks } : {}),
        });
        await d.pump();
        await d.settled();
      });

    beforeAll(async () => {
      installTestTracer();
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 4 });
      await tdb.pool.query(
        "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_origin', 'origin@x.test')",
        [user],
      );
    });
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('a handler sees a workflow origin carrying the row trace id and the row key', async () => {
      const key = await enqueue({ trace });
      const seen: { kind: string; traceId: string; workflowId: string | undefined }[] = [];
      await drain({
        'workflow.ghost_timer': () => {
          const o = currentOrigin();
          seen.push({
            kind: o.kind,
            traceId: o.traceId,
            workflowId: o.kind === 'workflow' ? o.workflowId : undefined,
          });
          return Promise.resolve();
        },
      });
      expect(seen).toEqual([{ kind: 'workflow', traceId: TRACE, workflowId: key }]);
    });

    it('a row with no carrier still gets its own workflow origin, with kind workflow', async () => {
      const key = await enqueue({});
      const seen: { kind: string; traceId: string }[] = [];
      await drain({
        'workflow.ghost_timer': (m) => {
          const o = currentOrigin();
          expect(m.idempotencyKey).toBe(key);
          seen.push({ kind: o.kind, traceId: o.traceId });
          return Promise.resolve();
        },
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.kind).toBe('workflow');
      expect(seen[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
    });

    it('a dead hook sees a workflow origin carrying the row trace id', async () => {
      const key = await enqueue({ trace });
      await tdb.pool.query('UPDATE outbox SET attempts = $1 WHERE idempotency_key = $2', [
        OUTBOX_MAX_ATTEMPTS - 1,
        key,
      ]);
      const seen: { kind: string; traceId: string }[] = [];
      await drain(
        { 'workflow.ghost_timer': () => Promise.reject(new Error('boom')) },
        {
          'workflow.ghost_timer': () => {
            const o = currentOrigin();
            seen.push({ kind: o.kind, traceId: o.traceId });
            return Promise.resolve();
          },
        },
      );
      expect(seen).toEqual([{ kind: 'workflow', traceId: TRACE }]);
    });
  },
);

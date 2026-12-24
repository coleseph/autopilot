/**
 * T-711 part 1: the outbox drainer makes failures visible and an idle worker writes no audit rows.
 * Real Postgres; the handlers are plain functions (no workflow engine needed).
 */
import { randomUUID } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import { OUTBOX_MAX_ATTEMPTS, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createLogger, currentTraceId } from '@autopilot/observability';
import { captureLogs, installTestTracer } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import {
  createOutboxDispatcher,
  drainOutboxOnce,
  OUTBOX_EVENTS,
  outboxErrorCode,
  type OutboxDeadHooks,
  type OutboxHandlers,
} from './dispatcher.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-711 outbox drainer', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const TRACE = '0af7651916cd43dd8448eb211c80319c';
  const trace = { traceparent: `00-${TRACE}-b7ad6b7169203331-01` };

  const logs = () => {
    const capture = captureLogs();
    const log = createLogger({
      service: 'workers',
      env: 'test',
      version: 'x',
      destination: capture.stream,
    });
    return { capture, log };
  };
  const enqueue = async (payload: unknown, topic = 'workflow.ghost_timer') => {
    const key = `test:${randomUUID()}`;
    await tdb.pool.query(
      "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at) VALUES ($1, $2, $3, $4, 'pending', now())",
      [user, topic, JSON.stringify(payload), key],
    );
    return key;
  };
  const ghost = (extra: Record<string, unknown> = {}) => ({
    applicationId: randomUUID(),
    userId: user,
    days: 7,
    ...extra,
  });
  const row = async (key: string) =>
    (
      await tdb.pool.query<{ status: string; attempts: number; last_error_code: string | null }>(
        'SELECT status, attempts, last_error_code FROM outbox WHERE idempotency_key = $1',
        [key],
      )
    ).rows[0];
  const auditRows = async () =>
    (
      await tdb.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'system_scope.use' AND target_id = 'outbox_drain'",
      )
    ).rows[0]?.n;

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_o', 'o@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM outbox');
  });

  it('an idle worker writes no audit rows (AC 2)', async () => {
    const before = await auditRows();
    const handlers: OutboxHandlers = { 'workflow.ghost_timer': () => Promise.resolve() };
    for (let i = 0; i < 20; i += 1)
      expect(await drainOutboxOnce(data, handlers, 50, logs().log)).toEqual({
        delivered: 0,
        failed: 0,
      });
    expect(await auditRows()).toBe(before);
  });

  it('a pass that claims rows audits the claim and each settle, with the row count', async () => {
    const before = await auditRows();
    await enqueue(ghost());
    await enqueue(ghost());
    const handlers: OutboxHandlers = { 'workflow.ghost_timer': () => Promise.resolve() };
    expect(await drainOutboxOnce(data, handlers, 50, logs().log)).toEqual({
      delivered: 2,
      failed: 0,
    });
    const rows = await tdb.pool.query<{ reason: string }>(
      "SELECT reason FROM audit_events WHERE action = 'system_scope.use' AND target_id = 'outbox_drain' ORDER BY created_at, id",
    );
    // One claim for both rows, then each row is settled as its handler ends (part 2).
    expect(rows.rows.slice(before ?? 0).map((r) => r.reason)).toEqual([
      'outbox dispatch (2 rows)',
      'outbox settle (1 rows)',
      'outbox settle (1 rows)',
    ]);
  });

  it('a failing handler gives one log line with topic, attempt, code and trace id, and stores the code (AC 1)', async () => {
    const key = await enqueue(ghost({ trace }));
    const { capture, log } = logs();
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': () =>
        Promise.reject(new AppError('unavailable', 'mail is down for a@b.test')),
    };
    expect(await drainOutboxOnce(data, handlers, 50, log)).toEqual({ delivered: 0, failed: 1 });
    const lines = capture.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'error',
      event: OUTBOX_EVENTS.failed,
      queue: 'workflow.ghost_timer',
      attempt: 1,
      errorCode: 'unavailable',
      traceId: '0af7651916cd43dd8448eb211c80319c',
    });
    expect(capture.raw()).not.toContain('a@b.test');
    expect(await row(key)).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error_code: 'unavailable',
    });
  });

  it('the last allowed failure marks the row dead and logs outbox.dead', async () => {
    const key = await enqueue(ghost());
    await tdb.pool.query('UPDATE outbox SET attempts = $1 WHERE idempotency_key = $2', [
      OUTBOX_MAX_ATTEMPTS - 1,
      key,
    ]);
    const { capture, log } = logs();
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': () => Promise.reject(new TypeError('boom')),
    };
    await drainOutboxOnce(data, handlers, 50, log);
    expect(capture.lines().map((l) => l['event'])).toEqual([
      OUTBOX_EVENTS.failed,
      OUTBOX_EVENTS.dead,
    ]);
    expect(await row(key)).toMatchObject({ status: 'dead', last_error_code: 'TypeError' });
  });

  describe('dead hooks (T-810)', () => {
    const failing: OutboxHandlers = {
      'workflow.ghost_timer': () => Promise.reject(new TypeError('boom')),
    };
    const drain = async (hooks: OutboxDeadHooks) => {
      const { capture, log } = logs();
      const d = createOutboxDispatcher(data, failing, {
        log,
        deadHooks: hooks,
      });
      await d.pump();
      await d.settled();
      return capture.lines();
    };

    it('runs once the row is dead, inside the row trace, and not on an earlier failure', async () => {
      const seen: { key: string; status: string | undefined; traceId: string | null }[] = [];
      const hooks: OutboxDeadHooks = {
        'workflow.ghost_timer': async (m) => {
          seen.push({
            key: m.idempotencyKey,
            status: (await row(m.idempotencyKey))?.status,
            traceId: currentTraceId(),
          });
        },
      };
      const early = await enqueue(ghost({ trace }));
      await drain(hooks);
      expect(seen).toEqual([]);
      expect(await row(early)).toMatchObject({ status: 'pending' });

      await tdb.pool.query('DELETE FROM outbox');
      const key = await enqueue(ghost({ trace }));
      await tdb.pool.query('UPDATE outbox SET attempts = $1 WHERE idempotency_key = $2', [
        OUTBOX_MAX_ATTEMPTS - 1,
        key,
      ]);
      await drain(hooks);
      // The hook sees the row already dead: marking it dead never waits on the hook.
      expect(seen).toEqual([{ key, status: 'dead', traceId: '0af7651916cd43dd8448eb211c80319c' }]);
    });

    it('a hook that throws is logged and the row still goes dead', async () => {
      const key = await enqueue(ghost());
      await tdb.pool.query('UPDATE outbox SET attempts = $1 WHERE idempotency_key = $2', [
        OUTBOX_MAX_ATTEMPTS - 1,
        key,
      ]);
      const lines = await drain({
        'workflow.ghost_timer': () => Promise.reject(new AppError('unavailable', 'a@b.test')),
      });
      expect(lines.map((l) => l['event'])).toEqual([
        OUTBOX_EVENTS.failed,
        OUTBOX_EVENTS.dead,
        OUTBOX_EVENTS.deadHookFailed,
      ]);
      expect(lines[2]).toMatchObject({ queue: 'workflow.ghost_timer', errorCode: 'unavailable' });
      expect(JSON.stringify(lines)).not.toContain('a@b.test');
      expect(await row(key)).toMatchObject({ status: 'dead' });
    });

    it('a topic with no hook keeps the outbox.dead log only', async () => {
      const key = await enqueue(ghost());
      await tdb.pool.query('UPDATE outbox SET attempts = $1 WHERE idempotency_key = $2', [
        OUTBOX_MAX_ATTEMPTS - 1,
        key,
      ]);
      const lines = await drain({});
      expect(lines.map((l) => l['event'])).toEqual([OUTBOX_EVENTS.failed, OUTBOX_EVENTS.dead]);
      expect(await row(key)).toMatchObject({ status: 'dead' });
    });
  });

  it('a poison message goes dead at claim, is logged, and never reaches a handler', async () => {
    const key = await enqueue({ ...ghost(), note: 'free text is not allowed' });
    const { capture, log } = logs();
    let called = 0;
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': () => {
        called += 1;
        return Promise.resolve();
      },
    };
    expect(await drainOutboxOnce(data, handlers, 50, log)).toEqual({ delivered: 0, failed: 1 });
    expect(called).toBe(0);
    expect(capture.lines()).toEqual([
      expect.objectContaining({
        event: OUTBOX_EVENTS.dead,
        errorCode: 'invalid_payload',
        queue: 'workflow.ghost_timer',
      }),
    ]);
    expect(capture.raw()).not.toContain('free text');
    expect(await row(key)).toMatchObject({ status: 'dead', last_error_code: 'invalid_payload' });
  });

  it('a crashing handler does not stop the rest of the batch', async () => {
    const bad = await enqueue(ghost());
    const good = await enqueue(ghost());
    const handlers: OutboxHandlers = {
      'workflow.ghost_timer': (m) =>
        m.idempotencyKey === bad ? Promise.reject(new Error('crash')) : Promise.resolve(),
    };
    expect(await drainOutboxOnce(data, handlers, 50, logs().log)).toEqual({
      delivered: 1,
      failed: 1,
    });
    expect((await row(good))?.status).toBe('delivered');
    expect(await row(bad)).toMatchObject({ status: 'pending', last_error_code: 'Error' });
  });

  it('the column refuses anything but a short token', async () => {
    const key = await enqueue(ghost());
    await expect(
      tdb.pool.query(
        "UPDATE outbox SET last_error_code = 'mail to a@b.test failed' WHERE idempotency_key = $1",
        [key],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('outboxErrorCode', () => {
  it('uses the code, then the class name, never the message', () => {
    expect(outboxErrorCode(new AppError('conflict', 'x'))).toBe('conflict');
    expect(outboxErrorCode(Object.assign(new Error('row 5 is bad'), { code: '23505' }))).toBe(
      '23505',
    );
    expect(outboxErrorCode(new RangeError('secret'))).toBe('RangeError');
    expect(outboxErrorCode(Object.assign(new Error('x'), { code: 'has spaces in it' }))).toBe(
      'Error',
    );
    expect(outboxErrorCode('a string')).toBe('unknown');
  });
});

/**
 * T-604 part 9b: a user's run request queues one outbox row and one audit event, at most once per
 * agent type per UTC day, never while a run of that type is running (unless that run is stale),
 * and only for the requesting user (RLS).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_RUN_STALE_MS, agentRunKey, requestAgentRun } from './agent-run-request.js';
import { insertAgentRun } from './agents.js';
import { createDatabase, type Database } from './client.js';
import { withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-604 requestAgentRun', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  const day1 = new Date('2026-12-19T10:00:00Z');
  const req = (now: Date) => ({
    agentType: 'outreach' as const,
    now,
    traceId: 'trace-1',
  });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'wos_a', 'a@x.test'), ($2, 'wos_b', 'b@x.test')",
      [a, b],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const outbox = async (user: string) =>
    (
      await tdb.pool.query<{ topic: string; payload: Record<string, unknown>; key: string }>(
        'SELECT topic, payload, idempotency_key AS key FROM outbox WHERE user_id = $1 ORDER BY created_at',
        [user],
      )
    ).rows;

  it('queues one row with ids only, and audits it', async () => {
    expect(await withUserTx(db, a, (tx) => requestAgentRun(tx, a, req(day1)))).toBe('queued');
    const rows = await outbox(a);
    expect(rows).toEqual([
      {
        topic: 'workflow.agent_run',
        key: agentRunKey(a, 'outreach', day1),
        payload: {
          userId: a,
          agentType: 'outreach',
          requestedAtMs: day1.getTime(),
        },
      },
    ]);
    const audit = await tdb.pool.query(
      "SELECT actor, target_type, target_id, reason, trace_id FROM audit_events WHERE user_id = $1 AND action = 'agent.run.request'",
      [a],
    );
    expect(audit.rows).toEqual([
      {
        actor: `user:${a}`,
        target_type: 'agent_run',
        target_id: agentRunKey(a, 'outreach', day1),
        reason: 'user_request',
        trace_id: 'trace-1',
      },
    ]);
  });

  it('a second request the same UTC day is refused and writes nothing', async () => {
    const later = new Date('2026-12-19T23:59:00Z');
    expect(await withUserTx(db, a, (tx) => requestAgentRun(tx, a, req(later)))).toBe('daily_limit');
    expect(await outbox(a)).toHaveLength(1);
  });

  it('another user is not affected', async () => {
    expect(await withUserTx(db, b, (tx) => requestAgentRun(tx, b, req(day1)))).toBe('queued');
  });

  it('a running run blocks a new request; a stale one does not', async () => {
    const day2 = new Date('2026-12-20T09:00:00Z');
    await withUserTx(db, a, (tx) =>
      insertAgentRun(tx, { userId: a, agentType: 'outreach', budget: {}, startedAt: day2 }),
    );
    const soon = new Date(day2.getTime() + 60_000);
    expect(await withUserTx(db, a, (tx) => requestAgentRun(tx, a, req(soon)))).toBe('busy');
    const stale = new Date(day2.getTime() + AGENT_RUN_STALE_MS + 1);
    expect(await withUserTx(db, a, (tx) => requestAgentRun(tx, a, req(stale)))).toBe('queued');
  });
});

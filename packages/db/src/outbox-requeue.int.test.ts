/**
 * T-711 part 3b, at the database: dead outbox rows listed and requeued through the support
 * definer functions. Admin only, ticket required, no payload or user shown, an audit row in the
 * owning user's log, and a NOTIFY for listening workers.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import { withSupportTx, type SupportTx } from './support.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
const pgCode = (err: unknown): string | undefined => {
  for (let e: unknown = err, i = 0; e !== null && e !== undefined && i < 4; i += 1) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string') return c;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
};

const TRACE = 'c'.repeat(32);

describe.skipIf(DATABASE_URL === undefined)('T-711 dead outbox requeue (support console)', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  const user = randomUUID();
  const admin = randomUUID();
  const agent = randomUUID();
  const gone = randomUUID();

  const as = <T>(staffId: string, fn: (tx: SupportTx) => Promise<T>) =>
    withSupportTx(createDatabase(pool), { staffId, traceId: TRACE }, fn);
  const dead = async (code = 'boom') => {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, attempts, last_error_code, lease_id)
       VALUES ($1, 'workflow.ghost_timer', $2, $3, 'dead', 8, $4, gen_random_uuid()) RETURNING id`,
      [
        user,
        JSON.stringify({ applicationId: randomUUID(), userId: user, days: 7 }),
        `k:${randomUUID()}`,
        code,
      ],
    );
    return r.rows[0]?.id ?? '';
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@x.test`,
    ]);
    await pool.query(
      `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
        ($1, 'oq-1', 'admin@corp.test', 'admin', NULL),
        ($2, 'oq-2', 'agent@corp.test', 'support', NULL),
        ($3, 'oq-3', 'gone@corp.test', 'admin', now())`,
      [admin, agent, gone],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM outbox');
  });

  it('lists dead rows for an admin: ids, topic, attempts and code only', async () => {
    const id = await dead('invalid_payload');
    await pool.query(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES ($1, 'workflow.ghost_timer', '{}', 'k:live', 'pending')`,
      [user],
    );
    const rows = await as(admin, (tx) => tx.listDeadOutbox(10));
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      ['attempts', 'deadSince', 'id', 'lastErrorCode', 'topic'].sort(),
    );
    expect(rows[0]).toMatchObject({
      id,
      topic: 'workflow.ghost_timer',
      attempts: 8,
      lastErrorCode: 'invalid_payload',
    });
    await expect(as(admin, (tx) => tx.listDeadOutbox(0))).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
  });

  it('only an active admin may list or requeue', async () => {
    const id = await dead();
    for (const staffId of [agent, gone, randomUUID()]) {
      await expect(as(staffId, (tx) => tx.listDeadOutbox(10))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
      await expect(as(staffId, (tx) => tx.requeueOutbox(id, 'T-1'))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
    }
    const row = await pool.query<{ status: string }>('SELECT status FROM outbox WHERE id = $1', [
      id,
    ]);
    expect(row.rows[0]?.status).toBe('dead');
  });

  it('requeue: fresh budget, due now, unclaimed, audited in the user log, wakes workers', async () => {
    const id = await dead();
    const watcher = await pool.connect();
    const notes: string[] = [];
    watcher.on('notification', (m) => notes.push(m.channel));
    await watcher.query('LISTEN outbox_ready');
    await expect(as(admin, (tx) => tx.requeueOutbox(id, 'bad ticket!'))).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
    expect(await as(admin, (tx) => tx.requeueOutbox(id, 'SUP-42'))).toBe(true);
    const row = await pool.query<{
      status: string;
      attempts: number;
      lease_id: string | null;
      due: boolean;
      last_error_code: string;
    }>(
      'SELECT status, attempts, lease_id, available_at <= now() AS due, last_error_code FROM outbox WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({
      status: 'pending',
      attempts: 0,
      lease_id: null,
      due: true,
      last_error_code: 'boom',
    });
    const audit = await pool.query(
      "SELECT user_id, actor, action, target_type, target_id, reason, trace_id FROM audit_events WHERE action = 'support.outbox.requeue'",
    );
    expect(audit.rows).toEqual([
      {
        user_id: user,
        actor: `support:${admin}`,
        action: 'support.outbox.requeue',
        target_type: 'outbox',
        target_id: id,
        reason: 'support_ticket',
        trace_id: TRACE,
      },
    ]);
    const end = Date.now() + 3000;
    while (notes.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(notes).toContain('outbox_ready');
    await watcher.query('UNLISTEN outbox_ready');
    watcher.release();
    // Not dead any more: a second requeue changes nothing and writes no audit row.
    expect(await as(admin, (tx) => tx.requeueOutbox(id, 'SUP-42'))).toBe(false);
    expect(await as(admin, (tx) => tx.requeueOutbox(randomUUID(), 'SUP-42'))).toBe(false);
    const count = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM audit_events WHERE action = 'support.outbox.requeue'",
    );
    expect(count.rows[0]?.n).toBe('1');
  });

  it('the support role reaches outbox only through the two functions', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_support');
      await expect(c.query('SELECT id FROM outbox')).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
      await c.query('ROLLBACK');
      // The gate set by a caller opens nothing: the policy needs it inside the function.
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_support');
      await c.query("SELECT set_config('app.outbox_admin', 'on', true)");
      await expect(c.query('SELECT id FROM outbox')).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

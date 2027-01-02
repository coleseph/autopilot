/**
 * T-860 on real Postgres: app_staff_queue_ages returns counts and oldest ages only, answers only
 * the `ops_metrics` scope with no user, and the unconfirmed-board list carries when a board was added.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { readStaffQueueAges } from './staff-queue-ages.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('staff queue ages (T-860)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const user = randomUUID();
  const q = (text: string, values: unknown[] = []) => tdb.pool.query(text, values);
  const ages = () =>
    withSystemTx(db, { scope: 'ops_metrics', reason: 'test', trace: testTraceOrigin() }, (tx) =>
      readStaffQueueAges(tx),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_sq', 'sq@x.test')", [
      user,
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-860 AC 3: counts and the oldest wait of dead tasks and unconfirmed boards, nothing else', async () => {
    expect(await ages()).toEqual([
      { kind: 'outbox_dead', waiting: 0, oldestSeconds: 0 },
      { kind: 'board_unconfirmed', waiting: 0, oldestSeconds: 0 },
    ]);
    await q(
      `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, updated_at)
       VALUES ($1, 'workflow.ghost_timer', '{}', $2, 'dead', now() - interval '30 hours')`,
      [user, `t:${randomUUID()}`],
    );
    await q(
      `INSERT INTO company_boards (ats, slug, created_at) VALUES ('greenhouse', 'sq-old', now() - interval '2 hours')`,
    );
    const [dead, boards] = await ages();
    expect(dead?.waiting).toBe(1);
    expect(dead?.oldestSeconds).toBeGreaterThan(29 * 3600);
    expect(boards?.waiting).toBe(1);
    expect(boards?.oldestSeconds).toBeGreaterThan(3600);
  });

  it('T-860 AC 2: the function refuses any other scope and any user', async () => {
    const call = 'SELECT * FROM app_staff_queue_ages()';
    await asRole(tdb.pool, 'autopilot_worker', user, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'ops_metrics', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'match_fanout', true)");
      expect(await sqlState(c, call)).toBe('42501');
    });
    await asRole(tdb.pool, 'autopilot_app', user, async (c) => {
      expect(await sqlState(c, call)).toBe('42501');
    });
  });
});

/**
 * T-975 part 3b (reviewer condition): from a real due row to exactly one outbox row, and none the
 * second time the reminders run. Against Postgres 16; skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runVisibilityReminders } from './remind.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-975 reminders over a real database', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const notices = async () =>
    (
      await tdb.pool.query<{ payload: { userId: string; step: number }; status: string }>(
        `SELECT payload, status FROM outbox WHERE user_id = $1 AND topic = 'notify.visibility_ending'`,
        [user],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_remind', 'remind@x.test')`,
      [user],
    );
    await tdb.pool.query(
      `INSERT INTO candidate_visibility (user_id, status, chosen_facts, opted_in_at, expires_at, card_id, reminders_sent)
       VALUES ($1, 'active', '{}'::jsonb, now() - interval '54 days', now() + interval '6 days', NULL, 0)`,
      [user],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-975 AC 2: a visibility ending within 7 days queues one notice, and a second run queues none', async () => {
    const now = () => new Date('2027-01-02T10:00:00Z');
    expect(await runVisibilityReminders({ data, now })).toBe(1);
    const first = await notices();
    expect(first).toHaveLength(1);
    expect(first[0]?.status).toBe('pending');
    expect(first[0]?.payload.userId).toBe(user);
    expect(first[0]?.payload.step).toBe(1);
    expect(await runVisibilityReminders({ data, now })).toBe(0);
    expect(await notices()).toHaveLength(1);
  });
});

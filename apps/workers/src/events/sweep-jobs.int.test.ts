/**
 * T-837: the two jobs that run inside `events.offer_sweep`, against a real database: an event an hour
 * away queues one reminder for a registered person (and none the second time), and the offer sweep
 * has nothing to move on an empty waitlist. Skipped when DATABASE_URL is unset.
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
import { runEventOfferSweep } from './offer-sweep.js';
import { runEventReminders } from './reminders.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-837 event jobs over a real database', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const event = randomUUID();
  const notices = async () =>
    (
      await tdb.pool.query<{ payload: { userId: string; eventId: string; kind: string } }>(
        `SELECT payload FROM outbox WHERE user_id = $1 AND topic = 'notify.event_reminder'`,
        [user],
      )
    ).rows.map((r) => r.payload);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w_evjobs', 'evjobs@x.test')`,
      [user],
    );
    await tdb.pool.query(
      `INSERT INTO events (id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, 'fair', 'online', 'Fair', 'America/New_York', now() + interval '50 minutes', now() + interval '3 hours', 100, 'published', 'open', false, true)`,
      [event],
    );
    await tdb.pool.query(
      `INSERT INTO event_registrations (event_id, user_id, code_ref, created_at)
       VALUES ($1, $2, 'code_ref_1', now() - interval '3 days')`,
      [event, user],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-837: a registered person gets the hour reminder once, and the offer sweep finds nothing to move', async () => {
    expect(await runEventReminders({ data })).toBe(1);
    expect(await notices()).toMatchObject([{ userId: user, eventId: event, kind: 'hour' }]);
    expect(await runEventReminders({ data })).toBe(0);
    expect(await notices()).toHaveLength(1);
    expect(await runEventOfferSweep({ data })).toEqual({ moved: 0, more: false });
  });
});

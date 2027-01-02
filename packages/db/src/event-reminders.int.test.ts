/**
 * T-837 part 2e, real Postgres: the finder of due event reminders. Its rule is compared with
 * remindersDue in packages/core over a grid of start times and registration times; it marks what it
 * returns, so nothing is found twice, and only the system scope with no user may call it.
 */
import { remindersDue, type EventReminderKind } from '@autopilot/core';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, useEmployerWorld } from './__tests__/employer-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-837 event reminders', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  const USER = randomUUID();
  const EV = randomUUID();

  const finder = async (
    settings: Record<string, string> = { 'app.system_scope': 'event_sweep' },
    limit = 100,
  ) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_worker');
      for (const [k, v] of Object.entries(settings))
        await c.query('SELECT set_config($1, $2, true)', [k, v]);
      const r = await c.query<{ user_id: string; event_id: string; kind: string }>(
        'SELECT * FROM event_due_reminders($1)',
        [limit],
      );
      await c.query('COMMIT');
      return r.rows;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  const setup = async (startsInHours: number, registeredHoursAgo: number, sent: string[] = []) => {
    await admin.query(
      `UPDATE events SET starts_at = now() + ($1 || ' hours')::interval,
         ends_at = now() + ($1 || ' hours')::interval + interval '3 hours' WHERE id = $2`,
      [String(startsInHours), EV],
    );
    await admin.query(
      `UPDATE event_registrations SET created_at = now() - ($1 || ' hours')::interval, reminders_sent = $2
       WHERE event_id = $3`,
      [String(registeredHoursAgo), sent, EV],
    );
  };
  const sentOf = async () =>
    (
      await admin.query<{ reminders_sent: string[] }>(
        'SELECT reminders_sent FROM event_registrations WHERE event_id = $1',
        [EV],
      )
    ).rows[0]?.reminders_sent;

  beforeEach(async () => {
    admin = world.admin;
    await admin.query('TRUNCATE events CASCADE');
    await admin.query('TRUNCATE event_registrations');
    await admin.query(
      `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [USER, `w_${USER}`, 'r@x.test'],
    );
    await admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'fair', 'online', 'Fair', 'America/New_York', now() + interval '10 days', now() + interval '10 days 3 hours', 100, 'published', 'open', false, true)`,
      [EV, ids.orgA],
    );
    await admin.query(
      `INSERT INTO event_registrations (event_id, user_id, code_ref) VALUES ($1, $2, 'code_ref_1')`,
      [EV, USER],
    );
  });

  it('agrees with remindersDue over a grid of start and registration times', async () => {
    const mostImminent = (k: readonly EventReminderKind[]) =>
      k.includes('hour') ? 'hour' : k.includes('day') ? 'day' : (k[0] ?? null);
    for (const startsIn of [0.5, 2, 20, 30, 100, 200, 400])
      for (const registered of [1, 10, 60, 250, 500]) {
        await setup(startsIn, registered);
        const now = new Date();
        const expected = remindersDue(
          new Date(now.getTime() + startsIn * 3_600_000),
          now,
          new Date(now.getTime() - registered * 3_600_000),
          new Set(),
        );
        const rows = await finder();
        expect(
          rows.map((r) => r.kind),
          `starts in ${String(startsIn)} h, registered ${String(registered)} h ago`,
        ).toEqual(expected.length === 0 ? [] : [mostImminent(expected)]);
        expect(await sentOf()).toEqual(expect.arrayContaining([...expected]));
      }
  });

  it('finds a reminder once, and never one already sent', async () => {
    await setup(20, 300);
    expect((await finder()).map((r) => [r.user_id, r.event_id, r.kind])).toEqual([
      [USER, EV, 'day'],
    ]);
    expect(await finder()).toEqual([]);
    await setup(0.5, 300, ['week', 'day', 'hour']);
    expect(await finder()).toEqual([]);
  });

  it('skips a cancelled registration, a test event and an event that has started', async () => {
    await setup(20, 300);
    await admin.query(`UPDATE event_registrations SET state = 'cancelled' WHERE event_id = $1`, [
      EV,
    ]);
    expect(await finder()).toEqual([]);
    await admin.query(`UPDATE event_registrations SET state = 'registered' WHERE event_id = $1`, [
      EV,
    ]);
    await admin.query(`UPDATE events SET is_test = true WHERE id = $1`, [EV]);
    expect(await finder()).toEqual([]);
    await admin.query(`UPDATE events SET is_test = false WHERE id = $1`, [EV]);
    await setup(-1, 300);
    expect(await finder()).toEqual([]);
  });

  it('is not starved by more registrations than the limit with nothing due', async () => {
    const FAR = randomUUID();
    await admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'fair', 'online', 'Far', 'America/New_York', now() + interval '40 days', now() + interval '40 days 3 hours', 100, 'published', 'open', false, true)`,
      [FAR, ids.orgA],
    );
    await admin.query(
      `WITH u AS (
         INSERT INTO users (id, workos_user_id, email)
         SELECT gen_random_uuid(), 'w_far_' || n, 'far' || n || '@x.test' FROM generate_series(1, 12) n
         RETURNING id)
       INSERT INTO event_registrations (id, event_id, user_id, code_ref, created_at)
       SELECT ('00000000-0000-4000-8000-' || lpad((row_number() OVER ())::text, 12, '0'))::uuid, $1, u.id, 'far_' || substr(replace(u.id::text, '-', ''), 1, 12), now() - interval '1 hour' FROM u`,
      [FAR],
    );
    await setup(20, 300);
    await admin.query(
      `UPDATE event_registrations SET id = 'ffffffff-ffff-4fff-8fff-ffffffffffff' WHERE event_id = $1`,
      [EV],
    );
    expect((await finder(undefined, 5)).map((r) => [r.user_id, r.event_id, r.kind])).toEqual([
      [USER, EV, 'day'],
    ]);
  });

  it('refuses a missing scope and a user', async () => {
    await expect(finder({})).rejects.toThrow(/event_sweep/u);
    await expect(
      finder({ 'app.system_scope': 'event_sweep', 'app.user_id': USER }),
    ).rejects.toThrow(/no user/u);
  });
});

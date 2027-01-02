/**
 * T-837 part 2 (docs/design/T-835.md 4.1), real Postgres: registering for and cancelling an open
 * event through the two definer functions, and who is refused.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { asRole, DATABASE_URL, sqlState } from './__tests__/db.js';
import { ids, useEmployerWorld } from './__tests__/employer-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-837 registering and cancelling', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  const users = [randomUUID(), randomUUID(), randomUUID()] as const;
  const ev = {
    open: randomUUID(),
    small: randomUUID(),
    inv: randomUUID(),
    draft: randomUUID(),
    test: randomUUID(),
    over: randomUUID(),
  };

  const insertEvent = (
    id: string,
    status: string,
    o: { access?: string; capacity?: number; test?: boolean; ends?: string } = {},
  ) =>
    admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'info_session', 'online', 'Talk', 'America/New_York', LEAST(now() + interval '2 days', $5::timestamptz - interval '1 hour'),
               $5::timestamptz, $3, $4, $6, $7, true)`,
      [
        id,
        ids.orgA,
        o.capacity ?? 100,
        status,
        o.ends ?? new Date(Date.now() + 3 * 86_400_000).toISOString(),
        o.access ?? 'open',
        o.test ?? false,
      ],
    );

  /** One committed transaction as the app role: asRole always rolls back. */
  async function asApp<T>(user: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_app');
      await c.query("SELECT set_config('app.user_id', $1, true)", [user]);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  const register = async (user: string, event: string): Promise<string | undefined> => {
    try {
      return await asApp(
        user,
        async (c) =>
          (await c.query<{ id: string }>('SELECT event_register($1) AS id', [event])).rows[0]?.id,
      );
    } catch (e) {
      return (e as Error).message;
    }
  };

  beforeEach(async () => {
    admin = world.admin;
    await admin.query('TRUNCATE events CASCADE');
    await admin.query('TRUNCATE event_registrations, event_bookings, event_slots');
    for (const [i, u] of users.entries())
      await admin.query(
        `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [u, `w_${u}`, `u${String(i)}@x.test`],
      );
    await insertEvent(ev.open, 'published');
    await insertEvent(ev.small, 'live', { capacity: 1 });
    await insertEvent(ev.inv, 'published', { access: 'invitation' });
    await insertEvent(ev.draft, 'draft');
    await insertEvent(ev.test, 'published', { test: true });
    await insertEvent(ev.over, 'live', { ends: new Date(Date.now() - 1000).toISOString() });
  });

  it('registers once, returns the same registration again, and the person reads only their own', async () => {
    const a = await register(users[0], ev.open);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(await register(users[0], ev.open)).toBe(a);
    await register(users[1], ev.open);
    await asRole(admin, 'autopilot_app', users[0], async (c) => {
      const r = await c.query<{ user_id: string; code_ref: string; state: string }>(
        'SELECT user_id, code_ref, state FROM event_registrations',
      );
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]?.state).toBe('registered');
      expect(r.rows[0]?.code_ref).toMatch(/^[0-9a-f]{20}$/);
    });
  });

  it('refuses an event that is not open to everyone, not published, a test event, over, or unknown', async () => {
    expect(await register(users[0], ev.inv)).toContain('needs_access');
    for (const id of [ev.draft, ev.test, randomUUID()])
      expect(await register(users[0], id)).toContain('no such event');
    expect(await register(users[0], ev.over)).toContain('event_over');
    const n = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM event_registrations',
    );
    expect(n.rows[0]?.n).toBe(0);
  });

  it('never takes more than the capacity, also when two ask at once, and frees the place on cancel', async () => {
    const [x, y] = await Promise.all([register(users[0], ev.small), register(users[1], ev.small)]);
    expect([x, y].filter((v) => /^[0-9a-f-]{36}$/.test(v ?? '')).length).toBe(1);
    expect([x, y].some((v) => v?.includes('event_full'))).toBe(true);
    const winner = /^[0-9a-f-]{36}$/.test(x ?? '') ? users[0] : users[1];
    const loser = winner === users[0] ? users[1] : users[0];
    await asApp(winner, async (c) => {
      expect(
        (await c.query('SELECT event_cancel_registration($1) AS d', [ev.small])).rows[0],
      ).toEqual({ d: true });
      expect(
        (await c.query('SELECT event_cancel_registration($1) AS d', [ev.small])).rows[0],
      ).toEqual({ d: false });
    });
    expect(await register(loser, ev.small)).toMatch(/^[0-9a-f-]{36}$/);
    // The one who cancelled may come back when a place is free again.
    await asApp(loser, (c) => c.query('SELECT event_cancel_registration($1)', [ev.small]));
    expect(await register(winner, ev.small)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("cancelling ends the person's bookings at the event and nobody else's", async () => {
    await register(users[0], ev.open);
    await register(users[1], ev.open);
    const booth = randomUUID();
    await admin.query(
      `INSERT INTO event_orgs (event_id, org_id, role, state) VALUES ($1, $2, 'employer', 'accepted')`,
      [ev.open, ids.orgA],
    );
    await admin.query(
      `INSERT INTO event_booths (id, event_id, org_id, text) VALUES ($1, $2, $3, 'x')`,
      [booth, ev.open, ids.orgA],
    );
    for (const [i, u] of [users[0], users[1]].entries()) {
      const slot = randomUUID();
      await admin.query(
        `INSERT INTO event_slots (id, event_id, booth_id, starts_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
        [slot, ev.open, booth, i + 1],
      );
      await admin.query(
        `INSERT INTO event_bookings (event_id, slot_id, user_id, starts_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
        [ev.open, slot, u, i + 1],
      );
    }
    await asApp(users[0], (c) => c.query('SELECT event_cancel_registration($1)', [ev.open]));
    const r = await admin.query<{ user_id: string; state: string }>(
      'SELECT user_id, state FROM event_bookings',
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.user_id, x.state]))).toEqual({
      [users[0]]: 'cancelled',
      [users[1]]: 'booked',
    });
  });

  it('needs a signed-in person, and the app role still cannot write the tables itself', async () => {
    const r = await admin.query('SELECT 1');
    expect(r.rowCount).toBe(1);
    await asRole(admin, 'autopilot_app', users[0], async (c) => {
      expect(
        await sqlState(
          c,
          `INSERT INTO event_registrations (event_id, user_id, code_ref) VALUES ('${ev.open}', '${users[0]}', 'AAAAAAAA')`,
        ),
      ).toBe('42501');
      expect(await sqlState(c, `UPDATE event_registrations SET state = 'registered'`)).toBe(
        '42501',
      );
    });
  });
});

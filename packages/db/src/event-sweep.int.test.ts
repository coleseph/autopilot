/**
 * T-837 part 3c, real Postgres: the sweep of overdue waitlist offers (W2's condition). An offer
 * nobody takes runs out, its slot goes to the next person in the queue, and a slot with nobody
 * waiting opens again. The function refuses a user, a missing scope and a non-worker role.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, useEmployerWorld } from './__tests__/employer-world.js';

describe.skipIf(DATABASE_URL === undefined)('T-837 the sweep of overdue offers', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  const users = [randomUUID(), randomUUID(), randomUUID()] as const;
  const EV = randomUUID();
  const BOOTH = randomUUID();
  const SLOT = randomUUID();

  async function as<T>(
    role: string,
    settings: Record<string, string>,
    fn: (c: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${role}`);
      for (const [k, v] of Object.entries(settings))
        await c.query('SELECT set_config($1, $2, true)', [k, v]);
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
  const sweep = () =>
    as('autopilot_worker', { 'app.system_scope': 'event_sweep' }, (c) =>
      c.query<{ n: number }>('SELECT event_sweep_offers(100) AS n').then((r) => r.rows[0]?.n),
    );
  const call = (user: string, text: string, args: unknown[]) =>
    as('autopilot_app', { 'app.user_id': user }, (c) =>
      c.query<{ v: string }>(`SELECT ${text}`, args),
    );
  const entry = async (user: string) =>
    (
      await admin.query<{ state: string; offer_ends_at: Date | null }>(
        'SELECT state, offer_ends_at FROM event_waitlist WHERE user_id = $1 AND target_id = $2',
        [user, SLOT],
      )
    ).rows[0];
  const slotState = async () =>
    (await admin.query<{ state: string }>('SELECT state FROM event_slots WHERE id = $1', [SLOT]))
      .rows[0]?.state;

  beforeEach(async () => {
    admin = world.admin;
    await admin.query('TRUNCATE events CASCADE');
    await admin.query('TRUNCATE event_registrations, event_bookings, event_slots, event_waitlist');
    for (const [i, u] of users.entries())
      await admin.query(
        `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [u, `w_${u}`, `s${String(i)}@x.test`],
      );
    await admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'fair', 'online', 'Fair', 'America/New_York', now() + interval '5 days', now() + interval '5 days 3 hours', 100, 'published', 'open', false, true)`,
      [EV, ids.orgA],
    );
    await admin.query(
      `INSERT INTO event_orgs (event_id, org_id, role, state) VALUES ($1, $2, 'employer', 'accepted') ON CONFLICT DO NOTHING`,
      [EV, ids.orgA],
    );
    await admin.query(`INSERT INTO event_booths (id, event_id, org_id) VALUES ($1, $2, $3)`, [
      BOOTH,
      EV,
      ids.orgA,
    ]);
    await admin.query(
      `INSERT INTO event_slots (id, event_id, booth_id, starts_at) VALUES ($1, $2, $3, now() + interval '60 minutes')`,
      [SLOT, EV, BOOTH],
    );
    for (const u of users) await call(u, 'event_register($1)', [EV]);
    // users[0] holds the slot; users[1] and users[2] queue behind.
    const booked = await call(users[0], 'event_book($1) AS v', [SLOT]);
    await call(users[1], 'event_waitlist_join($1)', [SLOT]);
    await call(users[2], 'event_waitlist_join($1)', [SLOT]);
    await call(users[0], 'event_cancel_booking($1)', [booked.rows[0]?.v]);
  });

  it('expires an offer nobody took and offers the slot to the next person', async () => {
    expect((await entry(users[1]))?.state).toBe('offered');
    expect(await sweep()).toBe(0); // the offer is live: nothing to do
    await admin.query(
      `UPDATE event_waitlist SET offer_ends_at = now() - interval '1 minute' WHERE user_id = $1`,
      [users[1]],
    );
    expect(await sweep()).toBe(1);
    expect((await entry(users[1]))?.state).toBe('expired');
    const next = await entry(users[2]);
    expect(next?.state).toBe('offered');
    expect(next?.offer_ends_at?.getTime()).toBeGreaterThan(Date.now());
    expect(await slotState()).toBe('offered');
    expect(await sweep()).toBe(0); // and a second run changes nothing
  });

  it('opens the slot again when nobody is left waiting, and passes over someone who cancelled', async () => {
    await call(users[2], 'event_cancel_registration($1)', [EV]);
    await admin.query(
      `UPDATE event_waitlist SET offer_ends_at = now() - interval '1 minute' WHERE user_id = $1`,
      [users[1]],
    );
    expect(await sweep()).toBe(1);
    expect((await entry(users[1]))?.state).toBe('expired');
    expect(await slotState()).toBe('open');
  });

  it('refuses a person, a missing scope and a role that is not the worker', async () => {
    await expect(
      as('autopilot_app', { 'app.user_id': users[0] }, (c) =>
        c.query('SELECT event_sweep_offers(10)'),
      ),
    ).rejects.toThrow(/permission denied/u);
    await expect(
      as('autopilot_worker', {}, (c) => c.query('SELECT event_sweep_offers(10)')),
    ).rejects.toThrow(/event_sweep/u);
    await expect(
      as('autopilot_worker', { 'app.system_scope': 'event_sweep', 'app.user_id': users[0] }, (c) =>
        c.query('SELECT event_sweep_offers(10)'),
      ),
    ).rejects.toThrow(/no user/u);
  });
});

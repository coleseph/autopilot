/**
 * T-837: a waitlist offer is measured from the slot's own start and never runs past it. The clock
 * is the database's own, so each case picks an event zone in which "now" is where the case needs
 * it, instead of waiting for the right hour of the day.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, useEmployerWorld } from './__tests__/employer-world.js';

/** A fixed-offset zone in which the local hour is `hour` now (Etc/GMT signs are inverted). */
function zoneAtHour(hour: number, now: Date = new Date()): string {
  let offset = (hour - now.getUTCHours() + 24) % 24;
  if (offset > 12) offset -= 24;
  if (offset === 0) return 'Etc/GMT';
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

describe.skipIf(DATABASE_URL === undefined)('T-837 waitlist offer window', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  const users = [randomUUID(), randomUUID()] as const;
  const EV = randomUUID();
  const BOOTH = randomUUID();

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
  const call = async (user: string, text: string, args: unknown[]) =>
    String(
      (await asApp(user, (c) => c.query<{ v: unknown }>(`SELECT ${text} AS v`, args))).rows[0]?.v,
    );

  /** The seconds the waiting person's offer lasts when a slot `startsIn` from now is freed. */
  async function offerSeconds(zone: string, eventStart: string, startsIn: string): Promise<number> {
    await admin.query(
      `UPDATE events SET time_zone = $1, starts_at = now() + $2::interval,
         ends_at = now() + $2::interval + interval '3 hours' WHERE id = $3`,
      [zone, eventStart, EV],
    );
    const slot = randomUUID();
    await admin.query(
      `INSERT INTO event_slots (id, event_id, booth_id, starts_at) VALUES ($1, $2, $3, now() + $4::interval)`,
      [slot, EV, BOOTH, startsIn],
    );
    const booking = await call(users[0], 'event_book($1)', [slot]);
    await call(users[1], 'event_waitlist_join($1)', [slot]);
    await call(users[0], 'event_cancel_booking($1)', [booking]);
    const r = await admin.query<{ s: number }>(
      `SELECT extract(epoch FROM offer_ends_at - now())::int AS s FROM event_waitlist WHERE state = 'offered'`,
    );
    return r.rows[0]?.s ?? -1;
  }

  beforeEach(async () => {
    admin = world.admin;
    await admin.query('TRUNCATE events CASCADE');
    await admin.query('TRUNCATE event_registrations, event_bookings, event_slots, event_waitlist');
    for (const [i, u] of users.entries())
      await admin.query(
        `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [u, `w_${u}`, `w${String(i)}@x.test`],
      );
    await admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'fair', 'online', 'Fair', 'Etc/GMT', now() + interval '5 days', now() + interval '5 days 3 hours', 100, 'published', 'open', false, true)`,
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
    for (const u of users) await call(u, 'event_register($1)', [EV]);
  });

  it('gives 10 minutes for a slot just after local midnight, freed before it', async () => {
    // Local time is 23:xx, the slot starts 61 minutes later: the next calendar day, 61 minutes away.
    // The whole seconds are read by a later statement: allow a loaded machine a few seconds.
    const s = await offerSeconds(zoneAtHour(23), '2 hours', '61 minutes');
    expect(s).toBeGreaterThanOrEqual(595);
    expect(s).toBeLessThanOrEqual(600);
  });

  it('never runs past the start of the slot', async () => {
    const s = await offerSeconds(zoneAtHour(12), '2 hours', '4 minutes');
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(240);
  });

  it('keeps the long windows for a slot that is far away', async () => {
    expect(await offerSeconds(zoneAtHour(12), '5 days', '5 days')).toBeGreaterThan(11 * 3600);
    expect(await offerSeconds(zoneAtHour(12), '30 hours', '30 hours')).toBeGreaterThan(3600 + 3000);
  });
});

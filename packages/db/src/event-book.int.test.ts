/**
 * T-837 part 3b (docs/design/T-835.md 4.2), real Postgres: booking a slot with rounds and caps,
 * and the waitlist with its offers, through the candidate definer functions.
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, useEmployerWorld } from './__tests__/employer-world.js';

/** A fixed-offset zone in which it is 12:00 now (Etc/GMT signs are inverted). */
function middayZone(now: Date = new Date()): string {
  const offset = 12 - now.getUTCHours();
  if (offset === 0) return 'Etc/GMT';
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

describe.skipIf(DATABASE_URL === undefined)('T-837 booking and the waitlist', () => {
  const world = useEmployerWorld();
  let admin: pg.Pool;
  const users = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const EV = randomUUID();
  const booths = [randomUUID(), randomUUID()] as const;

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
  const call = async (user: string, text: string, args: unknown[]): Promise<string> => {
    try {
      const r = await asApp(user, (c) => c.query<{ v: unknown }>(`SELECT ${text} AS v`, args));
      return String(r.rows[0]?.v);
    } catch (e) {
      return `ERR ${(e as Error).message}`;
    }
  };
  const book = (u: string, slot: string) => call(u, 'event_book($1)', [slot]);
  const UUID = /^[0-9a-f-]{36}$/;

  /** A slot that starts `startsInMinutes` after the event does. */
  async function slot(booth: string, startsInMinutes: number): Promise<string> {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO event_slots (id, event_id, booth_id, starts_at) SELECT $1::uuid, $2::uuid, $3::uuid, starts_at + ($4 || ' minutes')::interval FROM events WHERE id = $2`,
      [id, EV, booth, String(startsInMinutes)],
    );
    return id;
  }
  const setTimes = (start: string, opens: string | null, r2: string | null, all: string | null) =>
    admin.query(
      `UPDATE events SET starts_at = now() + $1::interval, ends_at = now() + $1::interval + interval '3 hours',
         booking_opens_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() + $2::interval END,
         round2_opens_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() + $3::interval END,
         open_to_all_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() + $4::interval END
       WHERE id = $5`,
      [start, opens, r2, all, EV],
    );

  beforeEach(async () => {
    admin = world.admin;
    await admin.query('TRUNCATE events CASCADE');
    await admin.query('TRUNCATE event_registrations, event_bookings, event_slots, event_waitlist');
    for (const [i, u] of users.entries())
      await admin.query(
        `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [u, `w_${u}`, `b${String(i)}@x.test`],
      );
    await admin.query(
      `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, is_test, listed)
       VALUES ($1, $2, 'fair', 'online', 'Fair', 'America/New_York', now() + interval '5 days', now() + interval '5 days 3 hours', 100, 'published', 'open', false, true)`,
      [EV, ids.orgA],
    );
    for (const [i, b] of booths.entries())
      await admin
        .query(
          `INSERT INTO event_orgs (event_id, org_id, role, state) VALUES ($1, $2, 'employer', 'accepted') ON CONFLICT DO NOTHING`,
          [EV, i === 0 ? ids.orgA : ids.orgB],
        )
        .then(() =>
          admin.query(`INSERT INTO event_booths (id, event_id, org_id) VALUES ($1, $2, $3)`, [
            b,
            EV,
            i === 0 ? ids.orgA : ids.orgB,
          ]),
        );
    for (const u of users) await call(u, 'event_register($1)', [EV]);
    await setTimes('5 days', null, null, null);
  });

  it('books a free slot once, and refuses a taken slot and a person who is not registered', async () => {
    const s = await slot(booths[0], 60);
    expect(await book(users[0], s)).toMatch(UUID);
    expect(await book(users[1], s)).toContain('slot_taken');
    const stranger = randomUUID();
    await admin.query(`INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)`, [
      stranger,
      `w_${stranger}`,
      's@x.test',
    ]);
    expect(await book(stranger, await slot(booths[0], 120))).toContain('not_registered');
    expect(await book(users[0], randomUUID())).toContain('no_such_slot');
    expect((await admin.query(`SELECT state FROM event_slots WHERE id = $1`, [s])).rows[0]).toEqual(
      { state: 'booked' },
    );
  });

  it('round 1 lets a person hold three bookings, and from round 2 six with two per employer', async () => {
    await setTimes('5 days', '-1 hour', '2 days', '3 days');
    const a = [
      await slot(booths[0], 10),
      await slot(booths[0], 30),
      await slot(booths[0], 50),
      await slot(booths[0], 70),
    ];
    // Round 1 has no per-employer cap: three with one employer, the fourth is over the total.
    for (const s of a.slice(0, 3)) expect(await book(users[0], s)).toMatch(UUID);
    expect(await book(users[0], a[3] as string)).toContain('person_cap');
    // Round 2: six in total, two with one employer.
    await setTimes('5 days', '-3 hours', '-1 hour', '3 days');
    expect(await book(users[0], a[3] as string)).toContain('employer_cap');
    const b = await slot(booths[1], 90);
    expect(await book(users[0], b)).toMatch(UUID);
  });

  it('is closed before round 1 opens and once the event is over, and refuses two slots at one time', async () => {
    const s = await slot(booths[0], 10);
    await setTimes('5 days', '1 day', '2 days', '3 days');
    expect(await book(users[0], s)).toContain('not_open');
    await setTimes('-4 hours', '-2 days', null, null);
    expect(await book(users[0], s)).toContain('closed');
    await setTimes('5 days', null, null, null);
    const t1 = await slot(booths[0], 200);
    await admin.query(
      `INSERT INTO event_slots (event_id, booth_id, starts_at) SELECT event_id, $2, starts_at FROM event_slots WHERE id = $1`,
      [t1, booths[1]],
    );
    const t2 = (
      await admin.query<{ id: string }>(`SELECT id FROM event_slots WHERE booth_id = $1`, [
        booths[1],
      ])
    ).rows[0]?.id as string;
    expect(await book(users[0], t1)).toMatch(UUID);
    expect(await book(users[0], t2)).toContain('overlap');
  });

  it('offers a freed slot to the first in the queue only, holds it, and books it on take', async () => {
    const s = await slot(booths[0], 60);
    const bk = await book(users[0], s);
    expect(await call(users[1], 'event_waitlist_join($1)', [s])).toMatch(UUID);
    expect(await call(users[2], 'event_waitlist_join($1)', [s])).toMatch(UUID);
    expect(await call(users[3], 'event_waitlist_join($1)', [randomUUID()])).toContain(
      'no_such_slot',
    );
    expect(await call(users[0], 'event_cancel_booking($1)', [bk])).toBe('true');
    const q = await admin.query<{ user_id: string; state: string; ms: number }>(
      `SELECT user_id, state, extract(epoch FROM offer_ends_at - now())::int AS ms FROM event_waitlist ORDER BY seq`,
    );
    expect(q.rows.map((r) => r.state)).toEqual(['offered', 'waiting']);
    expect(q.rows[0]?.user_id).toBe(users[1]);
    // 5 days away: the long window, 12 hours.
    expect(q.rows[0]?.ms).toBeGreaterThan(11 * 3600);
    expect((await admin.query(`SELECT state FROM event_slots WHERE id = $1`, [s])).rows[0]).toEqual(
      { state: 'offered' },
    );
    expect(await book(users[3], s)).toContain('slot_taken');
    const entry = q.rows[0]
      ? ((
          await admin.query<{ id: string }>(`SELECT id FROM event_waitlist WHERE state = 'offered'`)
        ).rows[0]?.id as string)
      : '';
    expect(await call(users[2], 'event_waitlist_take($1)', [entry])).toContain('no_offer');
    expect(await call(users[1], 'event_waitlist_take($1)', [entry])).toMatch(UUID);
    expect((await admin.query(`SELECT state FROM event_slots WHERE id = $1`, [s])).rows[0]).toEqual(
      { state: 'booked' },
    );
    expect(
      (
        await admin.query<{ state: string }>(`SELECT state FROM event_waitlist ORDER BY seq`)
      ).rows.map((r) => r.state),
    ).toEqual(['taken', 'waiting']);
  });

  it('passes an offer on when it is declined or has run out, and gives a shorter window near the start', async () => {
    await setTimes('30 hours', null, null, null);
    const s = await slot(booths[0], 60);
    const bk = await book(users[0], s);
    await call(users[1], 'event_waitlist_join($1)', [s]);
    await call(users[2], 'event_waitlist_join($1)', [s]);
    await call(users[0], 'event_cancel_booking($1)', [bk]);
    const first = (
      await admin.query<{ id: string; ms: number }>(
        `SELECT id, extract(epoch FROM offer_ends_at - now())::int AS ms FROM event_waitlist WHERE state = 'offered'`,
      )
    ).rows[0];
    expect(first?.ms).toBeLessThanOrEqual(7200);
    expect(first?.ms).toBeGreaterThan(7000);
    // It runs out: the person cannot take it, and the next in the queue is asked.
    await admin.query(`ALTER TABLE event_waitlist DISABLE TRIGGER USER`);
    await admin.query(
      `UPDATE event_waitlist SET offer_ends_at = now() - interval '1 minute' WHERE id = $1`,
      [first?.id],
    );
    await admin.query(`ALTER TABLE event_waitlist ENABLE TRIGGER USER`);
    expect(await call(users[1], 'event_waitlist_take($1)', [first?.id])).toBe('null');
    const rows = (
      await admin.query<{ user_id: string; state: string }>(
        `SELECT user_id, state FROM event_waitlist ORDER BY seq`,
      )
    ).rows;
    expect(rows.map((r) => r.state)).toEqual(['expired', 'offered']);
    // The second person declines: nobody is left, and the slot is open for anyone.
    const second = (
      await admin.query<{ id: string }>(`SELECT id FROM event_waitlist WHERE state = 'offered'`)
    ).rows[0]?.id;
    expect(await call(users[2], 'event_waitlist_leave($1)', [second])).toBe('true');
    expect((await admin.query(`SELECT state FROM event_slots WHERE id = $1`, [s])).rows[0]).toEqual(
      { state: 'open' },
    );
    expect(await book(users[3], s)).toMatch(UUID);
  });

  it('gives the 10-minute window on the day, skips someone who cancelled their registration, and hides the queue of others', async () => {
    await setTimes('2 hours', null, null, null);
    // "On the day" is the event's local day, so put the zone where it is midday now: a fixed zone
    // made this test fail in the two hours before that zone's midnight.
    await admin.query('UPDATE events SET time_zone = $1 WHERE id = $2', [middayZone(), EV]);
    const s = await slot(booths[0], 30);
    const bk = await book(users[0], s);
    await call(users[1], 'event_waitlist_join($1)', [s]);
    await call(users[2], 'event_waitlist_join($1)', [s]);
    await call(users[1], 'event_cancel_registration($1)', [EV]);
    await call(users[0], 'event_cancel_booking($1)', [bk]);
    const rows = (
      await admin.query<{ user_id: string; state: string; ms: number | null }>(
        `SELECT user_id, state, extract(epoch FROM offer_ends_at - now())::int AS ms FROM event_waitlist ORDER BY seq`,
      )
    ).rows;
    expect(rows.map((r) => r.state)).toEqual(['left', 'offered']);
    expect(rows[1]?.ms).toBeLessThanOrEqual(600);
    const seen = await asApp(users[3], (c) => c.query(`SELECT id FROM event_waitlist`));
    expect(seen.rows).toHaveLength(0);
    const direct = await asApp(users[2], (c) => c.query(`SELECT id FROM event_waitlist`));
    expect(direct.rows).toHaveLength(1);
  });

  it('shows a registered person the slots as they mean for them, and nobody else anything', async () => {
    const s1 = await slot(booths[0], 10);
    const s2 = await slot(booths[0], 30);
    const s3 = await slot(booths[1], 50);
    await book(users[0], s1);
    await book(users[1], s2);
    await call(users[0], 'event_waitlist_join($1)', [s2]);
    const view = async (u: string) =>
      (
        await asApp(u, (c) =>
          c.query<{ slot_id: string; status: string; employer: string }>(
            'SELECT slot_id, status, employer FROM event_slots_view($1)',
            [EV],
          ),
        )
      ).rows;
    const mine = await view(users[0]);
    expect(mine.map((r) => [r.slot_id, r.status])).toEqual([
      [s1, 'mine'],
      [s2, 'waiting'],
      [s3, 'open'],
    ]);
    expect((await view(users[2])).find((r) => r.slot_id === s1)?.status).toBe('full');
    const stranger = randomUUID();
    await admin.query(`INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)`, [
      stranger,
      `w_${stranger}`,
      'q@x.test',
    ]);
    expect(await view(stranger)).toEqual([]);
  });

  it('never gives one place to two people, also when they ask at the same moment (T-837 AC 2)', async () => {
    const s = await slot(booths[0], 60);
    const bk = await book(users[0], s);
    await call(users[1], 'event_waitlist_join($1)', [s]);
    await call(users[2], 'event_waitlist_join($1)', [s]);
    // The place frees while the second person leaves the queue and a stranger tries to book it.
    const entry2 = (
      await admin.query<{ id: string }>(`SELECT id FROM event_waitlist WHERE user_id = $1`, [
        users[2],
      ])
    ).rows[0]?.id;
    await Promise.all([
      call(users[0], 'event_cancel_booking($1)', [bk]),
      call(users[2], 'event_waitlist_leave($1)', [entry2]),
      book(users[3], s),
    ]);
    const bookings = await admin.query(
      `SELECT user_id FROM event_bookings WHERE slot_id = $1 AND state = 'booked'`,
      [s],
    );
    const offers = await admin.query(
      `SELECT user_id FROM event_waitlist WHERE target_id = $1 AND state = 'offered'`,
      [s],
    );
    // One place: either the stranger has it, or the first in the queue was offered it. Never both.
    expect(bookings.rows.length + offers.rows.length).toBeLessThanOrEqual(1);
    const slotState = (
      await admin.query<{ state: string }>(`SELECT state FROM event_slots WHERE id = $1`, [s])
    ).rows[0]?.state;
    expect(['booked', 'offered', 'open']).toContain(slotState);
    if (offers.rows.length === 1) {
      expect(slotState).toBe('offered');
      // The one offered takes it while another tries at the same moment: exactly one booking results.
      const entry = (
        await admin.query<{ id: string }>(`SELECT id FROM event_waitlist WHERE state = 'offered'`)
      ).rows[0]?.id;
      await Promise.all([call(users[1], 'event_waitlist_take($1)', [entry]), book(users[3], s)]);
      expect(
        (
          await admin.query(
            `SELECT 1 FROM event_bookings WHERE slot_id = $1 AND state = 'booked'`,
            [s],
          )
        ).rows,
      ).toHaveLength(1);
    }
  });

  it('cancelling a registration frees the slots the person held and offers them on (W2)', async () => {
    const s = await slot(booths[0], 60);
    await book(users[0], s);
    await call(users[1], 'event_waitlist_join($1)', [s]);
    expect(await call(users[0], 'event_cancel_registration($1)', [EV])).toBe('true');
    const state = async () => ({
      slot: (
        await admin.query<{ state: string }>(`SELECT state FROM event_slots WHERE id = $1`, [s])
      ).rows[0]?.state,
      queue: (
        await admin.query<{ state: string }>(`SELECT state FROM event_waitlist ORDER BY seq`)
      ).rows.map((r) => r.state),
    });
    expect(await state()).toEqual({ slot: 'offered', queue: ['offered'] });
    // The person offered the place cancels their own registration: it passes to the next, or frees up.
    await call(users[2], 'event_waitlist_join($1)', [s]);
    expect(await call(users[1], 'event_cancel_registration($1)', [EV])).toBe('true');
    expect(await state()).toEqual({ slot: 'offered', queue: ['passed', 'offered'] });
    expect(await call(users[2], 'event_cancel_registration($1)', [EV])).toBe('true');
    expect(await state()).toEqual({ slot: 'open', queue: ['passed', 'passed'] });
    expect(await book(users[3], s)).toMatch(UUID);
  });
});

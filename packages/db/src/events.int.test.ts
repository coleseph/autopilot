/**
 * T-837 part 1 (docs/design/T-835.md sections 2.1 and 8), real Postgres: the event tables, who
 * reads them, and the two writers of events.status against the reducer in packages/core.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canMoveEvent,
  EVENT_KINDS,
  EVENT_PLACES,
  EVENT_STATES,
  eventLimits,
  type EventActor,
} from '@autopilot/core';
import { asRole, DATABASE_URL, sqlState } from './__tests__/db.js';
import { DENIED, ids, rows, stateOf, TRACE, useEmployerWorld } from './__tests__/employer-world.js';
import { withEmployerTx } from './tx.js';

const CHECK = '23514';

describe.skipIf(DATABASE_URL === undefined)(
  'T-837 events: tables, reads and the life cycle',
  () => {
    const world = useEmployerWorld();
    let admin: pg.Pool;
    const student = randomUUID();
    const other = randomUUID();
    const ev = {
      a: randomUUID(),
      b: randomUUID(),
      draft: randomUUID(),
      test: randomUUID(),
      inv: randomUUID(),
    };

    const insertEvent = (id: string, org: string, status: string, extra = '') =>
      admin.query(
        `INSERT INTO events (id, host_org_id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, address ${extra ? ', is_test' : ''})
       VALUES ($1, $2, 'fair', 'in_person', 'Fair', 'America/New_York', now() + interval '2 days', now() + interval '2 days 3 hours', 100, $3, '1 Main St' ${extra ? ', true' : ''})`,
        [id, org, status],
      );

    beforeEach(async () => {
      admin = world.admin;
      await admin.query('TRUNCATE events CASCADE');
      await admin.query('TRUNCATE event_registrations, event_bookings, event_slots');
      await admin.query(
        `INSERT INTO users (id, workos_user_id, email) VALUES ($1, $3, 's@x.test'), ($2, $4, 'o@x.test') ON CONFLICT DO NOTHING`,
        [student, other, `w_${student}`, `w_${other}`],
      );
      await insertEvent(ev.a, ids.orgA, 'published');
      await insertEvent(ev.b, ids.orgB, 'published');
      await insertEvent(ev.draft, ids.orgA, 'draft');
      await insertEvent(ev.test, ids.orgA, 'published', 'test');
      await insertEvent(ev.inv, ids.orgA, 'published');
      await admin.query(`UPDATE events SET listed = true WHERE id = $1`, [ev.b]);
      await admin.query(`UPDATE events SET listed = true, access = 'invitation' WHERE id = $1`, [
        ev.inv,
      ]);
      await admin.query(
        `INSERT INTO event_orgs (event_id, org_id, role, state) VALUES ($1, $2, 'employer', 'accepted')`,
        [ev.b, ids.orgA],
      );
      await admin.query(
        `INSERT INTO event_booths (event_id, org_id, text) VALUES ($1, $2, 'Hello')`,
        [ev.b, ids.orgA],
      );
      await admin.query(
        `INSERT INTO event_slots (event_id, booth_id, starts_at) SELECT $1, id, now() FROM event_booths`,
        [ev.b],
      );
      await admin.query(
        `INSERT INTO event_registrations (event_id, user_id, code_ref) VALUES ($1, $2, 'AAAAAAAA'), ($1, $3, 'BBBBBBBB')`,
        [ev.a, student, other],
      );
    });

    it('a candidate reads published events, never a draft or a test event, and only their own registration', async () => {
      await asRole(admin, 'autopilot_app', student, async (c) => {
        const r = await c.query<{ id: string }>('SELECT id FROM events ORDER BY id');
        // ev.a: open but not listed, read through the person's own registration; ev.b: open and listed;
        // ev.inv: invitation only, no registration, so not readable (address included).
        expect(r.rows.map((x) => x.id).sort()).toEqual([ev.a, ev.b].sort());
        expect(await sqlState(c, 'SELECT is_test FROM events')).toBe(DENIED);
        expect(await sqlState(c, 'SELECT created_by FROM events')).toBe(DENIED);
        const reg = await c.query('SELECT user_id FROM event_registrations');
        expect(reg.rows).toEqual([{ user_id: student }]);
        expect((await c.query('SELECT id FROM event_booths')).rowCount).toBe(1);
        expect(await sqlState(c, 'SELECT * FROM event_slots')).toBe(DENIED);
        expect(await sqlState(c, "UPDATE events SET status = 'live'")).toBe(DENIED);
        expect(
          await sqlState(
            c,
            "INSERT INTO event_registrations (event_id, user_id, code_ref) VALUES ('" +
              ev.a +
              "', '" +
              student +
              "', 'CCCCCCCC')",
          ),
        ).toBe(DENIED);
      });
    });

    it('a stranger reads no invitation or unlisted event, and no booth or session of one', async () => {
      await admin.query(
        `INSERT INTO event_sessions (event_id, type, title, starts_at, ends_at, capacity)
         VALUES ($1, 'talk', 'T', now(), now() + interval '1 hour', 10)`,
        [ev.inv],
      );
      await asRole(admin, 'autopilot_app', randomUUID(), async (c) => {
        const r = await c.query<{ id: string }>('SELECT id, address FROM events');
        expect(r.rows.map((x) => x.id)).toEqual([ev.b]);
        expect((await c.query('SELECT 1 FROM event_sessions')).rowCount).toBe(0);
      });
      await admin.query(
        `INSERT INTO event_registrations (event_id, user_id, code_ref) VALUES ($1, $2, 'DDDDDDDD')`,
        [ev.inv, student],
      );
      await asRole(admin, 'autopilot_app', student, async (c) => {
        expect((await c.query('SELECT 1 FROM events WHERE id = $1', [ev.inv])).rowCount).toBe(1);
        expect((await c.query('SELECT 1 FROM event_sessions')).rowCount).toBe(1);
      });
    });

    it('an organisation reads the events it hosts or joins, nothing of another, and no candidate rows', async () => {
      const read = (org: string, user: string) =>
        withEmployerTx(world.db, { employerUserId: user, orgId: org }, async (tx) => ({
          events: (await rows<{ id: string }>(tx, sql`SELECT id FROM events`))
            .map((r) => r.id)
            .sort(),
          booths: (await rows<{ org_id: string }>(tx, sql`SELECT org_id FROM event_booths`)).length,
        }));
      expect((await read(ids.orgA, ids.a1)).events).toEqual(
        [ev.a, ev.b, ev.draft, ev.test, ev.inv].sort(),
      );
      expect((await read(ids.orgA, ids.a1)).booths).toBe(1);
      expect(await read(ids.orgB, ids.b1)).toEqual({ events: [ev.b], booths: 0 });
      await withEmployerTx(world.db, { employerUserId: ids.b1, orgId: ids.orgB }, async (tx) => {
        for (const t of ['event_registrations', 'event_bookings', 'event_slots'])
          expect(await stateOf(tx, sql.raw(`SELECT 1 FROM ${t}`)), t).toBe(DENIED);
        expect(await stateOf(tx, sql`UPDATE events SET title = 'x'`)).toBe(DENIED);
      });
    });

    it('the database holds the event sizes, the grid and the times that core names', async () => {
      for (const kind of EVENT_KINDS)
        for (const place of EVENT_PLACES) {
          const max = eventLimits(kind, place).attendees;
          const attempt = (capacity: number) =>
            admin.query(
              `INSERT INTO events (kind, place, title, time_zone, starts_at, ends_at, capacity, address)
             VALUES ($1, $2, 't', 'UTC', now(), now() + interval '1 hour', $3, 'x') RETURNING id`,
              [kind, place, capacity],
            );
          await attempt(max);
          await expect(attempt(max + 1), `${kind} ${place}`).rejects.toMatchObject({ code: CHECK });
        }
      const row = (status: string, extra: string) =>
        admin.query(
          `INSERT INTO events (kind, place, title, time_zone, starts_at, ends_at, capacity, status, address)
         VALUES ('fair', 'in_person', 't', 'UTC', now(), now() + interval ${extra}, 10, $1, null)`,
          [status],
        );
      await row('draft', "'1 hour'");
      await expect(row('published', "'1 hour'")).rejects.toMatchObject({ code: CHECK });
      await expect(row('draft', "'-1 hour'")).rejects.toMatchObject({ code: CHECK });
      await expect(
        admin.query(
          `INSERT INTO events (kind, place, title, time_zone, starts_at, ends_at, capacity, slot_minutes)
         VALUES ('fair', 'online', 't', 'UTC', now(), now() + interval '1 hour', 10, 4)`,
        ),
      ).rejects.toMatchObject({ code: CHECK });
    });

    describe('events.status has two writers, and both follow the reducer', () => {
      const asHost = (org: string, user: string, to: string, reason: string | null) =>
        withEmployerTx(world.db, { employerUserId: user, orgId: org }, async (tx) => {
          return rows<{ s: string }>(
            tx,
            sql`SELECT employer_event_transition(${ev.a}::uuid, ${to}, ${reason}, ${TRACE}) AS s`,
          );
        });

      const asSweep = async (to: string, reason: string | null) => {
        const c = await admin.connect();
        try {
          await c.query('BEGIN');
          await c.query('SET LOCAL ROLE autopilot_worker');
          await c.query("SELECT set_config('app.system_scope', 'event_sweep', true)");
          const r = await c.query<{ s: string }>(
            'SELECT event_transition($1::uuid, $2, $3, $4) AS s',
            [ev.a, to, reason, TRACE],
          );
          return r.rows[0]?.s;
        } finally {
          await c.query('ROLLBACK');
          c.release();
        }
      };

      it('every pair of states, for the host and for the sweep, agrees with canMoveEvent', async () => {
        for (const actor of ['host', 'worker'] as EventActor[])
          for (const from of EVENT_STATES)
            for (const to of EVENT_STATES) {
              await admin.query('UPDATE events SET status = $2 WHERE id = $1', [ev.a, from]);
              const reason = to === 'held' || to === 'cancelled' ? 'test_reason' : null;
              const run = () =>
                actor === 'host' ? asHost(ids.orgA, ids.a1, to, reason) : asSweep(to, reason);
              if (canMoveEvent(from, to, actor)) await run();
              else await expect(run(), `${actor}: ${from} to ${to}`).rejects.toBeTruthy();
            }
      });

      it('refuses a viewer, another organisation, a candidate and a sweep without its scope', async () => {
        await admin.query(`UPDATE events SET status = 'draft' WHERE id = $1`, [ev.a]);
        await expect(asHost(ids.orgB, ids.b1, 'checking', null)).rejects.toBeTruthy();
        await expect(
          asRole(admin, 'autopilot_worker', null, (c) =>
            c.query("SELECT event_transition($1::uuid, 'checking', null, 't')", [ev.a]),
          ),
        ).rejects.toMatchObject({ code: DENIED });
        await expect(
          asRole(admin, 'autopilot_app', student, (c) =>
            c.query("SELECT employer_event_transition($1::uuid, 'checking', null, 't')", [ev.a]),
          ),
        ).rejects.toMatchObject({ code: DENIED });
        const [{ status }] = (
          await admin.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [ev.a])
        ).rows as [{ status: string }];
        expect(status).toBe('draft');
      });

      it('a host move is audited with its trace, and a reason is a code', async () => {
        await admin.query(`UPDATE events SET status = 'draft' WHERE id = $1`, [ev.a]);
        await asHost(ids.orgA, ids.a1, 'checking', null);
        const audit = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM employer_audit_events
          WHERE action = 'event.checking' AND subject_id = $1 AND trace_id = $2 AND created_at >= $3`,
          [ev.a, TRACE, world.mark],
        );
        expect(audit.rows[0]?.n).toBe(1);
        await expect(asHost(ids.orgA, ids.a1, 'cancelled', 'Not a code!')).rejects.toBeTruthy();
        await expect(asHost(ids.orgA, ids.a1, 'cancelled', null)).rejects.toBeTruthy();
      });

      it('a member whose membership is gone moves nothing', async () => {
        await admin.query(`UPDATE events SET status = 'draft' WHERE id = $1`, [ev.a]);
        await admin.query('DELETE FROM employer_memberships WHERE employer_user_id = $1', [ids.a2]);
        await expect(asHost(ids.orgA, ids.a2, 'checking', null)).rejects.toBeTruthy();
        const r = await admin.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [
          ev.a,
        ]);
        expect(r.rows[0]?.status).toBe('draft');
      });

      it('a sweep move is audited with its trace and the reason, and has no employer user', async () => {
        await admin.query(`UPDATE events SET status = 'checking' WHERE id = $1`, [ev.a]);
        const c = await admin.connect();
        try {
          await c.query('BEGIN');
          await c.query('SET LOCAL ROLE autopilot_worker');
          await c.query("SELECT set_config('app.system_scope', 'event_sweep', true)");
          await c.query(
            "SELECT event_transition($1::uuid, 'held', 'needs_look', 'trace-sweep-1')",
            [ev.a],
          );
          await c.query('RESET ROLE');
          const a = await c.query(
            `SELECT org_id, employer_user_id, subject_id FROM employer_audit_events
             WHERE action = 'system.event.held' AND trace_id = 'trace-sweep-1'`,
          );
          expect(a.rows).toEqual([
            { org_id: ids.orgA, employer_user_id: null, subject_id: `${ev.a}:needs_look` },
          ]);
        } finally {
          await c.query('ROLLBACK');
          c.release();
        }
      });
    });

    it('the retention purge reads and deletes the old candidate rows, and only those', async () => {
      const old = randomUUID();
      const recent = randomUUID();
      for (const [id, days] of [
        [old, 91],
        [recent, 89],
      ] as const) {
        await insertEvent(id, ids.orgA, 'ended');
        await admin.query(
          `UPDATE events SET starts_at = now() - interval '${days + 1} days', ends_at = now() - interval '${days} days' WHERE id = $1`,
          [id],
        );
        await admin.query(
          `INSERT INTO event_slots (event_id, mentor_id, starts_at) VALUES ($1, $2, now())`,
          [id, randomUUID()],
        );
      }
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE autopilot_worker');
        await c.query("SELECT set_config('app.system_scope', 'retention_purge', true)");
        const del = await c.query(
          `DELETE FROM event_slots s WHERE EXISTS (SELECT 1 FROM events p WHERE p.id = s.event_id AND p.ends_at < now() - interval '90 days')`,
        );
        expect(del.rowCount).toBe(1);
        expect(await sqlState(c, 'SELECT title FROM events')).toBe(DENIED);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    });
  },
);

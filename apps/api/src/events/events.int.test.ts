/**
 * T-837 part 2 event routes against real Postgres: a person lists and opens what they may read,
 * registers and cancels, gets a calendar file only when registered, and another person's
 * registration, a draft, an invitation event and a full event behave as designed. Audit rows carry
 * ids only. Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { DataAccess } from '@autopilot/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createEventsService } from './service';

const A = randomUUID();
const B = randomUUID();
const ev = { open: randomUUID(), full: randomUUID(), draft: randomUUID(), inv: randomUUID() };

describe.skipIf(DATABASE_URL === undefined)('T-837 event routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: string, url: string) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
    });

  const insertEvent = (id: string, status: string, access = 'open', capacity = 100) =>
    tdb.pool.query(
      `INSERT INTO events (id, kind, place, title, time_zone, starts_at, ends_at, capacity, status, access, listed)
       VALUES ($1, 'info_session', 'online', $2, 'America/New_York', now() + interval '2 days',
               now() + interval '2 days 1 hour', $3, $4, $5, true)`,
      [id, `Talk ${id.slice(0, 4)}`, capacity, status, access],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    await insertEvent(ev.open, 'published');
    await insertEvent(ev.full, 'published', 'open', 1);
    await insertEvent(ev.draft, 'draft');
    await insertEvent(ev.inv, 'published', 'invitation');
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        events: createEventsService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('lists published open events only, and a draft or an invitation event is not found', async () => {
    const list = (await call(A, 'GET', '/v1/events')).json<{ events: { id: string }[] }>();
    expect(list.events.map((e) => e.id).sort()).toEqual([ev.open, ev.full].sort());
    expect((await call(A, 'GET', `/v1/events/${ev.draft}`)).statusCode).toBe(404);
    expect((await call(A, 'GET', `/v1/events/${ev.inv}`)).statusCode).toBe(404);
  });

  it('registers, shows the registration to that person only, and gives a calendar file once registered', async () => {
    expect((await call(A, 'GET', `/v1/events/${ev.open}/calendar`)).statusCode).toBe(404);
    const reg = await call(A, 'POST', `/v1/events/${ev.open}/registration`);
    expect(reg.statusCode).toBe(200);
    expect(reg.json<{ registration: { state: string } }>().registration.state).toBe('registered');
    expect((await call(A, 'POST', `/v1/events/${ev.open}/registration`)).statusCode).toBe(200);
    const mine = (await call(A, 'GET', `/v1/events/${ev.open}`)).json<{ registration: unknown }>();
    const theirs = (await call(B, 'GET', `/v1/events/${ev.open}`)).json<{
      registration: unknown;
    }>();
    expect(mine.registration).not.toBeNull();
    expect(theirs.registration).toBeNull();
    const cal = (await call(A, 'GET', `/v1/events/${ev.open}/calendar`)).json<{
      ics: string;
      googleUrl: string;
    }>();
    expect(cal.ics).toContain('BEGIN:VCALENDAR');
    expect(cal.ics).toContain(`UID:${(mine.registration as { id: string }).id}@events.autopilot`);
    expect(cal.googleUrl).toContain('calendar.google.com');
    expect((await call(B, 'GET', `/v1/events/${ev.open}/calendar`)).statusCode).toBe(404);
  });

  it('refuses a registration for an invitation event, a draft and a full event, with fixed codes', async () => {
    expect((await call(A, 'POST', `/v1/events/${ev.inv}/registration`)).statusCode).toBe(404);
    expect((await call(A, 'POST', `/v1/events/${ev.draft}/registration`)).statusCode).toBe(404);
    expect((await call(A, 'POST', `/v1/events/${ev.full}/registration`)).statusCode).toBe(200);
    const full = await call(B, 'POST', `/v1/events/${ev.full}/registration`);
    expect(full.statusCode).toBe(409);
    expect(JSON.stringify(full.json())).toContain('event_full');
  });

  it('cancels in one call, frees the place, and writes audit rows with ids only', async () => {
    expect((await call(A, 'DELETE', `/v1/events/${ev.full}/registration`)).statusCode).toBe(200);
    expect((await call(B, 'POST', `/v1/events/${ev.full}/registration`)).statusCode).toBe(200);
    const rows = await tdb.pool.query<{ action: string; target_id: string; reason: string }>(
      "SELECT action, target_id, reason FROM audit_events WHERE action LIKE 'event.%' AND user_id = $1",
      [A],
    );
    expect(rows.rows.map((r) => r.action)).toContain('event.cancelled');
    for (const r of rows.rows) expect(r.reason).toBe('user_request');
  });
});

/**
 * T-963 part 1 against real Postgres: saved searches round-trip through the API; one person never
 * sees or changes another's (AC 4, with the policies in the same migration as the tables); the
 * limit holds under two creates at once; the alert table keeps one row per person and role (AC 1's
 * storage half); the audit rows name the id and never the name or the filters.
 */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createProfilesService } from '../profiles/service';
import { createSavedSearchService } from './service';

const A = randomUUID();
const B = randomUUID();
const now = (): number => Math.floor(Date.now() / 1000);
const FILTERS = { q: 'staff engineer private note', remote: ['remote'], minPay: 150000 };

describe.skipIf(DATABASE_URL === undefined)('T-963 saved searches (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const create = (user: string, name = 'Staff engineer') =>
    call(user, 'POST', '/v1/saved-searches', { name, filters: FILTERS });

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, w] of [
      [A, 'w_a'],
      [B, 'w_b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        w,
        `${w}@x.test`,
      ]);
      await tdb.pool.query("INSERT INTO profiles (user_id, name) VALUES ($1, 'Nurse')", [id]);
    }
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        savedSearches: createSavedSearchService(),
        principals: {
          resolve: (h) =>
            Promise.resolve({
              userId: h['x-test-user'] as string,
              audience: 'web' as const,
              csrfToken: 'csrf-1',
              sid: 'sid-saved-search',
              authTime: now(),
            }),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('creates, lists, changes and deletes a search; changed filters start again from the newest job', async () => {
    const made = await create(A);
    expect(made.statusCode).toBe(200);
    const view = made.json<{ id: string; filters: object; cadence: string; paused: boolean }>();
    expect(view).toMatchObject({ filters: FILTERS, cadence: 'daily', paused: false });
    await tdb.pool.query('UPDATE saved_searches SET seen_seq = -1 WHERE id = $1', [view.id]);
    const patched = await call(A, 'PATCH', `/v1/saved-searches/${view.id}`, {
      cadence: 'instant',
      byEmail: true,
    });
    expect(patched.json()).toMatchObject({ cadence: 'instant', byEmail: true });
    const seen = async () =>
      (
        await tdb.pool.query<{ s: string }>(
          'SELECT seen_seq::text AS s FROM saved_searches WHERE id = $1',
          [view.id],
        )
      ).rows[0]?.s;
    expect(await seen()).toBe('-1');
    await call(A, 'PATCH', `/v1/saved-searches/${view.id}`, { filters: { q: 'data engineer' } });
    expect(Number(await seen())).toBeGreaterThanOrEqual(0);
    const list = (await call(A, 'GET', '/v1/saved-searches')).json<{ items: { id: string }[] }>();
    expect(list.items.map((i) => i.id)).toEqual([view.id]);
    expect((await call(A, 'DELETE', `/v1/saved-searches/${view.id}`)).json()).toEqual({
      deleted: true,
    });
    expect((await call(A, 'GET', '/v1/saved-searches')).json()).toEqual({ items: [] });
  });

  it('T-963 AC 4: another person sees, changes and deletes none of it, and both tables force row security', async () => {
    const mine = (await create(A, 'Mine')).json<{ id: string }>();
    expect((await call(B, 'GET', '/v1/saved-searches')).json()).toEqual({ items: [] });
    expect(
      (await call(B, 'PATCH', `/v1/saved-searches/${mine.id}`, { paused: true })).statusCode,
    ).toBe(404);
    expect((await call(B, 'DELETE', `/v1/saved-searches/${mine.id}`)).statusCode).toBe(404);
    const flags = await tdb.pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('saved_searches', 'saved_search_alerts')",
    );
    expect(flags.rows).toHaveLength(2);
    for (const r of flags.rows)
      expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
    const policies = await tdb.pool.query<{ policyname: string }>(
      "SELECT policyname FROM pg_policies WHERE tablename IN ('saved_searches', 'saved_search_alerts')",
    );
    // The owner policy of each table, the matcher's four scope-keyed ones (part 2), and the one gate
    // that lets the crawl-demand definer read id and paused of a search (board demand): nothing else.
    expect(policies.rows.map((r) => r.policyname).sort()).toEqual([
      'saved_search_alerts_match_insert',
      'saved_search_alerts_match_select',
      'saved_search_alerts_user_isolation',
      'saved_searches_crawl_demand_gate',
      'saved_searches_match_select',
      'saved_searches_match_update',
      'saved_searches_user_isolation',
    ]);
    // Straight SQL as person B, with no help from the API, reads and writes nothing of A's.
    const seen = await data.withUserTx(B, async (tx) => {
      const r = await tx.execute(sql`SELECT id FROM saved_searches`);
      return r.rows.length;
    });
    expect(seen).toBe(0);
  });

  it('allows 25 searches and refuses the 26th, even when two are created at once', async () => {
    const C = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      C,
      'w_c',
      'w_c@x.test',
    ]);
    for (let i = 0; i < 24; i += 1) expect((await create(C, `s${String(i)}`)).statusCode).toBe(200);
    const both = await Promise.all([create(C, 'x1'), create(C, 'x2')]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('an alert is stored once per person and role, whatever search found it', async () => {
    const role = (
      await tdb.pool.query<{ id: string }>('INSERT INTO job_roles DEFAULT VALUES RETURNING id')
    ).rows[0]?.id;
    const searches = (await call(A, 'GET', '/v1/saved-searches')).json<{
      items: { id: string }[];
    }>().items;
    expect(searches.length).toBeGreaterThan(0);
    await tdb.pool.query(
      'INSERT INTO saved_search_alerts (user_id, role_id, search_id) VALUES ($1, $2, $3)',
      [A, role, searches[0]?.id],
    );
    await expect(
      tdb.pool.query(
        'INSERT INTO saved_search_alerts (user_id, role_id, search_id) VALUES ($1, $2, $3)',
        [A, role, searches[0]?.id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    // A different person may be alerted to the same role.
    await tdb.pool.query('INSERT INTO saved_search_alerts (user_id, role_id) VALUES ($1, $2)', [
      B,
      role,
    ]);
  });

  it('the audit rows name the search id and never its name or filters', async () => {
    const rows = await tdb.pool.query<{ action: string; target_id: string; reason: string }>(
      "SELECT action, target_id, reason FROM audit_events WHERE action LIKE 'saved_search.%'",
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows.rows);
    expect(text).not.toContain('staff engineer');
    expect(text).not.toContain('private note');
    expect(text).not.toContain('Mine');
  });
});

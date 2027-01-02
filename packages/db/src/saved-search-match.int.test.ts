/**
 * T-963 part 2 on real Postgres: new jobs are matched to saved searches as they arrive, the same
 * filters as the search page decide, a role alerts a person once whatever found it (AC 1), the
 * policies answer only the `saved_search_match` scope, and the worker changes nothing in a search
 * but how far it has looked.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedJobSearch } from './__tests__/seed-job-search.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';
import type { Database } from './client.js';
import {
  dueSavedSearches,
  indexCeiling,
  matchSavedSearch,
  matchSql,
  type SavedFilters,
} from './saved-search-match.js';
import { withSystemTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-963 part 2: matching saved searches', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  let worker: Database;
  const A = randomUUID();
  const B = randomUUID();

  const search = async (user: string, filters: SavedFilters, over: { paused?: boolean } = {}) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO saved_searches (user_id, name, filters, paused, seen_seq)
         VALUES ($1, 'n', $2::jsonb, $3, 0) RETURNING id`,
        [user, JSON.stringify(filters), over.paused === true],
      )
    ).rows[0]?.id as string;
  const run = () =>
    withSystemTx(
      worker,
      { scope: 'saved_search_match', reason: 'match saved searches', trace: testTraceOrigin() },
      async (tx) => {
        const ceiling = await indexCeiling(tx);
        const due = await dueSavedSearches(tx, ceiling, 1000);
        let added = 0;
        for (const s of due.searches) added += await matchSavedSearch(tx, s, ceiling, new Date());
        return { due: due.searches.length, skipped: due.skipped, added };
      },
    );
  const alerts = async (user: string) =>
    Number(
      (
        await pool.query<{ n: string }>(
          'SELECT count(*)::text AS n FROM saved_search_alerts WHERE user_id = $1',
          [user],
        )
      ).rows[0]?.n,
    );
  /** One more open role in the index, as the indexer writes it. */
  async function newRole(remote: string, mergedInto?: string): Promise<string> {
    const role = randomUUID();
    const job = randomUUID();
    await pool.query('INSERT INTO job_roles (id, open) VALUES ($1, true)', [role]);
    await pool.query(
      `INSERT INTO jobs (id, title, terms_flags, role_id, source_tier, first_seen_at, last_seen_at, content_changed_at)
       SELECT $1, 'late engineer', terms_flags, $2, 'company_site', now(), now(), now() FROM jobs LIMIT 1`,
      [job, role],
    );
    await pool.query('UPDATE job_roles SET primary_job_id = $1 WHERE id = $2', [job, role]);
    await pool.query(
      `INSERT INTO job_search (role_id, primary_job_id, doc, remote_type, first_listed_at, sponsorship, content_hash,
                               place_ids, countries, source_tiers, source_keys)
       VALUES ($1, $2, to_tsvector('english', 'late engineer'), $3, now(), 'unknown', $4, '{}', '{US}', '{company_site}', '{bench}')`,
      [role, job, remote, `late-${role}`],
    );
    if (mergedInto !== undefined)
      await pool.query('UPDATE job_roles SET merged_into = $1, open = false WHERE id = $2', [
        mergedInto,
        role,
      ]);
    return role;
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    worker = await loginDatabase(tdb, 'worker');
    for (const [id, w] of [
      [A, 'w_a'],
      [B, 'w_b'],
    ] as const)
      await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        w,
        `${w}@ss.test`,
      ]);
    await seedJobSearch(pool, { roles: 30, places: 10, companies: 5 });
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-963 AC 1: finds the roles that match, once, and a second run adds nothing', async () => {
    await search(A, { remote: ['remote'] });
    const first = await run();
    expect(first).toEqual({ due: 1, skipped: 0, added: 10 });
    expect(await alerts(A)).toBe(10);
    expect(await run()).toEqual({ due: 0, skipped: 0, added: 0 });
    expect(await alerts(A)).toBe(10);
  });

  it('T-963 AC 1: a job that arrives later alerts once, however many searches find it, and not at all when it is a copy of one already alerted', async () => {
    await search(A, { remote: ['remote', 'hybrid'] });
    await search(A, { q: 'late engineer' });
    const before = await alerts(A);
    const late = await newRole('remote');
    const out = await run();
    // All three searches are due: the new role is new to each, and the hybrid roles are new to the second.
    expect(out.due).toBe(3);
    expect(await alerts(A)).toBe(
      before + 1 + 10 /* the hybrid roles the second search found now */,
    );
    const forLate = await pool.query(
      'SELECT 1 FROM saved_search_alerts WHERE user_id = $1 AND role_id = $2',
      [A, late],
    );
    expect(forLate.rowCount).toBe(1);
    // A copy that was merged into an alerted role is skipped.
    const copy = await newRole('remote', late);
    const again = await run();
    expect(again.added).toBe(0);
    const forCopy = await pool.query(
      'SELECT 1 FROM saved_search_alerts WHERE user_id = $1 AND role_id = $2',
      [A, copy],
    );
    expect(forCopy.rowCount).toBe(0);
  });

  it('each person is alerted on their own, and a paused search is left alone', async () => {
    await search(B, { q: 'late engineer' });
    await search(B, { q: 'late engineer' }, { paused: true });
    const before = await alerts(B);
    const out = await run();
    expect(out.due).toBe(1);
    expect(await alerts(B)).toBe(before + 2);
  });

  it('the policies answer only the saved_search_match scope', async () => {
    const asWorker = (scope: 'saved_search_match' | 'visibility_stats') =>
      withSystemTx(worker, { scope, reason: 'check scope', trace: testTraceOrigin() }, async (tx) =>
        dueSavedSearches(tx, 10 ** 9, 10),
      );
    expect((await asWorker('saved_search_match')).searches.length).toBeGreaterThan(0);
    expect(await asWorker('visibility_stats')).toEqual({ searches: [], skipped: 0 });
    // The worker's only write to a search is how far it has looked.
    await expect(
      withSystemTx(
        worker,
        { scope: 'saved_search_match', reason: 'check columns', trace: testTraceOrigin() },
        (tx) => tx.execute(sql.raw("UPDATE saved_searches SET name = 'x'")),
      ),
    ).rejects.toThrow();
  });

  it('T-963 AC 1: a stored search that does not parse is skipped once and never stops the others', async () => {
    const good = await search(A, { q: 'late engineer' });
    const bad = (
      await pool.query<{ id: string }>(
        `INSERT INTO saved_searches (user_id, name, filters, seen_seq)
         VALUES ($1, 'n', $2::jsonb, 0) RETURNING id`,
        [B, JSON.stringify({ title: 'not-a-list', minPay: 'x' })],
      )
    ).rows[0]?.id as string;
    await newRole('remote');
    const before = await alerts(A);
    const out = await run();
    expect(out.skipped).toBe(1);
    expect(await alerts(A)).toBeGreaterThan(before);
    // The bad one is moved up to the ceiling, so it is not read again until its filters are saved anew.
    expect((await run()).skipped).toBe(0);
    const seen = await pool.query<{ seen_seq: string }>(
      'SELECT seen_seq::text FROM saved_searches WHERE id = $1',
      [bad],
    );
    expect(Number(seen.rows[0]?.seen_seq)).toBeGreaterThan(0);
    await pool.query('DELETE FROM saved_searches WHERE id IN ($1, $2)', [good, bad]);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-963 AC 2: the matching plan', () => {
  it('T-963 AC 2: a search reads the roles indexed since it looked through the index, never the whole read model', async () => {
    const tdb = await createTestDatabase();
    try {
      await seedJobSearch(tdb.pool, { roles: 6000, places: 20, companies: 20 });
      const user = randomUUID();
      const ceiling = Number(
        (await tdb.pool.query<{ m: string }>('SELECT max(indexed_seq)::text AS m FROM job_search'))
          .rows[0]?.m,
      );
      const stmt = matchSql(
        {
          id: randomUUID(),
          userId: user,
          filters: { q: 'word3 engineer', remote: ['remote'] },
          seenSeq: ceiling - 100,
        },
        ceiling,
        undefined,
        new Date(),
      );
      const text = new PgDialect().sqlToQuery(sql`EXPLAIN (FORMAT JSON) ${stmt}`);
      const res = await tdb.pool.query<{ 'QUERY PLAN': unknown }>(text.sql, text.params);
      const plan = JSON.stringify(res.rows[0]?.['QUERY PLAN']);
      expect(plan).toContain('job_search_indexed_seq_idx');
      expect(plan).not.toMatch(/"Node Type":"Seq Scan","[^}]*"Relation Name":"job_search"/u);
    } finally {
      await tdb.drop();
    }
  }, 120_000);
});

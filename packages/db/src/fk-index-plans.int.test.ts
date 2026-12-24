/**
 * T-806 AC 2, real Postgres 16: with a realistic spread of matches, the lookups a job close, purge
 * or per-job read makes on matches use matches_job_id_idx, and so does the check Postgres runs on
 * matches when a job row is deleted (the foreign key's own lookup).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { seedHotPaths } from './__tests__/seed-hot-paths.js';

describe.skipIf(DATABASE_URL === undefined)('T-806 foreign-key index plans', () => {
  let tdb: TestDatabase;
  let jobId: string;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    await seedHotPaths(tdb.pool, { jobs: 1000, users: 300, matchesPerProfile: 300, titles: 12 });
    const r = await tdb.pool.query<{ id: string }>(
      'SELECT job_id AS id FROM matches ORDER BY job_id LIMIT 1',
    );
    jobId = r.rows[0]?.id as string;
  }, 120_000);
  afterAll(async () => {
    await tdb.drop();
  });

  const plan = async (sql: string, values: unknown[]): Promise<string> => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      // Force the planner to price the real alternatives: an index is only chosen when it is cheaper.
      const r = await c.query<{ 'QUERY PLAN': string }>(`EXPLAIN (COSTS OFF) ${sql}`, values);
      await c.query('ROLLBACK');
      return r.rows.map((x) => x['QUERY PLAN']).join('\n');
    } finally {
      c.release();
    }
  };

  it('has enough matches for the plan to mean something', async () => {
    const r = await tdb.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM matches');
    expect(Number(r.rows[0]?.n)).toBeGreaterThanOrEqual(50_000);
  });

  it('T-806 AC 2: per-job lookups and the foreign-key check on matches use matches_job_id_idx', async () => {
    for (const q of [
      'SELECT 1 FROM matches WHERE job_id = $1',
      // The shape of the check Postgres runs when a job row is deleted or its key updated.
      'SELECT 1 FROM ONLY matches x WHERE job_id OPERATOR(pg_catalog.=) $1 FOR KEY SHARE OF x',
      'SELECT count(*) FROM matches WHERE job_id = ANY($1::uuid[])',
    ]) {
      const p = await plan(q, [q.includes('ANY') ? [jobId] : jobId]);
      expect(p, q).toContain('matches_job_id_idx');
      expect(p, q).not.toMatch(/Seq Scan on matches/u);
    }
  });
});

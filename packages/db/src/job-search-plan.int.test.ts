/**
 * T-961 AC 2, the part that runs on every pull request: the search on a seeded read model (20,000
 * roles) with a text query and four filters uses the indexes, never a sequential scan of
 * `job_search`. The 500,000-role p95 budget runs in the nightly benchmark (`pnpm --filter
 * @autopilot/db bench:search`), where the same assertions run again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSearchSql, placesWithin, type RoleSearchInput } from './job-search-query.js';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';
import { seedJobSearch, type JobSearchSeeded } from './__tests__/seed-job-search.js';
import { withUserTx } from './tx.js';
import type { Database } from './client.js';
import { randomUUID } from 'node:crypto';

/** Every node of a plan that scans `job_search`, as `Node Type` strings. */
export function scansOf(plan: unknown, relation: string): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (typeof n !== 'object' || n === null) return;
    const node = n as Record<string, unknown>;
    if (node['Relation Name'] === relation && typeof node['Node Type'] === 'string') {
      out.push(node['Node Type']);
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(plan);
  return out;
}

describe.skipIf(DATABASE_URL === undefined)('T-961 AC 2: search plan shape', () => {
  let tdb: TestDatabase;
  let db: Database;
  let seeded: JobSearchSeeded;
  const user = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    seeded = await seedJobSearch(tdb.pool, { roles: 20_000, places: 300, companies: 200 });
  }, 120_000);
  afterAll(async () => {
    await tdb.drop();
  });

  const explain = (input: RoleSearchInput) =>
    withUserTx(db, user, async (tx) => {
      const res = await tx.execute<{ 'QUERY PLAN': unknown }>(
        sql`EXPLAIN (FORMAT JSON) ${buildSearchSql(input)}`,
      );
      return res.rows[0]?.['QUERY PLAN'];
    });

  it('T-961 AC 2: text plus place, remote, pay and seniority never scans job_search in sequence', async () => {
    const near = await withUserTx(db, user, (tx) =>
      placesWithin(tx, seeded.placeIds[0] ?? '', 200),
    );
    expect(near?.ids.length).toBeGreaterThan(0);
    const plan = await explain({
      q: 'word3 engineer',
      placeIds: near?.ids ?? [],
      remote: ['remote'],
      minPay: 80_000,
      payCurrency: 'USD',
      seniority: ['senior', 'staff'],
      sort: 'relevant',
      now: new Date(),
      asOf: 1_000_000,
      limit: 26,
    });
    const scans = scansOf(plan, 'job_search');
    expect(scans.length).toBeGreaterThan(0);
    expect(scans.filter((s) => s === 'Seq Scan')).toEqual([]);
    expect(JSON.stringify(plan)).toMatch(/job_search_doc_idx|Bitmap/);
  });

  it('browsing newest first uses the listing index, not a sort of every role', async () => {
    const plan = await explain({ sort: 'newest', now: new Date(), asOf: 1_000_000, limit: 26 });
    expect(scansOf(plan, 'job_search').filter((s) => s === 'Seq Scan')).toEqual([]);
    expect(JSON.stringify(plan)).toContain('job_search_listed_idx');
  });

  it('T-962: leaving out a person’s hidden roles keeps the listing index and reads no job_search in sequence', async () => {
    const hider = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      hider,
      `w_${hider.slice(0, 8)}`,
      `${hider.slice(0, 8)}@x.test`,
    ]);
    await tdb.pool.query(
      `INSERT INTO user_role_marks (user_id, role_id, kind)
       SELECT $1, role_id, 'hidden' FROM job_search ORDER BY role_id LIMIT 500`,
      [hider],
    );
    const plan = await withUserTx(db, hider, async (tx) => {
      const res = await tx.execute<{ 'QUERY PLAN': unknown }>(
        sql`EXPLAIN (FORMAT JSON) ${buildSearchSql({
          sort: 'newest',
          hiddenBy: hider,
          now: new Date(),
          asOf: 1_000_000,
          limit: 26,
        })}`,
      );
      return res.rows[0]?.['QUERY PLAN'];
    });
    expect(scansOf(plan, 'job_search').filter((s) => s === 'Seq Scan')).toEqual([]);
    expect(JSON.stringify(plan)).toContain('job_search_listed_idx');
  });
});

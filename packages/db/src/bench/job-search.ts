/**
 * Search benchmark (T-961 AC 2): seeds the read model with BENCH_ROLES open roles (500,000), runs
 * BENCH_ITERATIONS (200) searches that each combine text with a place and radius, remote, minimum
 * pay and seniority, and fails when p95 exceeds BENCH_BUDGET_MS (300) or when the plan scans
 * `job_search` in sequence. The nightly job runs it at the size the standard runner holds; the full
 * size needs the bigger box (docs/runbooks/capacity.md).
 *
 *   DATABASE_URL=postgres://... pnpm --filter @autopilot/db bench:search
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../client.js';
import {
  buildSearchSql,
  placesWithin,
  searchRoles,
  type RoleSearchInput,
} from '../job-search-query.js';
import { withUserTx } from '../tx.js';
import { createTestDatabase } from '../__tests__/db.js';
import { seedJobSearch } from '../__tests__/seed-job-search.js';
import { percentile } from './hot-paths.js';

const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  return v === undefined ? fallback : Number(v);
};

function seqScans(plan: unknown): number {
  let n = 0;
  const walk = (x: unknown) => {
    if (typeof x !== 'object' || x === null) return;
    const node = x as Record<string, unknown>;
    if (node['Relation Name'] === 'job_search' && node['Node Type'] === 'Seq Scan') n += 1;
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  };
  walk(plan);
  return n;
}

async function main(): Promise<void> {
  const roles = num('BENCH_ROLES', 500_000);
  const iterations = num('BENCH_ITERATIONS', 200);
  const budget = num('BENCH_BUDGET_MS', 300);
  const tdb = await createTestDatabase();
  try {
    const db = createDatabase(tdb.pool);
    const t0 = performance.now();
    const seeded = await seedJobSearch(tdb.pool, { roles, places: 300, companies: 500 });
    console.log(`seeded ${roles} roles in ${Math.round(performance.now() - t0)} ms`);
    const user = randomUUID();
    const base = (i: number): RoleSearchInput => ({
      q: `word${i % 12} engineer`,
      remote: [['remote', 'hybrid', 'onsite'][i % 3] as string],
      minPay: 70_000 + (i % 5) * 10_000,
      payCurrency: 'USD',
      seniority: [['junior', 'mid', 'senior', 'staff', 'principal'][i % 5] as string],
      sort: 'relevant',
      now: new Date(),
      limit: 26,
    });
    const times: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const t = performance.now();
      await withUserTx(db, user, async (tx) => {
        const near = await placesWithin(tx, seeded.placeIds[i % 40] as string, 100);
        await searchRoles(tx, { ...base(i), placeIds: near?.ids ?? [] });
      });
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const plan = await withUserTx(db, user, async (tx) => {
      const near = await placesWithin(tx, seeded.placeIds[0] as string, 100);
      const res = await tx.execute<{ 'QUERY PLAN': unknown }>(
        sql`EXPLAIN (FORMAT JSON) ${buildSearchSql({ ...base(0), placeIds: near?.ids ?? [] })}`,
      );
      return res.rows[0]?.['QUERY PLAN'];
    });
    const p95 = percentile(times, 95);
    const scans = seqScans(plan);
    console.table([
      { name: 'search', p50: percentile(times, 50).toFixed(1), p95: p95.toFixed(1), budget },
    ]);
    const failed = p95 > budget || scans > 0;
    console.log(
      `run ${randomUUID()}: ${failed ? 'OVER BUDGET' : 'within budget'} (sequential scans of job_search: ${scans})`,
    );
    if (failed) process.exitCode = 1;
  } finally {
    await tdb.drop();
  }
}

if (process.argv[1]?.endsWith('job-search.ts')) await main();

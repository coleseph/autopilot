/**
 * Search benchmark (T-961 AC 2): seeds the read model with BENCH_ROLES open roles (500,000), runs
 * BENCH_ITERATIONS (200) searches of four kinds (text with place, remote, minimum pay and
 * seniority; the same sorted by pay; for_me, which joins the caller's matches; and a radius whose
 * place list is at its 2,000 cap), and fails when any p95 exceeds BENCH_BUDGET_MS (300) or when the plan scans
 * `job_search` in sequence. The nightly job runs it at the size the standard runner holds; the full
 * size needs the bigger box (docs/runbooks/capacity.md).
 *
 *   DATABASE_URL=postgres://... pnpm --filter @autopilot/db bench:search
 */
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { createDatabase, type Database } from '../client.js';
import {
  buildSearchSql,
  MAX_RADIUS_PLACES,
  placesWithin,
  searchRoles,
  type RoleSearchInput,
} from '../job-search-query.js';
import { withUserTx, type Tx } from '../tx.js';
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

type Build = (tx: Tx, i: number) => Promise<RoleSearchInput>;

/** The caller has a score on 1 role in 128 (about 4,000 at 500,000 roles: a heavy user). */
async function seedCaller(pool: Pool, user: string): Promise<void> {
  await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
    user,
    `w_${user.slice(0, 8)}`,
    'bench@x.test',
  ]);
  await pool.query(
    `INSERT INTO matches (user_id, job_id, score, lane, policy_version, status)
     SELECT $1, s.primary_job_id, random(), 'manual', 'bench', 'new'
     FROM job_search s WHERE (hashtext(s.role_id::text) & 127) = 0`,
    [user],
  );
  await pool.query('ANALYZE matches');
}

/** A radius that reaches every seeded place, so the id list sits at its 2,000 cap. */
const WIDE_KM = 20_000;

function scenariosFor(user: string, placeIds: readonly string[]): Record<string, Build> {
  const base = (i: number): RoleSearchInput => ({
    q: `word${i % 12} engineer`,
    remote: [['remote', 'hybrid', 'onsite'][i % 3] as string],
    minPay: 70_000 + (i % 5) * 10_000,
    payCurrency: 'USD',
    seniority: [['junior', 'mid', 'senior', 'staff', 'principal'][i % 5] as string],
    sort: 'relevant',
    userId: user,
    now: new Date(),
    limit: 26,
  });
  const near = async (tx: Tx, i: number, km: number) =>
    (await placesWithin(tx, placeIds[i % 40] as string, km))?.ids ?? [];
  return {
    search: async (tx, i) => ({ ...base(i), placeIds: await near(tx, i, 100) }),
    pay: async (tx, i) => ({ ...base(i), sort: 'pay', placeIds: await near(tx, i, 100) }),
    for_me: (_tx, i) => Promise.resolve({ ...base(i), sort: 'for_me' }),
    // T-854: a student just browsing; the order reads the kind on every open role.
    browse_for_stage: () =>
      Promise.resolve({
        sort: 'newest',
        stageKinds: ['internship', 'co_op', 'entry_level'],
        userId: user,
        now: new Date(),
        limit: 26,
      }),
    radius_at_cap: async (tx, i) => {
      const ids = await near(tx, i, WIDE_KM);
      if (ids.length !== MAX_RADIUS_PLACES) throw new Error('radius did not reach the cap');
      return { ...base(i), placeIds: ids };
    },
  };
}

async function measure(
  db: Database,
  user: string,
  build: Build,
  iterations: number,
): Promise<{ p50: number; p95: number; scans: number }> {
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    await withUserTx(db, user, async (tx) => searchRoles(tx, await build(tx, i)));
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const plan = await withUserTx(db, user, async (tx) => {
    const res = await tx.execute<{ 'QUERY PLAN': unknown }>(
      sql`EXPLAIN (FORMAT JSON) ${buildSearchSql(await build(tx, 0))}`,
    );
    return res.rows[0]?.['QUERY PLAN'];
  });
  return { p50: percentile(times, 50), p95: percentile(times, 95), scans: seqScans(plan) };
}

async function main(): Promise<void> {
  const roles = num('BENCH_ROLES', 500_000);
  const iterations = num('BENCH_ITERATIONS', 200);
  const budget = num('BENCH_BUDGET_MS', 300);
  const tdb = await createTestDatabase();
  try {
    const db = createDatabase(tdb.pool);
    const t0 = performance.now();
    const seeded = await seedJobSearch(tdb.pool, { roles, places: 2_500, companies: 500 });
    console.log(`seeded ${roles} roles in ${Math.round(performance.now() - t0)} ms`);
    // About one open role in twelve says it is early-career; one in five of those asks too much.
    await tdb.pool.query(
      `UPDATE job_search SET
         early_career_kind = (ARRAY['internship','co_op','graduate_program','entry_level'])[1 + (hashtext(role_id::text) & 3)],
         early_career_asked_too_much = ((hashtext(role_id::text) >> 2) & 7) = 0
       WHERE (hashtext(role_id::text) & 1023) < 86`,
    );
    const user = randomUUID();
    await seedCaller(tdb.pool, user);
    const rows: Record<string, unknown>[] = [];
    for (const [name, build] of Object.entries(scenariosFor(user, seeded.placeIds))) {
      const r = await measure(db, user, build, iterations);
      rows.push({ name, p50: r.p50.toFixed(1), p95: r.p95.toFixed(1), budget, scans: r.scans });
      // Browsing in a student's order ranks every open role by kind, so it reads the whole table
      // once by design (T-854 part 3b): its time is held to the budget, its plan is not.
      const scanAllowed = name === 'browse_for_stage';
      if (r.p95 > budget || (r.scans > 0 && !scanAllowed)) process.exitCode = 1;
    }
    console.table(rows);
    console.log(`run ${randomUUID()}: ${process.exitCode === 1 ? 'OVER BUDGET' : 'within budget'}`);
  } finally {
    await tdb.drop();
  }
}

if (process.argv[1]?.endsWith('job-search.ts')) await main();

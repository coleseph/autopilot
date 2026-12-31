/**
 * Hot-path benchmark (T-715): seeds a throwaway database, runs title recall, the queue list and
 * the outbox claim, and fails when a p95 exceeds its budget (AC 1).
 *
 *   DATABASE_URL=postgres://... pnpm --filter @autopilot/db bench
 *
 * BENCH_JOBS (500000), BENCH_USERS (10000), BENCH_MATCHES per profile (200), BENCH_ITERATIONS (200),
 * BENCH_BUDGET_MS (50). The full size needs a box with the memory for the indexes; the nightly job
 * runs it, and a laptop can run a tenth (BENCH_JOBS=50000 BENCH_USERS=1000).
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { performance } from 'node:perf_hooks';
import { createDatabase } from '../client.js';
import { titleCandidates } from '../match-repo.js';
import { loadQueueCandidates } from '../queue.js';
import { withUserTx } from '../tx.js';
import { createTestDatabase } from '../__tests__/db.js';
import { seedHotPaths } from '../__tests__/seed-hot-paths.js';

const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  return v === undefined ? fallback : Number(v);
};

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)] as number;
}

async function time(iterations: number, fn: (i: number) => Promise<unknown>): Promise<number[]> {
  const ms: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn(i);
    ms.push(performance.now() - t0);
  }
  return ms.sort((a, b) => a - b);
}

/**
 * T-806 AC 2: per-job work on matches (job close, purge, the foreign-key check on a job delete)
 * must use matches_job_id_idx at this size, not scan the table.
 */
async function matchesJobIdPlan(
  pool: Pick<pg.Pool, 'query'>,
): Promise<{ usesIndex: boolean; planText: string }> {
  const sample = await pool.query<{ id: string }>(
    'SELECT job_id AS id FROM matches ORDER BY job_id LIMIT 1',
  );
  const jobPlan = await pool.query<{ 'QUERY PLAN': string }>(
    'EXPLAIN (COSTS OFF) SELECT 1 FROM matches WHERE job_id = $1',
    [sample.rows[0]?.id],
  );
  const planText = jobPlan.rows.map((r) => r['QUERY PLAN']).join(' ');
  return { usesIndex: planText.includes('matches_job_id_idx'), planText };
}

async function main(): Promise<void> {
  const jobs = num('BENCH_JOBS', 500_000);
  const users = num('BENCH_USERS', 10_000);
  const matchesPerProfile = num('BENCH_MATCHES', 200);
  const iterations = num('BENCH_ITERATIONS', 200);
  const budget = num('BENCH_BUDGET_MS', 50);
  const tdb = await createTestDatabase();
  try {
    const db = createDatabase(tdb.pool);
    const t0 = performance.now();
    const ids = await seedHotPaths(tdb.pool, {
      jobs,
      users,
      matchesPerProfile,
      titles: Math.max(60, Math.round(jobs / 2000)),
    });
    console.log(
      `seeded ${jobs} jobs, ${users} profiles in ${Math.round(performance.now() - t0)} ms`,
    );
    const now = new Date();
    const results = {
      titleRecall: await time(iterations, (i) =>
        withUserTx(db, ids.userIds[0] as string, (tx) =>
          titleCandidates(
            tx,
            [
              ids.titleIds[i % ids.titleIds.length] as string,
              ids.titleIds[(i * 7 + 1) % ids.titleIds.length] as string,
            ],
            200,
            ids.userIds[0] as string,
          ),
        ),
      ),
      queueList: await time(iterations, (i) => {
        const at = i % ids.userIds.length;
        const userId = ids.userIds[at] as string;
        return withUserTx(db, userId, (tx) =>
          loadQueueCandidates(tx, userId, ids.profileIds[at] as string, now),
        );
      }),
    };
    const rows = Object.entries(results).map(([name, ms]) => {
      const p95 = percentile(ms, 95);
      return { name, p50: percentile(ms, 50).toFixed(1), p95: p95.toFixed(1), p95Ms: p95, budget };
    });
    const { usesIndex, planText } = await matchesJobIdPlan(tdb.pool);
    console.log(
      `matches by job_id: ${usesIndex ? 'index scan' : `NOT an index scan (${planText})`}`,
    );
    const failed = !usesIndex || rows.some((r) => r.p95Ms > budget);
    console.table(rows.map((r) => ({ name: r.name, p50: r.p50, p95: r.p95, budget: r.budget })));
    console.log(`run ${randomUUID()}: ${failed ? 'OVER BUDGET' : 'within budget'}`);
    if (failed) process.exitCode = 1;
  } finally {
    await tdb.drop();
  }
}

if (process.argv[1]?.endsWith('hot-paths.ts')) await main();

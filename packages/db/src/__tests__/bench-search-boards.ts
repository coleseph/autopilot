/**
 * Board-demand listing benchmark (T-963): 300,000 roles and jobs on 3,000 boards, 2,000 live
 * searches of the bench shape (plus 50 broad ones); lists every search's boards and prints the
 * time per search. Fails when a search takes more than BENCH_BUDGET_MS (500) at the 95th percentile.
 *   DATABASE_URL=postgres://... pnpm exec tsx packages/db/src/__tests__/bench-search-boards.ts
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { createTestDatabase, loginDatabase } from './db.js';
import { seedJobSearch } from './seed-job-search.js';
import { dueBoardSearches, refreshSearchBoards } from '../saved-search-boards.js';
import { withSystemTx } from '../tx.js';

const num = (n: string, d: number) => (process.env[n] === undefined ? d : Number(process.env[n]));

async function main(): Promise<void> {
  const roles = num('BENCH_ROLES', 300_000);
  const budget = num('BENCH_BUDGET_MS', 500);
  const tdb = await createTestDatabase();
  try {
    const pool = tdb.pool;
    await seedJobSearch(pool, { roles, places: 300, companies: 100 });
    await pool.query(
      `INSERT INTO company_boards (ats, slug, confirmed_via) SELECT 'greenhouse', 'b' || g, 'import' FROM generate_series(1, 3000) g`,
    );
    await pool.query(
      `UPDATE jobs SET board_id = (SELECT id FROM company_boards ORDER BY id OFFSET (abs(hashtext(jobs.id::text)) % 3000) LIMIT 1)`,
    );
    await pool.query('CREATE INDEX IF NOT EXISTS bench_jobs_board ON jobs (board_id)');
    await pool.query('ANALYZE jobs');
    const u = randomUUID();
    await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      'w_bb',
      'bb@x.test',
    ]);
    await pool.query(
      `INSERT INTO saved_searches (user_id, name, filters, seen_seq)
       SELECT $1, 'b' || g, CASE WHEN g % 40 = 0 THEN '{}'::jsonb ELSE
         jsonb_build_object('q', 'word' || (g % 40) || ' engineer',
           'remote', jsonb_build_array((ARRAY['remote','hybrid','onsite'])[1 + g % 3])) END, 0
       FROM generate_series(1, 2000) g`,
      [u],
    );
    const worker = await loginDatabase(tdb, 'worker');
    const times: number[] = [];
    await withSystemTx(
      worker,
      { scope: 'saved_search_match', reason: 'bench', trace: testTraceOrigin() },
      async (tx) => {
        const due = await dueBoardSearches(tx, 2000, new Date());
        for (const s of due) {
          const t = performance.now();
          await refreshSearchBoards(tx, s, new Date());
          times.push(performance.now() - t);
        }
      },
    );
    times.sort((a, b) => a - b);
    const p = (q: number) => times[Math.floor(q * (times.length - 1))] ?? 0;
    console.log(
      `roles=${roles} searches=${times.length} p50=${p(0.5).toFixed(0)}ms p95=${p(0.95).toFixed(0)}ms max=${p(1).toFixed(0)}ms`,
    );
    if (p(0.95) > budget) process.exitCode = 1;
  } finally {
    await tdb.drop();
  }
}
void main();

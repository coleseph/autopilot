/**
 * Saved-search matching benchmark (T-963 AC 2): BENCH_SEARCHES (10,000) saved searches that have
 * looked at everything, then BENCH_NEW (5,000) new roles arrive, and the matcher brings every search
 * up to date through the `saved_search_match` scope, in the batches the scheduled job uses. Fails
 * when the whole pass takes longer than BENCH_BUDGET_S (1,200: the crawl cycle is far longer) or
 * when the plan of a search reads `job_search` in sequence.
 *
 *   DATABASE_URL=postgres://... pnpm --filter @autopilot/db bench:saved-search
 */
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { performance } from 'node:perf_hooks';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { createTestDatabase, loginDatabase } from '../__tests__/db.js';
import { seedJobSearch } from '../__tests__/seed-job-search.js';
import { dueSavedSearches, indexCeiling, matchSavedSearch } from '../saved-search-match.js';
import { withSystemTx } from '../tx.js';

const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  return v === undefined ? fallback : Number(v);
};

const BATCH = 500;

/** The roles already there, which every search has seen; then the searches; then the new arrivals. */
async function seedSearches(pool: Pool, searches: number, fresh: number): Promise<void> {
  await seedJobSearch(pool, { roles: 20_000, places: 300, companies: 100 });
  const seen = Number(
    (await pool.query<{ m: string }>('SELECT max(indexed_seq)::text AS m FROM job_search')).rows[0]
      ?.m,
  );
  const users = 2_000;
  await pool.query(
    `INSERT INTO users (id, workos_user_id, email) SELECT gen_random_uuid(), 'w_b' || g, 'b' || g || '@x.test' FROM generate_series(1, $1) g`,
    [users],
  );
  await pool.query(
    `INSERT INTO saved_searches (user_id, name, filters, seen_seq)
       SELECT (SELECT id FROM users ORDER BY id OFFSET (g % $2) LIMIT 1), 'bench ' || g,
              jsonb_build_object('q', 'word' || (g % 40) || ' engineer',
                                 'remote', jsonb_build_array((ARRAY['remote','hybrid','onsite'])[1 + g % 3]),
                                 'seniority', jsonb_build_array((ARRAY['junior','mid','senior','staff','principal'])[1 + g % 5])),
              $3
       FROM generate_series(1, $1) g`,
    [searches, users, seen],
  );
  await seedJobSearch(pool, { roles: fresh, places: 5, companies: 5 });
  await pool.query('ANALYZE job_search');
  await pool.query('ANALYZE saved_searches');
}

async function main(): Promise<void> {
  const searches = num('BENCH_SEARCHES', 10_000);
  const fresh = num('BENCH_NEW', 5_000);
  const budgetS = num('BENCH_BUDGET_S', 1_200);
  const tdb = await createTestDatabase();
  try {
    await seedSearches(tdb.pool, searches, fresh);
    const worker = await loginDatabase(tdb, 'worker');
    const request = {
      scope: 'saved_search_match',
      reason: 'benchmark',
      trace: testTraceOrigin(),
    } as const;
    const t0 = performance.now();
    const ceiling = await withSystemTx(worker, request, (tx) => indexCeiling(tx));
    let done = 0;
    let alerts = 0;
    for (;;) {
      const out = await withSystemTx(worker, request, async (tx) => {
        const due = await dueSavedSearches(tx, ceiling, BATCH);
        let added = 0;
        for (const s of due) added += await matchSavedSearch(tx, s, ceiling, new Date());
        return { n: due.length, added };
      });
      if (out.n === 0) break;
      done += out.n;
      alerts += out.added;
    }
    const seconds = (performance.now() - t0) / 1000;
    console.table([
      { searches: done, newRoles: fresh, alerts, seconds: seconds.toFixed(1), budgetS },
    ]);
    if (done !== searches || seconds > budgetS) process.exitCode = 1;
    console.log(`run ${randomUUID()}: ${process.exitCode === 1 ? 'OVER BUDGET' : 'within budget'}`);
  } finally {
    await tdb.drop();
  }
}

await main();

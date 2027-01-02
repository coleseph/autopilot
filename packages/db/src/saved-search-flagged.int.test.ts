/** T-961 fix: a saved-search alert never names a role whose only copy is auto-flagged as a scam. */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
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
import { dueSavedSearches, indexCeiling, matchSavedSearch } from './saved-search-match.js';
import { withSystemTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-961 alerts and flagged roles', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  let worker: Database;
  const USER = randomUUID();

  const run = () =>
    withSystemTx(
      worker,
      { scope: 'saved_search_match', reason: 'match saved searches', trace: testTraceOrigin() },
      async (tx) => {
        const ceiling = await indexCeiling(tx);
        const due = await dueSavedSearches(tx, ceiling, 1000);
        for (const s of due.searches) await matchSavedSearch(tx, s, ceiling, new Date());
      },
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    worker = await loginDatabase(tdb, 'worker');
    await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      USER,
      'w_flag',
      'flag@ss.test',
    ]);
    await seedJobSearch(pool, { roles: 12, places: 5, companies: 3 });
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-961 flagged AC 5: an alert does not name a role that an automatic flag removed from the index', async () => {
    const roles = await pool.query<{ role_id: string; primary_job_id: string }>(
      'SELECT role_id, primary_job_id FROM job_search ORDER BY role_id LIMIT 2',
    );
    const [flagged, fine] = roles.rows;
    await pool.query(
      `INSERT INTO posting_report_flags (job_id, report_count, auto_flagged_at, auto_signals, auto_content_hash)
       VALUES ($1, 0, now(), ARRAY['payment_request'], 'h')`,
      [flagged?.primary_job_id],
    );
    await pool.query(
      `INSERT INTO saved_searches (user_id, name, filters, paused, seen_seq) VALUES ($1, 'all', '{}'::jsonb, false, 0)`,
      [USER],
    );
    await run();
    const alerted = await pool.query<{ role_id: string }>(
      'SELECT role_id FROM saved_search_alerts WHERE user_id = $1',
      [USER],
    );
    const ids = alerted.rows.map((r) => r.role_id);
    expect(ids).toContain(fine?.role_id);
    expect(ids).not.toContain(flagged?.role_id);
  });
});

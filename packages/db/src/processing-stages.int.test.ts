/**
 * T-824: the two queue indexes of migration 0130 serve the lists they were made for. A partial index
 * is only used when Postgres can prove the query's condition from the index's, so a predicate that
 * drifts from the migration turns the scheduled lists into scans of the whole table, unnoticed.
 */
import { sql, type SQL } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waitsForRoles, waitsForRules } from './processing-stages.js';
import type { DataAccess } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-824 queue indexes', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 1 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const lists: [string, SQL, SQL][] = [
    ['jobs_rules_waiting_idx', waitsForRules('j'), sql`j.last_seen_at DESC NULLS LAST, j.id`],
    ['jobs_roles_waiting_idx', waitsForRoles('j'), sql`j.first_seen_at, j.id`],
  ];
  it.each(lists)('%s serves its list in order', async (index, waiting, order) => {
    const plan = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      async (tx) => {
        // The table is empty, so a scan with a sort would win on cost alone.
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        await tx.execute(sql`SET LOCAL enable_sort = off`);
        const res = await tx.execute<{ 'QUERY PLAN': string }>(
          sql`EXPLAIN SELECT j.id FROM jobs j WHERE ${waiting} ORDER BY ${order} LIMIT 10`,
        );
        return res.rows.map((r) => r['QUERY PLAN']).join('\n');
      },
    );
    expect(plan).toContain(`using ${index}`);
    expect(plan).not.toContain('Sort');
  });
});

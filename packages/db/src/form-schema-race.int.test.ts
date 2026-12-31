/**
 * Found by the T-832 crawl rehearsal: two workers that read the first details of the same new form
 * at the same time. The second insert waits for the first, then skips its row (ON CONFLICT DO
 * NOTHING), and the SELECT of the same statement cannot see a row committed after the statement
 * began. `recordFormSchema` threw "upsert returned no row", which ended the worker's lane loop.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccess } from './access.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import { recordFormSchema } from './fill-session.js';

describe.skipIf(DATABASE_URL === undefined)('recordFormSchema under two writers', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('returns the row another worker committed while this insert waited for it', async () => {
    const first = await tdb.pool.connect();
    try {
      await first.query('BEGIN');
      const made = await first.query<{ id: string }>(
        `INSERT INTO form_schemas (ats, signature, schema, source, version)
         VALUES ('greenhouse', 'race', '{"fields":[]}'::jsonb, 'api', 1) RETURNING id`,
      );
      const second = data.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          recordFormSchema(tx, {
            jobId: randomUUID(),
            ats: 'greenhouse',
            signature: 'race',
            source: 'api',
            schema: { fields: [] },
          }),
      );
      // The second writer is now waiting for the first one's row.
      await expect
        .poll(
          async () =>
            (
              await tdb.pool.query<{ n: number }>(
                `SELECT count(*)::int AS n FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              )
            ).rows[0]?.n,
          { timeout: 10_000 },
        )
        .toBe(1);
      await first.query('COMMIT');
      await expect(second).resolves.toBe(made.rows[0]?.id);
    } finally {
      first.release();
    }
  });
});

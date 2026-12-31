/** T-828 D3 (4), real Postgres: a run that marked a posting missing is due again in 6 to 6.6 hours. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from './client.js';
import { recordBoardCheck } from './discovery.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-828 the second look after a removal', () => {
  let tdb: TestDatabase;
  let db: Database;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const dueInHours = async (markedMissing: number): Promise<number> => {
    const id = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
        [`look-${String(markedMissing)}-${String(Math.random()).slice(2, 8)}`],
      )
    ).rows[0]?.id as string;
    await withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, (tx) =>
      recordBoardCheck(tx, id, {
        status: 'ok',
        etag: null,
        next: { intervalS: 86_400, dueInS: 86_400 },
        listing: { listed: 3, elsewhere: 0, complete: true, markedMissing },
      }),
    );
    const r = await tdb.pool.query<{ h: number }>(
      'SELECT extract(epoch FROM (due_at - now())) / 3600 AS h FROM company_boards WHERE id = $1',
      [id],
    );
    return Number(r.rows[0]?.h);
  };

  it('T-828 part 1b: a board that marked a posting missing is due in 6 to 6.6 hours, not a day', async () => {
    for (let i = 0; i < 5; i++) {
      const h = await dueInHours(1);
      expect(h).toBeGreaterThan(5.99);
      expect(h).toBeLessThan(6.61);
    }
  });

  it('T-828 part 1b: a board that marked none keeps its own delay', async () => {
    expect(await dueInHours(0)).toBeGreaterThan(20);
  });
});

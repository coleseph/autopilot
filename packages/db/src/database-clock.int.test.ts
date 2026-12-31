/**
 * T-832: the simulated clock of a throwaway database (src/__tests__/database-clock.ts). The crawl
 * rehearsal's closing rule, waits and column defaults all read `now()`; these tests pin that they
 * follow the clock a transaction was given, and that the clock cannot be put on a real database.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { runMigrations } from './migrate.js';
import {
  createTestDatabase,
  DATABASE_URL,
  installDatabaseClock,
  loginDataAccess,
  onDatabaseClock,
  realClockCalls,
  transactionTimes,
  type TestDatabase,
} from './__tests__/db.js';

const AT_MS = Date.parse('2031-03-04T05:06:07.000Z');

async function adminOf(name: string): Promise<pg.Client> {
  const url = new URL(DATABASE_URL ?? '');
  url.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  return admin;
}

describe.skipIf(DATABASE_URL === undefined)(
  'a throwaway database on a simulated clock (T-832)',
  () => {
    let tdb: TestDatabase;
    let plain: TestDatabase;

    beforeAll(async () => {
      tdb = await createTestDatabase({ migrate: false });
      const admin = await adminOf(tdb.name);
      await installDatabaseClock(admin, tdb.name);
      await admin.end();
      await runMigrations(tdb.pool);
      plain = await createTestDatabase();
    }, 120_000);

    afterAll(async () => {
      await tdb.drop();
      await plain.drop();
    });

    it('refuses a database that already has tables, and any name a test did not make', async () => {
      const admin = await adminOf(plain.name);
      try {
        await expect(installDatabaseClock(admin, plain.name)).rejects.toThrow(/empty database/);
        await expect(installDatabaseClock(admin, 'autopilot')).rejects.toThrow(/throwaway/);
        await expect(installDatabaseClock(admin, tdb.name)).rejects.toThrow(/empty database/);
      } finally {
        await admin.end();
      }
    });

    it('gives a statement, a column default and an interval comparison the time of its transaction', async () => {
      let now = AT_MS;
      const data = onDatabaseClock(
        await loginDataAccess(tdb, 'worker'),
        transactionTimes(() => now),
      );
      try {
        const read = await data.withSystemTx(
          { scope: 'discovery', reason: 'read the clock', trace: testTraceOrigin() },
          async (tx) => {
            const res = await tx.execute<{ at: string; made: string; old: boolean }>(sql`
          WITH c AS (INSERT INTO companies (name) VALUES ('Clock Co') RETURNING created_at)
          SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS at,
                 (extract(epoch FROM (SELECT created_at FROM c)) * 1000)::bigint::text AS made,
                 timestamptz '2031-03-04T04:00:00Z' < now() - interval '1 hour' AS old`);
            return res.rows[0];
          },
        );
        expect(Number(read?.at)).toBe(AT_MS);
        expect(Number(read?.made)).toBe(AT_MS);
        expect(read?.old).toBe(true);
        now += 6 * 3_600_000;
        const later = await data.withSystemTx(
          { scope: 'discovery', reason: 'read the clock', trace: testTraceOrigin() },
          async (tx) => {
            const res = await tx.execute<{ at: string }>(
              sql`SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS at`,
            );
            return res.rows[0]?.at;
          },
        );
        expect(Number(later)).toBe(AT_MS + 6 * 3_600_000);
      } finally {
        await data.close();
      }
    });

    it('reads the real clock where no transaction time was given', async () => {
      const res = await tdb.pool.query<{ off: number }>(
        `SELECT abs(extract(epoch FROM now() - clock_timestamp()))::float8 AS off`,
      );
      expect(res.rows[0]?.off).toBeLessThan(5);
    });

    it('never gives two transactions the same time, and never an earlier one', () => {
      let now = 1_000;
      const times = transactionTimes(() => now);
      const a = times();
      const b = times();
      now = 1_000.7;
      const c = times();
      now = 1_001;
      const d = times();
      now = 900;
      const e = times();
      expect([a, b, c, d]).toEqual([1_000_000n, 1_000_001n, 1_000_002n, 1_001_000n]);
      expect(e).toBe(1_001_001n);
    });

    it('names the functions that read the real clock and were called', async () => {
      const data = onDatabaseClock(
        await loginDataAccess(tdb, 'worker'),
        transactionTimes(() => AT_MS),
      );
      await data.withSystemTx(
        { scope: 'discovery', reason: 'insert a company', trace: testTraceOrigin() },
        (tx) => tx.execute(sql`INSERT INTO companies (name) VALUES ('Second Clock Co')`),
      );
      await data.close();
      // A closed connection writes its counts; poll until the server shows them.
      let names: string[] = [];
      for (let i = 0; i < 50 && !names.includes('uuid_generate_v7'); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        names = (await realClockCalls(tdb.pool)).map((f) => f.name);
      }
      // The id default reads clock_timestamp(), which no search path can replace.
      expect(names).toContain('uuid_generate_v7');
    });
  },
);

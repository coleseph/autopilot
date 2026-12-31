/** T-894 AC 2 (D4), real Postgres: an exclusion also covers every company with the same name. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from './client.js';
import { companyExcludedBy, widenCompanyIds } from './company-exclusions.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-894 company exclusions by name', () => {
  let tdb: TestDatabase;
  let db: Database;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const company = async (name: string, normalized: string | null) =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id',
        [name, normalized],
      )
    ).rows[0]?.id as string;
  let real = '';
  let typed = '';
  let other = '';
  let nameless = '';
  let nameless2 = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    real = await company('Acme, Inc.', 'acme');
    typed = await company('Acme', 'acme');
    other = await company('Beta', 'beta');
    nameless = await company('x', null);
    nameless2 = await company('y', null);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('widens an id to every company with its normalized name, and never by an empty name', async () => {
    expect(await sys((tx) => widenCompanyIds(tx, [real]))).toEqual([real, typed].sort());
    expect(await sys((tx) => widenCompanyIds(tx, [other]))).toEqual([other]);
    expect(await sys((tx) => widenCompanyIds(tx, [nameless]))).toEqual([nameless]);
    expect(nameless2).not.toBe(nameless);
    expect(await sys((tx) => widenCompanyIds(tx, []))).toEqual([]);
  });

  it('companyExcludedBy holds for a same-name company, and for no other', async () => {
    const excluded = async (id: string, list: string[]) => {
      const ids = sql.join(
        list.map((l) => sql`${l}::uuid`),
        sql`, `,
      );
      const res = await sys((tx) =>
        tx.execute<{ x: boolean }>(
          sql`SELECT ${companyExcludedBy(sql`${id}::uuid`, sql`ARRAY[${ids}]`)} AS x`,
        ),
      );
      return res.rows[0]?.x;
    };
    expect(await excluded(typed, [real])).toBe(true);
    expect(await excluded(real, [real])).toBe(true);
    expect(await excluded(other, [real])).toBe(false);
    expect(await excluded(nameless, [nameless2])).toBe(false);
  });
});

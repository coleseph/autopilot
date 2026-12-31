/** T-894 AC 2 (D4), real Postgres: an exclusion also covers every company with the same name. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { type Database } from './client.js';
import { companyExcludedBy, widenCompanyIds } from './company-exclusions.js';
import { loadPlacementFacts } from './placement-facts.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  TEST_TERMS_FLAGS,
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

  it('the send check sees a posting of a same-name company as excluded, and an other-name one as not', async () => {
    const user = '0190f000-0000-7000-8000-0000000000a1';
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email, display_name, legal_name) VALUES ($1, 'wos_x', 'x@example.test', NULL, 'X')",
      [user],
    );
    const profile = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'main', true) RETURNING id",
        [user],
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      'INSERT INTO profile_preferences (user_id, profile_id, excluded_company_ids) VALUES ($1, $2, ARRAY[$3]::uuid[])',
      [user, profile, real],
    );
    const excluded = async (companyId: string) => {
      const job = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO jobs (title, company_id, terms_flags) VALUES ('E', $1, $2::jsonb) RETURNING id",
          [companyId, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      ).rows[0]?.id as string;
      const app = await seedApplication(tdb.pool, {
        userId: user,
        state: 'queued',
        profileId: profile,
      });
      await tdb.pool.query('UPDATE applications SET job_id = $2 WHERE id = $1', [app, job]);
      const app0 = await loginDatabase(tdb, 'app');
      const facts = await withUserTx(app0, user, (tx) =>
        loadPlacementFacts(tx, user, app, new Date()),
      );
      return facts?.companyExcluded;
    };
    expect(await excluded(typed)).toBe(true);
    expect(await excluded(other)).toBe(false);
  });
});

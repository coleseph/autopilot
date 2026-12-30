/**
 * T-989: nothing loaded the job title list on a fresh site, so the title search in the first steps
 * found nothing. The scheduled job `titles.seed_catalog` loads the curated list under a real worker
 * login, changes nothing once the list is current, and leaves imported O*NET titles alone.
 */
import { searchTitles } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTitleSeed } from './seed.js';

type Worker = Awaited<ReturnType<typeof loginDataAccess>>;

describe.skipIf(DATABASE_URL === undefined)('titles.seed_catalog on the worker login', () => {
  let tdb: TestDatabase;
  let data: Worker;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const run = () => runTitleSeed({ load: () => data.loadTitleCatalog() });

  /** Every row with its row version: an UPDATE, even to the same values, moves xmin. */
  const rows = async (): Promise<string[]> => {
    const out: string[] = [];
    for (const table of ['title_families', 'seniority_levels', 'title_catalog']) {
      const { rows: r } = await tdb.pool.query<{ v: string }>(
        `SELECT id::text || ':' || xmin::text AS v FROM ${table} ORDER BY 1`,
      );
      out.push(...r.map((x) => `${table}:${x.v}`));
    }
    return out;
  };

  it('T-989 AC 1: one run on an empty database makes "staff ml eng" find the title first', async () => {
    expect(await rows()).toEqual([]);
    await run();
    const app = await loginDatabase(tdb, 'app');
    const hits = await app.transaction((tx) => searchTitles(tx, 'staff ml eng'));
    expect(hits[0]?.title).toBe('Staff Machine Learning Engineer');
  });

  it('T-989 AC 2: a second run changes no row and keeps imported O*NET titles', async () => {
    await tdb.pool.query(
      `INSERT INTO title_catalog (title, normalized, onet_code, family_id, source, attribution)
       SELECT 'Registered Nurses', $1, '29-1141.00', id, 'onet_occupation', 'onet'
         FROM title_families LIMIT 1`,
      [`registered nurses ${randomUUID()}`],
    );
    const before = await rows();
    await run();
    expect(await rows()).toEqual(before);
  });

  it('T-989 AC 2: two runs at once on an empty database load the list once', async () => {
    const empty = await createTestDatabase();
    const two = await loginDataAccess(empty, 'worker', { max: 4 });
    try {
      const load = () => runTitleSeed({ load: () => two.loadTitleCatalog() });
      await Promise.all([load(), load()]);
      const { rows: n } = await empty.pool.query<{ all: string; distinct: string }>(
        `SELECT count(*)::text AS all, count(DISTINCT (normalized, source, onet_code))::text AS distinct
           FROM title_catalog`,
      );
      expect(Number(n[0]?.all)).toBeGreaterThan(100);
      expect(n[0]?.all).toBe(n[0]?.distinct);
    } finally {
      await two.close();
      await empty.drop();
    }
  });
});

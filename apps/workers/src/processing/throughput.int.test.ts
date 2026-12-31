/**
 * T-824 AC 1: a full crawl's postings go from stored to searchable in under 2 hours, with memory
 * flat. "Searchable" is an open job with its rule-based fields, a role and that role's search row.
 *
 * Box: GitHub's standard Linux runner (ubuntu-24.04), which runs the test and Postgres together.
 * Every pull request runs 50,000 postings against a sixth of the two hours; the nightly load run
 * sets `T824_JOBS=300000`, the size the criterion names. The steps are called as the scheduler calls
 * them, one after the other, so a real worker (which overlaps them) is not slower than this.
 */
import {
  ensureJobSources,
  importTitleCatalog,
  parseGeoNames,
  seedGeoPlaces,
  upsertDiscoveredJobs,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDedupePass } from '../dedupe/pass.js';
import { runRulesPass } from '../enrich/rules.js';
import { posting } from './processing-rig.js';

const it = originIt(vitestIt);
const JOBS = Number(process.env['T824_JOBS'] ?? '50000');
/** The criterion's rate: 300,000 postings in two hours. */
const LIMIT_MS = (JOBS / 300_000) * 2 * 3_600_000;
const PER_BOARD = 50;
const MB = 1024 * 1024;
const seconds = (ms: number): string => String(Math.round(ms / 1000));

describe.skipIf(DATABASE_URL === undefined)('T-824 processing keeps up with the crawl', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  async function storeAll(): Promise<void> {
    const ids = await sys((tx) =>
      ensureJobSources(tx, [
        {
          key: 'fixture_ats',
          name: 'Fixture',
          terms: { ...TEST_TERMS_FLAGS, source: 'fixture_ats' },
          licenceNote: 'test',
        },
      ]),
    );
    const sourceId = ids.get('fixture_ats') ?? '';
    const boards = await tdb.pool.query<{ id: string }>(
      `WITH c AS (INSERT INTO companies (name)
                  SELECT 'Company ' || n FROM generate_series(1, $1::int) n RETURNING id, name)
       INSERT INTO company_boards (company_id, ats, slug, confirmed_via) SELECT id, 'fixture', name, 'import' FROM c
       RETURNING id`,
      [Math.ceil(JOBS / PER_BOARD)],
    );
    let next = 0;
    const crawler = async (): Promise<void> => {
      for (let b = next++; b < boards.rows.length; b = next++) {
        const from = b * PER_BOARD;
        const jobs = Array.from({ length: Math.min(PER_BOARD, JOBS - from) }, (_, i) =>
          posting(from + i),
        );
        const boardId = boards.rows[b]?.id ?? '';
        await sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
      }
    };
    await Promise.all(Array.from({ length: 4 }, crawler));
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
    await importTitleCatalog(tdb.pool, []);
    const places = new URL(
      '../../../../packages/db/src/seed/geo/fixture-places.tsv',
      import.meta.url,
    );
    await seedGeoPlaces(tdb.pool, parseGeoNames(readFileSync(places, 'utf8')));
    const started = performance.now();
    await storeAll();
    console.info(`T-824: stored in ${seconds(performance.now() - started)} s`);
  }, 3_600_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it(
    'T-824 AC 1: stored postings are searchable at the rate of 300,000 in 2 hours, with memory flat',
    async () => {
      const heap: number[] = [process.memoryUsage().heapUsed];
      const sampler = setInterval(() => heap.push(process.memoryUsage().heapUsed), 500);
      const started = performance.now();
      try {
        const rules = await runRulesPass(data, { budgetMs: LIMIT_MS });
        const read = performance.now() - started;
        const roles = await runDedupePass(data, { budgetMs: LIMIT_MS });
        const took = performance.now() - started;
        console.info(
          `T-824: ${String(JOBS)} postings, rules ${seconds(read)} s, roles ${seconds(took - read)} s, ` +
            `heap at most ${String(Math.round(Math.max(...heap) / MB))} MB`,
        );
        expect(rules).toMatchObject({ read: JOBS, setAside: 0, drained: true });
        expect(roles).toMatchObject({ fingerprinted: JOBS, setAside: 0, drained: true });
        expect(took).toBeLessThan(LIMIT_MS);
      } finally {
        clearInterval(sampler);
      }
      const r = await tdb.pool.query<Record<string, number>>(
        `SELECT count(*) FILTER (WHERE enrich_level = 'basic' AND enrich_status = 'done')::int AS read,
                count(*) FILTER (WHERE comp_source = 'text')::int AS paid,
                count(*) FILTER (WHERE role_id IS NULL)::int AS without_role,
                count(DISTINCT role_id)::int AS roles,
                (SELECT count(*)::int FROM job_search) AS searchable
           FROM jobs`,
      );
      const seen = r.rows[0] ?? {};
      expect(seen).toMatchObject({ read: JOBS, without_role: 0, searchable: seen['roles'] });
      expect(seen['paid']).toBeGreaterThan(JOBS / 2);
      // Every tenth posting is a second listing of the one before it, in the same company.
      expect(seen['roles']).toBe(JOBS * 0.9);

      // Flat: the last third of the run holds no more than the first third, plus one window's work.
      const third = Math.max(1, Math.floor(heap.length / 3));
      const high = Math.max(...heap.slice(0, third)) + 150 * MB;
      expect(Math.max(...heap.slice(-third))).toBeLessThan(high);
    },
    LIMIT_MS + 60_000,
  );
});

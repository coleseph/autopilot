/**
 * T-830 AC 2 on real Postgres: an hourly posting is stored as the posting wrote it, with its
 * period, and as a computed yearly figure (2,080 hours) that the yearly floor and the pay sort
 * use; the search result shows the hourly figures.
 */
import {
  ensureJobSources,
  upsertDiscoveredJobs,
  backfillRolesBatch,
  type DataAccess,
} from '@autopilot/db';
import { type JobSearchPort } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originHook, originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createJobSearchService } from './service.js';

const it = originIt(vitestIt);
const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };
const A = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-830 AC 2: hourly pay in search', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  let svc: JobSearchPort;
  const find = async (input = {}) =>
    app.withUserTx(A, (tx) => svc.search({ q: 'hourlyx', ...input }, { userId: A, tx }));

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      app = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker', { max: 2 });
      svc = createJobSearchService(KEYS);
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        A,
        `w_${A.slice(0, 6)}`,
        'a@x.test',
      ]);
      const company = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO companies (name) VALUES ('Acme Hourly') RETURNING id",
        )
      ).rows[0]?.id;
      const board = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('lever','hx',$1,'import') RETURNING id",
          [company],
        )
      ).rows[0]?.id;
      const sys = <T>(fn: Parameters<typeof worker.withSystemTx<T>>[1]) =>
        worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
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
      const job = (externalId: string, title: string, over = {}) => ({
        externalId,
        canonicalUrl: `https://boards.example/${externalId}`,
        title,
        location: 'Austin, TX',
        descriptionText: 'We build hourlyx things.',
        compCurrency: 'USD',
        termsFlags: TEST_TERMS_FLAGS,
        ...over,
      });
      await sys((tx) =>
        upsertDiscoveredJobs(tx, {
          sourceId: ids.get('fixture_ats') ?? '',
          boardId: board ?? '',
          jobs: [
            job('h1', 'Hourlyx Hourly', { compMin: 25, compMax: 32.5, payPeriod: 'hour' }),
            job('h2', 'Hourlyx Monthly', { compMin: 4_000, compMax: 5_000, payPeriod: 'month' }),
            job('h3', 'Hourlyx Yearly', { compMin: 60_000, compMax: 70_000 }),
          ],
        }),
      );
      // The rules step marks stated pay as such; it is proved to keep the period in the workers' test.
      await tdb.pool.query("UPDATE jobs SET comp_source = 'ats' WHERE comp_min IS NOT NULL");
      for (;;) {
        const n = await sys((t) =>
          backfillRolesBatch(t, { limit: 50, traceId: currentOrigin().traceId }),
        );
        if (n === 0) break;
      }
    }),
  );
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('stores the figures as written, the period, and the computed yearly figures', async () => {
    const r = await tdb.pool.query(
      `SELECT title, comp_min, comp_max, pay_min, pay_max, comp_period, pay_orig_min::float8 AS lo,
              pay_orig_max::float8 AS hi FROM jobs ORDER BY title`,
    );
    expect(r.rows).toEqual([
      expect.objectContaining({
        title: 'Hourlyx Hourly',
        comp_min: 52_000,
        comp_max: 67_600,
        pay_min: '52000',
        comp_period: 'hour',
        lo: 25,
        hi: 32.5,
      }),
      expect.objectContaining({
        title: 'Hourlyx Monthly',
        comp_min: 48_000,
        comp_max: 60_000,
        comp_period: 'month',
        lo: 4_000,
        hi: 5_000,
      }),
      expect.objectContaining({
        title: 'Hourlyx Yearly',
        comp_min: 60_000,
        comp_max: 70_000,
        comp_period: null,
        lo: null,
        hi: null,
      }),
    ]);
  });

  it('the search result shows the hourly figures beside the computed yearly ones', async () => {
    const got = (await find()).results.find((x) => x.title === 'Hourlyx Hourly');
    expect(got?.pay).toEqual({
      min: 52_000,
      max: 67_600,
      currency: 'USD',
      source: 'ats',
      period: 'hour',
      original: { min: 25, max: 32.5 },
    });
    const yearly = (await find()).results.find((x) => x.title === 'Hourlyx Yearly');
    expect(yearly?.pay).toMatchObject({ period: 'year', original: null });
  });

  it('a yearly floor keeps an hourly job by its computed yearly figure', async () => {
    const titles = async (minPay: number) =>
      (await find({ minPay })).results.map((x) => x.title).sort();
    expect(await titles(50_000)).toEqual(['Hourlyx Hourly', 'Hourlyx Monthly', 'Hourlyx Yearly']);
    // The floor is met by a job's top figure: 25 to 32.50 an hour is 52,000 to 67,600 a year,
    // 4,000 to 5,000 a month is 48,000 to 60,000.
    expect(await titles(55_000)).toEqual(['Hourlyx Hourly', 'Hourlyx Monthly', 'Hourlyx Yearly']);
    expect(await titles(61_000)).toEqual(['Hourlyx Hourly', 'Hourlyx Yearly']);
    expect(await titles(68_000)).toEqual(['Hourlyx Yearly']);
  });
});

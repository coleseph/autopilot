/**
 * T-830 on real Postgres: a posting keeps every place it names and its employment type. The
 * list step stores the type the hiring system states, or the title's words when it states none.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  ensureJobSources,
  importTitleCatalog,
  parseGeoNames,
  seedGeoPlaces,
  upsertDiscoveredJobs,
  type DataAccess,
  type DiscoveredJob,
  type Tx,
} from '@autopilot/db';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runRulesPass } from './rules.js';

const it = originIt(vitestIt);

const job = (externalId: string, over: Partial<DiscoveredJob> = {}): DiscoveredJob => ({
  externalId,
  canonicalUrl: `https://boards.example/${externalId}`,
  title: 'Support Engineer',
  descriptionText: 'Help customers.',
  termsFlags: TEST_TERMS_FLAGS,
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('locations and employment type (T-830)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';

  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const upsert = (jobs: DiscoveredJob[]) =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
  const row = async (externalId: string) =>
    (
      await tdb.pool.query<{
        id: string;
        employment_type: string | null;
        employment_type_source: string | null;
      }>('SELECT id, employment_type, employment_type_source FROM jobs WHERE external_id = $1', [
        externalId,
      ])
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await importTitleCatalog(tdb.pool, []);
    await seedGeoPlaces(
      tdb.pool,
      parseGeoNames(
        readFileSync(
          new URL('../../../../packages/db/src/seed/geo/fixture-places.tsv', import.meta.url),
          'utf8',
        ),
      ),
    );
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
    sourceId = ids.get('fixture_ats') ?? '';
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Northwind') RETURNING id",
    );
    const b = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'fixture', 'a', 'import') RETURNING id",
      [c.rows[0]?.id],
    );
    boardId = b.rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-830 AC 1: a three-city posting is one job, found by a city search in each city', async () => {
    await upsert([job('three', { location: 'Austin, TX; New York, NY; Denver, CO' })]);
    await runRulesPass(data, { enrichAll: false });
    const found = async (city: string) =>
      (
        await tdb.pool.query<{ n: number }>(
          `SELECT count(DISTINCT j.id)::int AS n FROM jobs j
             JOIN job_locations l ON l.job_id = j.id
            WHERE j.external_id = 'three' AND l.city ILIKE $1 AND l.region IS NOT NULL`,
          [city],
        )
      ).rows[0]?.n;
    expect(await found('Austin')).toBe(1);
    expect(await found('New York%')).toBe(1);
    expect(await found('Denver')).toBe(1);
    const jobs = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM jobs WHERE external_id='three'",
    );
    expect(jobs.rows[0]).toEqual({ n: 1 });
    const locs = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM job_locations l JOIN jobs j ON j.id = l.job_id WHERE j.external_id='three'",
    );
    expect(locs.rows[0]).toEqual({ n: 3 });
  });

  it('T-830 AC 3: a stated type is stored as stated, and the title is read when none is stated, at the list step', async () => {
    await upsert([
      job('stated', { title: 'Designer (Contract)', employmentType: 'full_time' }),
      job('titled', { title: 'Designer (Contract)' }),
      job('silent', { title: 'Designer' }),
    ]);
    expect(await row('stated')).toMatchObject({
      employment_type: 'full_time',
      employment_type_source: 'ats',
    });
    expect(await row('titled')).toMatchObject({
      employment_type: 'contract',
      employment_type_source: 'title',
    });
    expect(await row('silent')).toMatchObject({
      employment_type: null,
      employment_type_source: null,
    });
  });

  it('a refresh of an unchanged entry keeps the type', async () => {
    await upsert([job('titled', { title: 'Designer (Contract)' })]);
    expect(await row('titled')).toMatchObject({
      employment_type: 'contract',
      employment_type_source: 'title',
    });
  });

  it('a posting that states a type instead of its title words has it stored', async () => {
    await upsert([job('titled', { title: 'Designer (Contract)', employmentType: 'temporary' })]);
    expect(await row('titled')).toMatchObject({
      employment_type: 'temporary',
      employment_type_source: 'ats',
    });
  });

  it('a posting that stops stating its type falls back to its title', async () => {
    await upsert([job('stated', { title: 'Designer (Contract)' })]);
    expect(await row('stated')).toMatchObject({
      employment_type: 'contract',
      employment_type_source: 'title',
    });
  });

  it('the first write of a type after the release moves no timestamp, version or enrichment state', async () => {
    await upsert([job('before-release', { title: 'Cook (Part-Time)' })]);
    // A job stored before this release has no type.
    await tdb.pool.query(
      `UPDATE jobs SET employment_type = NULL, employment_type_source = NULL WHERE external_id = 'before-release'`,
    );
    const state = async () =>
      (
        await tdb.pool.query<Record<string, unknown>>(
          `SELECT content_changed_at, version, enrich_status, content_hash, employment_type, last_seen_at
             FROM jobs WHERE external_id = 'before-release'`,
        )
      ).rows[0];
    const was = await state();
    await upsert([job('before-release', { title: 'Cook (Part-Time)' })]);
    const now = await state();
    expect(now?.employment_type).toBe('part_time');
    expect({ ...now, employment_type: null, last_seen_at: null }).toEqual({
      ...was,
      employment_type: null,
      last_seen_at: null,
    });
  });

  it('T-830 AC 2: the rules keep the period and the figures as written of stated hourly pay', async () => {
    await upsert([
      job('hourly', { compMin: 25, compMax: 32.5, payPeriod: 'hour', compCurrency: 'USD' }),
      job('monthly', { compMin: 4_000, compMax: 5_000, payPeriod: 'month', compCurrency: 'USD' }),
    ]);
    await runRulesPass(data, { enrichAll: false });
    const pay = async (externalId: string): Promise<Record<string, unknown> | undefined> =>
      (
        await tdb.pool.query<Record<string, unknown>>(
          `SELECT comp_min, comp_max, comp_period, comp_source, pay_orig_min::float8 AS lo,
                  pay_orig_max::float8 AS hi FROM jobs WHERE external_id = $1`,
          [externalId],
        )
      ).rows[0];
    expect(await pay('hourly')).toEqual({
      comp_min: 52_000,
      comp_max: 67_600,
      comp_period: 'hour',
      comp_source: 'ats',
      lo: 25,
      hi: 32.5,
    });
    expect(await pay('monthly')).toMatchObject({
      comp_min: 48_000,
      comp_period: 'month',
      lo: 4_000,
    });
    // A refresh of the same entries changes nothing.
    await upsert([
      job('hourly', { compMin: 25, compMax: 32.5, payPeriod: 'hour', compCurrency: 'USD' }),
    ]);
    expect(await pay('hourly')).toMatchObject({ comp_min: 52_000, comp_period: 'hour', lo: 25 });
  });
});

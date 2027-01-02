/**
 * T-854 on real Postgres: the rules step stores what a posting says it is (internship, co-op,
 * graduate programme, entry level) on the job, and whether an entry level posting asks for three
 * years or more. A job whose text changes is read again; the model step never touches it.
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

describe.skipIf(DATABASE_URL === undefined)('early-career kind on the job (T-854)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';

  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const upsert = (jobs: DiscoveredJob[]) =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
  const kind = async (externalId: string) =>
    (
      await tdb.pool.query<{
        early_career_kind: string | null;
        early_career_asked_too_much: boolean | null;
      }>('SELECT early_career_kind, early_career_asked_too_much FROM jobs WHERE external_id = $1', [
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

  it('T-854 part 3: the rules store the kind a posting says it is, and none for one that says nothing', async () => {
    await upsert([
      job('intern', { title: 'Software Engineering Intern (Summer)' }),
      job('grad', { title: 'Graduate Programme 2027: Engineering' }),
      job('plain', { title: 'Support Engineer' }),
    ]);
    await runRulesPass(data, { enrichAll: false });
    expect(await kind('intern')).toEqual({
      early_career_kind: 'internship',
      early_career_asked_too_much: false,
    });
    expect(await kind('grad')).toMatchObject({ early_career_kind: 'graduate_program' });
    expect(await kind('plain')).toEqual({
      early_career_kind: null,
      early_career_asked_too_much: null,
    });
  });

  it('T-854 AC 2: an entry level posting that asks for three years is flagged, and stays so only beside a kind', async () => {
    await upsert([
      job('greedy', {
        title: 'Entry Level Analyst',
        descriptionText: 'Requires 3+ years of experience in analytics.',
      }),
      job('honest', {
        title: 'Entry Level Analyst',
        descriptionText: 'No experience needed. We will train you.',
      }),
    ]);
    await runRulesPass(data, { enrichAll: false });
    expect(await kind('greedy')).toEqual({
      early_career_kind: 'entry_level',
      early_career_asked_too_much: true,
    });
    expect(await kind('honest')).toEqual({
      early_career_kind: 'entry_level',
      early_career_asked_too_much: false,
    });
  });
});

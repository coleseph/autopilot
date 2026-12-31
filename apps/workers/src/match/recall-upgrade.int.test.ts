/**
 * T-831 on real Postgres: a rule-only job the vector search found gets the model's fields from the
 * pass that follows the marking, and is not marked again. Its title is one no profile targets, so
 * the regular pass alone would write it back as it was (the fault found in review).
 */
import { ensureJobSources, upsertDiscoveredJobs, type DataAccess, type Tx } from '@autopilot/db';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { readThenEnrich } from '../enrich/test-steps.js';
import { upgradeRecalled } from './recall-upgrade.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };

function transport(): ModelTransport & { calls: number } {
  const t = {
    kind: 'replay' as const,
    calls: 0,
    send(req: TransportRequest) {
      t.calls += 1;
      const body =
        req.route === 'extractRequirements'
          ? {
              requirements: [
                { text: '5+ years of Go', kind: 'experience', required: true, years: 5 },
              ],
              seniority: 'senior',
            }
          : { knockouts: [] };
      return Promise.resolve({
        text: JSON.stringify(body),
        stopReason: 'end_turn' as const,
        refusalCategory: null,
        usage: USAGE,
      });
    },
  };
  return t;
}

describe.skipIf(DATABASE_URL === undefined)('T-831 recalled rule-only jobs are upgraded', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const t = transport();
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: t,
    ledger: createMemoryLedger(),
  });
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const state = async (externalId: string) =>
    (
      await tdb.pool.query<{ id: string; enrich_level: string; enrich_status: string }>(
        'SELECT id, enrich_level, enrich_status FROM jobs WHERE external_id = $1',
        [externalId],
      )
    ).rows[0] ?? { id: '', enrich_level: '', enrich_status: '' };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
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
    const company = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('Northwind') RETURNING id",
    );
    const board = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'fixture', 'a', 'import') RETURNING id",
      [company.rows[0]?.id],
    );
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId: ids.get('fixture_ats') ?? '',
        boardId: board.rows[0]?.id ?? '',
        jobs: ['near-1', 'near-2'].map((externalId) => ({
          externalId,
          canonicalUrl: `https://boards.example/${externalId}`,
          title: 'Data Scientist',
          location: 'San Francisco, CA',
          descriptionText: `Northwind Example ${externalId}.\n\nRequirements:\n- 5+ years of Go\n\nWe are an equal opportunity employer.`,
          termsFlags: TEST_TERMS_FLAGS,
        })),
      }),
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('a marked rule-only job is full after the pass and is not marked again by a second run', async () => {
    // No profile targets the title: the regular passes write both jobs with rule-based fields only.
    const first = await readThenEnrich({ data, gateway });
    expect(first.modelCalls).toBe(0);
    const [a, b] = [await state('near-1'), await state('near-2')];
    expect(a).toMatchObject({ enrich_level: 'basic', enrich_status: 'done' });
    expect(b).toMatchObject({ enrich_level: 'basic', enrich_status: 'done' });

    const run1 = await upgradeRecalled({ data, gateway }, [a.id, b.id], 1);
    expect(run1).toEqual({ marked: 1, upgraded: 1, budgetExhausted: false });
    expect(await state('near-1')).toMatchObject({ enrich_level: 'full', enrich_status: 'done' });
    expect(await state('near-2')).toMatchObject({ enrich_level: 'basic', enrich_status: 'done' });
    const calls = t.calls;
    expect(calls).toBeGreaterThan(0);

    // The regular pass leaves the upgraded job alone, and the second run takes only the other one.
    await readThenEnrich({ data, gateway });
    expect(await state('near-1')).toMatchObject({ enrich_level: 'full', enrich_status: 'done' });
    const run2 = await upgradeRecalled({ data, gateway }, [a.id, b.id]);
    expect(run2).toMatchObject({ marked: 1, upgraded: 1 });
    expect(await state('near-2')).toMatchObject({ enrich_level: 'full', enrich_status: 'done' });
    const run3 = await upgradeRecalled({ data, gateway }, [a.id, b.id]);
    expect(run3).toEqual({ marked: 0, upgraded: 0, budgetExhausted: false });
  });
});

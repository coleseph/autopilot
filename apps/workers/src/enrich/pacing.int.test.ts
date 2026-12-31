/**
 * Budget pacing and the backlog and forecast metrics on real Postgres (T-713 part 4, design
 * section 6): a pass claims no more than the budget left today allows, claims nothing when it
 * cannot cover one job, never paces a profile upgrade, and emits enrich.backlog and the spend
 * forecast without ever failing the pass.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  ensureJobSources,
  importTitleCatalog,
  upsertDiscoveredJobs,
  type DataAccess,
  type DiscoveredJob,
} from '@autopilot/db';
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
  type BudgetLimits,
  type ModelTransport,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { readThenEnrich as runEnrichPass } from './test-steps.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
const ok = (value: unknown): TransportResponse => ({
  text: JSON.stringify(value),
  stopReason: 'end_turn',
  refusalCategory: null,
  usage: USAGE,
});

const POSTING = 'Northwind builds mapping software.\n\nRequirements:\n- 5+ years of Go\n';

function transport(): ModelTransport & { calls: number } {
  const t = {
    kind: 'replay' as const,
    calls: 0,
    send(req: TransportRequest) {
      t.calls += 1;
      return Promise.resolve(
        ok(
          req.route === 'extractRequirements'
            ? {
                requirements: [
                  { text: '5+ years of Go', kind: 'experience', required: true, years: 5 },
                ],
                seniority: 'senior',
              }
            : { knockouts: [] },
        ),
      );
    },
  };
  return t;
}

const limits = (perRoute: number): BudgetLimits => ({
  userDailyMicros: 1_000_000,
  routeDailyMicros: { extractRequirements: perRoute, extractKnockouts: perRoute },
  defaultRouteDailyMicros: perRoute,
});

interface Line {
  readonly msg: string;
  readonly fields: Record<string, unknown>;
}
function capture() {
  const lines: Line[] = [];
  return {
    lines,
    info: (msg: string, fields?: Record<string, unknown>) =>
      void lines.push({ msg, fields: fields ?? {} }),
    warn: (msg: string, fields?: Record<string, unknown>) =>
      void lines.push({ msg, fields: fields ?? {} }),
    events: (event: string) =>
      lines.filter((l) => l.fields['event'] === event).map((l) => l.fields),
  };
}

describe.skipIf(DATABASE_URL === undefined)('enrichment pacing and forecast (T-713 part 4)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';

  const addJobs = async (n: number, tag: string) => {
    const jobs: DiscoveredJob[] = Array.from({ length: n }, (_, i) => ({
      externalId: `${tag}-${String(i)}`,
      canonicalUrl: `https://boards.example/${tag}-${String(i)}`,
      title: 'Senior Software Engineer',
      location: 'San Francisco, CA',
      descriptionText: `${POSTING}Unique ${tag} ${String(i)}`,
      termsFlags: TEST_TERMS_FLAGS,
    }));
    await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }),
    );
  };
  const pending = async () =>
    Number(
      (
        await tdb.pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM jobs WHERE enrich_status = 'pending'",
        )
      ).rows[0]?.n,
    );
  const spend = (route: string, micros: number) =>
    tdb.pool.query(
      `INSERT INTO llm_spend_days (route, day, spent_micros)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2)
       ON CONFLICT (route, day) WHERE user_id IS NULL DO UPDATE SET spent_micros = $2`,
      [route, micros],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await importTitleCatalog(tdb.pool, []);
    const ids = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) =>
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

  it('claims nothing, and calls no model, when the budget cannot cover one job', async () => {
    await addJobs(3, 'starved');
    const t = transport();
    const log = capture();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger: createMemoryLedger(),
    });
    const s = await runEnrichPass(
      { data, gateway, pacing: { limits: limits(50_000), log } },
      { enrichAll: true },
    );
    expect(s).toMatchObject({ claimed: 0, budgetExhausted: true });
    expect(t.calls).toBe(0);
    expect(await pending()).toBe(3);
    expect(log.events('enrich.backlog')).toEqual([
      { event: 'enrich.backlog', level: 'pending', count: 3 },
      { event: 'enrich.backlog', level: 'basic', count: 0 },
    ]);
  });

  it('sizes the claim to 80% of what is left over the worst case of a job', async () => {
    // 400,000 left on each route and a worst case near 90,000 per job: floor(320,000 / ~90,000) = 3.
    const t = transport();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger: createMemoryLedger(),
    });
    const s = await runEnrichPass(
      { data, gateway, pacing: { limits: limits(400_000), log: capture() } },
      { enrichAll: true },
    );
    expect(s.claimed).toBeGreaterThan(0);
    expect(s.claimed).toBeLessThanOrEqual(3);
    expect(s.budgetExhausted).toBe(false);
  });

  it('stops claiming as spend settles: the next pass gets less, then none', async () => {
    await addJobs(5, 'drain');
    await spend('extractRequirements', 390_000);
    const t = transport();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: t,
      ledger: createMemoryLedger(),
    });
    const s = await runEnrichPass(
      { data, gateway, pacing: { limits: limits(400_000), log: capture() } },
      { enrichAll: true },
    );
    expect(s).toMatchObject({ claimed: 0, budgetExhausted: true });
  });

  it('never paces a profile upgrade (only), even with the budget spent', async () => {
    const log = capture();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: transport(),
      ledger: createMemoryLedger(),
    });
    const ids = (
      await tdb.pool.query<{ id: string }>(
        "SELECT id FROM jobs WHERE enrich_status = 'pending' LIMIT 2",
      )
    ).rows.map((r) => r.id);
    const s = await runEnrichPass(
      { data, gateway, pacing: { limits: limits(400_000), log } },
      { enrichAll: true, only: ids, limit: ids.length },
    );
    expect(s.claimed).toBe(2);
    expect(log.events('llm.route.spend_forecast')).toEqual([]);
  });

  it('emits the spend forecast and its share of the limit per route after a regular pass', async () => {
    const log = capture();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: transport(),
      ledger: createMemoryLedger(),
    });
    await runEnrichPass(
      { data, gateway, pacing: { limits: limits(10_000_000), log } },
      { enrichAll: true, limit: 1 },
    );
    const forecast = log.events('llm.route.spend_forecast');
    expect(forecast.map((f) => f['route'])).toEqual(['extractRequirements', 'extractKnockouts']);
    for (const f of forecast) {
      expect(typeof f['forecastMicros']).toBe('number');
      expect(f['ratio']).toBeGreaterThan(0);
    }
  });

  it('fails closed without failing: an unreadable budget claims nothing and says so', async () => {
    const log = capture();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: transport(),
      ledger: createMemoryLedger(),
    });
    const broken = {
      ...data,
      withSystemTx: (...a: Parameters<DataAccess['withSystemTx']>) =>
        a[0].scope === 'llm_ledger_shared'
          ? Promise.reject(new Error('down'))
          : data.withSystemTx(...a),
    } as DataAccess;
    const s = await runEnrichPass(
      { data: broken, gateway, pacing: { limits: limits(400_000), log } },
      { enrichAll: true },
    );
    expect(s).toMatchObject({ claimed: 0, budgetExhausted: true });
    expect(log.events('enrich.pacing_unavailable')).toHaveLength(1);
  });
});

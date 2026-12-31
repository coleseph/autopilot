/**
 * T-713 part 3b on real Postgres: the enrichment batch workflow with a fake provider (no network,
 * no live batch call). Backlog jobs go out as one batch per route, come back into the shared cache,
 * and the ordinary pass then makes them full with no model call; a batch that never ends is
 * cancelled after 24 h; the budget refusing a set leaves nothing half sent.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  ensureJobSources,
  importTitleCatalog,
  upsertDiscoveredJobs,
  type DataAccess,
  type DiscoveredJob,
  type Tx,
} from '@autopilot/db';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createDbBudget,
  createDbSharedCache,
  createFakeBatchTransport,
  createGateway,
  createMemoryLedger,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runEnrichBatch } from './batch.js';
import { readThenEnrich as runEnrichPass } from './test-steps.js';

import { originHook, originIt } from '@autopilot/observability/testing';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const it = originIt(vitestIt);
const USAGE = { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };

function respond(req: TransportRequest): TransportResponse {
  const body =
    req.route === 'extractRequirements'
      ? {
          requirements: [{ text: '5+ years of Go', kind: 'experience', required: true, years: 5 }],
          seniority: 'senior',
        }
      : { knockouts: [] };
  return {
    text: JSON.stringify(body),
    stopReason: 'end_turn',
    refusalCategory: null,
    usage: USAGE,
  };
}

const posting = (tag: string): string =>
  `Northwind Example ${tag}.\n\nRequirements:\n- 5+ years of Go\n\nWe are an equal opportunity employer.`;
const job = (externalId: string, title: string): DiscoveredJob => ({
  externalId,
  canonicalUrl: `https://boards.example/${externalId}`,
  title,
  location: 'San Francisco, CA',
  descriptionText: posting(externalId),
  termsFlags: TEST_TERMS_FLAGS,
});

describe.skipIf(DATABASE_URL === undefined)('enrichment batch workflow (T-713 part 3b)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';
  let titleId = '';
  const userId = randomUUID();
  let syncCalls = 0;
  const batch = createFakeBatchTransport((req) => Promise.resolve(respond(req)));
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: {
      kind: 'replay',
      batch,
      send: (req) => {
        syncCalls += 1;
        return Promise.resolve(respond(req));
      },
    },
    ledger: createMemoryLedger(),
  });
  // The shared database budget and cache are bound once the database exists.
  let dbGateway = gateway;

  const q = <R extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<R>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const upsert = (jobs: DiscoveredJob[]) =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
  const state = async (externalId: string) =>
    (
      await q<{ enrich_level: string; marked: boolean; reqs: number }>(
        `SELECT enrich_level, enrich_batch_id IS NOT NULL AS marked,
                (SELECT count(*)::int FROM job_requirements r WHERE r.job_id = j.id) AS reqs
           FROM jobs j WHERE external_id = $1`,
        [externalId],
      )
    ).rows[0];
  const batches = async () =>
    (
      await q<{ route: string; state: string }>(
        'SELECT route, state FROM llm_batches ORDER BY created_at, route',
      )
    ).rows;
  const openHolds = async () =>
    Number(
      (await q<{ n: string }>("SELECT count(*) AS n FROM llm_reservations WHERE state = 'open'"))
        .rows[0]?.n ?? 0,
    );
  const finishAll = () => {
    for (const id of batch.created.keys()) batch.finish(id);
  };

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 6 });
      dbGateway = createGateway({
        consent: allowAllConsent(),
        transport: {
          kind: 'replay',
          batch,
          send: (req) => {
            syncCalls += 1;
            return Promise.resolve(respond(req));
          },
        },
        ledger: createMemoryLedger(),
        budget: createDbBudget(data),
        cache: createDbSharedCache(data),
      });
      await importTitleCatalog(tdb.pool, []);
      const fam = await one(
        "INSERT INTO title_families (name, track) VALUES ('T-713b', 'tech') RETURNING id",
      );
      titleId =
        (await one("SELECT id FROM title_catalog WHERE normalized = 'data scientist' LIMIT 1")) ||
        (await one(
          "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Data Scientist', 'data scientist', $1) RETURNING id",
          [fam],
        ));
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        userId,
        `w_${userId.slice(0, 8)}`,
        'batch@x.test',
      ]);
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
      const c = await one("INSERT INTO companies (name) VALUES ('Northwind') RETURNING id");
      boardId = await one(
        "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'fixture', 'a', 'import') RETURNING id",
        [c],
      );
      // Nobody targets the title yet, so the pass leaves these jobs basic.
      await upsert([job('b1', 'Data Scientist'), job('b2', 'Data Scientist')]);
      await runEnrichPass({ data, gateway: dbGateway });
    }),
  );
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('starts with basic jobs and nothing in demand: no set is submitted', async () => {
    expect(await state('b1')).toMatchObject({ enrich_level: 'basic' });
    const s = await runEnrichBatch({ data, gateway: dbGateway });
    expect(s).toMatchObject({ submitted: 0, items: 0, collected: 0 });
    expect(batch.created.size).toBe(0);
  });

  it('batches the in-demand backlog once per route, and marks the jobs so they are not sent twice', async () => {
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
      [userId],
    );
    await q('INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)', [
      userId,
      profile,
      titleId,
    ]);
    const s = await runEnrichBatch({ data, gateway: dbGateway });
    expect(s).toMatchObject({ submitted: 1, items: 2, budgetDenied: false });
    expect(batch.created.size).toBe(2);
    expect((await batches()).map((b) => [b.route, b.state]).sort()).toEqual([
      ['extractKnockouts', 'submitted'],
      ['extractRequirements', 'submitted'],
    ]);
    expect(await state('b1')).toMatchObject({ enrich_level: 'basic', marked: true });
    expect(await openHolds()).toBe(2);
    // The next run sends nothing again, and the unfinished batches stay open.
    expect(await runEnrichBatch({ data, gateway: dbGateway })).toMatchObject({
      submitted: 0,
      items: 0,
      collected: 0,
    });
    expect(batch.created.size).toBe(2);
  });

  it('collects the finished batches and the ordinary pass makes the jobs full with no model call', async () => {
    finishAll();
    const callsBefore = syncCalls;
    const s = await runEnrichBatch({ data, gateway: dbGateway });
    expect(s).toMatchObject({ collected: 2, upgraded: 2, expired: 0, failed: 0 });
    expect(syncCalls).toBe(callsBefore);
    for (const id of ['b1', 'b2'])
      expect(await state(id)).toMatchObject({ enrich_level: 'full', marked: false, reqs: 1 });
    expect((await batches()).every((b) => b.state === 'collected')).toBe(true);
    expect(await openHolds()).toBe(0);
    // Spend was settled at the batch price: two requests per route at half of the list price.
    const spent = await q<{ route: string; spent_micros: string }>(
      'SELECT route, spent_micros FROM llm_spend_days WHERE user_id IS NULL',
    );
    expect(spent.rows.length).toBeGreaterThan(0);
    for (const r of spent.rows)
      expect(Number(r.spent_micros)).toBe(2 * ((1000 * 2 + 100 * 10) / 2));
  });

  it('re-enriches full jobs whose enrichment is from an older version, with no synchronous model call', async () => {
    // A version bump leaves the jobs full but their enrichment rows at the old version.
    await q('UPDATE job_enrichments SET enrichment_version = 0');
    await q("UPDATE job_requirements SET text = 'old text'");
    const callsBefore = syncCalls;
    const first = await runEnrichBatch({ data, gateway: dbGateway });
    expect(first).toMatchObject({ budgetDenied: false });
    finishAll();
    await runEnrichBatch({ data, gateway: dbGateway });
    await runEnrichBatch({ data, gateway: dbGateway });
    expect(syncCalls).toBe(callsBefore);
    for (const id of ['b1', 'b2'])
      expect(await state(id)).toMatchObject({ enrich_level: 'full', marked: false, reqs: 1 });
    const texts = await q<{ text: string }>('SELECT DISTINCT text FROM job_requirements');
    expect(texts.rows).toEqual([{ text: '5+ years of Go' }]);
    const current = await q<{ n: string }>(
      'SELECT count(*) AS n FROM job_enrichments WHERE enrichment_version = 1',
    );
    expect(Number(current.rows[0]?.n)).toBe(2);
    expect(await openHolds()).toBe(0);
  });

  it('cancels a batch that has not ended after 24 hours, releases its hold and unmarks the jobs', async () => {
    await upsert([job('c1', 'Data Scientist')]);
    // Stand in for backlog: basic and done, with a title mapped and nothing cached for it.
    await q(
      `UPDATE jobs SET enrich_level = 'basic', enrich_status = 'done', enriched_hash = content_hash, title_id = $1
        WHERE external_id = 'c1'`,
      [titleId],
    );
    const sent = await runEnrichBatch({ data, gateway: dbGateway });
    expect(sent).toMatchObject({ submitted: 1, items: 1 });
    expect(await openHolds()).toBe(2);
    const later = new Date(Date.now() + 25 * 3_600_000);
    const s = await runEnrichBatch({ data, gateway: dbGateway }, { now: () => later });
    expect(s).toMatchObject({ expired: 2 });
    expect(batch.cancelled).toHaveLength(2);
    expect((await batches()).filter((b) => b.state === 'expired')).toHaveLength(2);
    // The old holds were released (nothing was spent); the freed job went out again in a new set.
    const released = await q("SELECT 1 FROM llm_reservations WHERE state = 'released'");
    expect(released.rowCount).toBe(2);
    expect(s).toMatchObject({ submitted: 1, items: 1 });
    expect(await openHolds()).toBe(2);
  });

  it('a set the budget refuses leaves no batch, hold or mark behind', async () => {
    // Two open sets fill each route's batch cap; a third is refused as a whole.
    for (const tag of ['d1', 'd2', 'd3']) {
      await upsert([job(tag, 'Data Scientist')]);
    }
    await q(
      "UPDATE jobs SET enrich_level = 'basic', enrich_status = 'done', enriched_hash = content_hash, title_id = $1 WHERE external_id IN ('d1','d2','d3')",
      [titleId],
    );
    // Close out anything still open from the test above, without sending a new set.
    finishAll();
    await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 0 });
    expect(await openHolds()).toBe(0);
    const made = batch.created.size;
    expect(await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 1 })).toMatchObject({
      submitted: 1,
    });
    expect(await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 1 })).toMatchObject({
      submitted: 1,
    });
    const third = await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 1 });
    expect(third).toMatchObject({ submitted: 0, items: 0, budgetDenied: true });
    expect(batch.created.size).toBe(made + 4);
    expect(await openHolds()).toBe(4);
    const marked = await q('SELECT count(*)::int AS n FROM jobs WHERE enrich_batch_id IS NOT NULL');
    expect(marked.rows[0]).toMatchObject({ n: 2 });
  });

  it('keeps the hold open when a create fails after the provider may have accepted it', async () => {
    finishAll();
    await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 0 });
    expect(await openHolds()).toBe(0);
    await q(
      "UPDATE jobs SET enrich_level = 'basic', enrich_status = 'done', enriched_hash = content_hash, enrich_batch_id = NULL, title_id = $1 WHERE external_id = 'd1'",
      [titleId],
    );
    const realCreate = batch.create.bind(batch);
    batch.create = () => Promise.reject(new Error('socket hang up'));
    try {
      const run = await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 1 });
      expect(run).toMatchObject({ submitted: 0, items: 0, budgetDenied: false });
      expect(run.ambiguousHolds).toHaveLength(1);
    } finally {
      batch.create = realCreate;
    }
    // The hold is not settled at zero: it stays open to expire, and no job was marked.
    expect(await openHolds()).toBe(1);
    const marked = await q('SELECT count(*)::int AS n FROM jobs WHERE enrich_batch_id IS NOT NULL');
    expect(marked.rows[0]).toMatchObject({ n: 0 });
  });

  it('closes a batch as expired when it ends cancelled after its age limit, not as collected', async () => {
    finishAll();
    await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 0 });
    await q(
      "UPDATE jobs SET enrich_level = 'basic', enrich_status = 'done', enriched_hash = content_hash, enrich_batch_id = NULL, title_id = $1 WHERE external_id = 'd2'",
      [titleId],
    );
    const sent = await runEnrichBatch({ data, gateway: dbGateway }, { maxItems: 1 });
    expect(sent).toMatchObject({ submitted: 1 });
    const ids = [...batch.created.keys()].slice(-2);
    // The provider accepts the cancel but is still winding the batches down (canceling).
    const realCancel = batch.cancel.bind(batch);
    batch.cancel = () => Promise.resolve();
    try {
      const day = 25 * 3_600_000;
      const first = await runEnrichBatch(
        { data, gateway: dbGateway },
        { now: () => new Date(Date.now() + day), maxItems: 0 },
      );
      expect(first).toMatchObject({ expired: 0, collected: 0 });
    } finally {
      batch.cancel = realCancel;
    }
    // The cancel lands: the provider now reports the batches ended, every item cancelled.
    for (const id of ids) await realCancel(id);
    const second = await runEnrichBatch(
      { data, gateway: dbGateway },
      { now: () => new Date(Date.now() + 26 * 3_600_000), maxItems: 0 },
    );
    expect(second).toMatchObject({ expired: 2, collected: 0 });
    expect((await batches()).slice(-2).map((b) => b.state)).toEqual(['expired', 'expired']);
  });
});

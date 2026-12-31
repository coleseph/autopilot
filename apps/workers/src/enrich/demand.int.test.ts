/**
 * T-713 part 2 on real Postgres: demand-driven enrichment tiers (design sections 4.1 to 4.3).
 * A job whose title no active profile targets is written basic with no model call; adding the
 * title and upgrading makes it full and visible to the match recall (AC 3); the demand read
 * returns title ids only, and only under system scope `discovery`.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  activeDemandTitleIds,
  ensureJobSources,
  importTitleCatalog,
  titleCandidates,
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
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { readThenEnrich as runEnrichPass } from './test-steps.js';
import { upgradeForProfile } from './upgrade.js';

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

describe.skipIf(DATABASE_URL === undefined)('demand-driven enrichment (T-713)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';
  let backend = '';
  let dataSci = '';
  let designer = '';
  let profileId = '';
  const userId = randomUUID();
  const t = transport();
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: t,
    ledger: createMemoryLedger(),
  });

  const q = <R extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<R>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const asWorkflowStep = <T>(fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx(
      { scope: 'workflow_step', userId, reason: 'test', trace: testTraceOrigin() },
      fn,
    );
  const upsert = (jobs: DiscoveredJob[]) =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
  const level = async (externalId: string) =>
    (
      await q<{ enrich_level: string; enrich_status: string; n: number }>(
        `SELECT enrich_level, enrich_status,
                (SELECT count(*)::int FROM job_requirements r WHERE r.job_id = j.id) AS n
           FROM jobs j WHERE external_id = $1`,
        [externalId],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
    await importTitleCatalog(tdb.pool, []);
    const fam = await one(
      "INSERT INTO title_families (name, track) VALUES ('T-713', 'tech') RETURNING id",
    );
    // Reuse a seeded catalog row for the name when there is one (the pass maps to the best match).
    const title = async (name: string) =>
      (await one('SELECT id FROM title_catalog WHERE normalized = lower($1) LIMIT 1', [name])) ||
      one(
        'INSERT INTO title_catalog (title, normalized, family_id) VALUES ($1, lower($1), $2) RETURNING id',
        [name, fam],
      );
    backend = await title('Backend Engineer');
    dataSci = await title('Data Scientist');
    designer = await title('Product Designer');
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      userId,
      `w_${userId.slice(0, 8)}`,
      'demand@x.test',
    ]);
    profileId = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
      [userId],
    );
    await q('INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)', [
      userId,
      profileId,
      backend,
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
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('the demand read returns the titles of active profiles, as ids only', async () => {
    const ids = await sys((tx) => activeDemandTitleIds(tx));
    expect(ids).toEqual([backend]);
    expect(Object.keys(ids)).not.toContain('user_id');
  });

  it('the demand read needs system scope discovery', async () => {
    const err = await asWorkflowStep((tx) => activeDemandTitleIds(tx)).catch((e: unknown) => e);
    expect(String((err as { cause?: unknown }).cause)).toMatch(/discovery/);
  });

  it('archived profiles and inactive users add no demand', async () => {
    const other = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email, status) VALUES ($1, $2, $3, $4)', [
      other,
      `w_${other.slice(0, 8)}`,
      'gone@x.test',
      'disabled',
    ]);
    const p = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'Q', true) RETURNING id",
      [other],
    );
    await q('INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)', [
      other,
      p,
      designer,
    ]);
    expect(await sys((tx) => activeDemandTitleIds(tx))).toEqual([backend]);
    await q("UPDATE users SET status = 'active' WHERE id = $1", [other]);
    await q('UPDATE profiles SET archived_at = now() WHERE id = $1', [p]);
    expect(await sys((tx) => activeDemandTitleIds(tx))).toEqual([backend]);
    await q('DELETE FROM profile_titles WHERE profile_id = $1', [p]);
  });

  it('enriches an in-demand job fully and an other job basic with no model call', async () => {
    await upsert([job('in', 'Backend Engineer'), job('out', 'Data Scientist')]);
    const s = await runEnrichPass({ data, gateway });
    expect(s).toMatchObject({ claimed: 1, enriched: 1, basic: 0, modelCalls: 2 });
    expect(t.calls).toBe(2);
    expect(await level('in')).toMatchObject({ enrich_level: 'full', enrich_status: 'done', n: 1 });
    expect(await level('out')).toMatchObject({
      enrich_level: 'basic',
      enrich_status: 'done',
      n: 0,
    });
    // No shared enrichment row was written for the basic job (it would read as full later).
    expect(
      (
        await q(
          "SELECT 1 FROM job_enrichments WHERE content_hash = (SELECT content_hash FROM jobs WHERE external_id = 'out')",
        )
      ).rowCount,
    ).toBe(0);
  });

  it('AC 3: adding the title and upgrading makes the job full and visible to match recall', async () => {
    expect(await sys((tx) => titleCandidates(tx, [dataSci], 50, userId))).toEqual([]);
    await q('INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)', [
      userId,
      profileId,
      dataSci,
    ]);
    const calls = t.calls;
    const r = await upgradeForProfile({ data, gateway }, [dataSci], userId);
    expect(r).toEqual({ marked: 1, upgraded: 1, budgetExhausted: false });
    expect(t.calls).toBe(calls + 2);
    expect(await level('out')).toMatchObject({ enrich_level: 'full', enrich_status: 'done', n: 1 });
    const hit = await sys((tx) => titleCandidates(tx, [dataSci], 50, userId));
    expect(hit).toHaveLength(1);
  });

  it('an upgrade takes at most the cap and leaves the rest basic', async () => {
    await upsert([
      job('d1', 'Product Designer'),
      job('d2', 'Product Designer'),
      job('d3', 'Product Designer'),
    ]);
    // Designer is nobody's target: all three are basic.
    await runEnrichPass({ data, gateway });
    expect((await level('d1'))?.enrich_level).toBe('basic');
    const r = await upgradeForProfile({ data, gateway }, [designer], userId, 2);
    expect(r).toMatchObject({ marked: 2, upgraded: 2 });
    const rows = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM jobs WHERE enrich_level = 'basic' AND title_id = $1",
      [designer],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it('a basic job never reaches match recall', async () => {
    expect(await sys((tx) => titleCandidates(tx, [designer], 50, userId))).toHaveLength(2);
  });

  it('T-894 AC 3: a regular pass writes a job of an unconfirmed board basic, even in demand', async () => {
    const c = await one("INSERT INTO companies (name) VALUES ('Typed Page Co') RETURNING id");
    const typed = await one(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'fixture', 'typed') RETURNING id",
      [c],
    );
    // Backend Engineer is in demand (the profile targets it): the confirmed board's job is full.
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId,
        boardId: typed,
        jobs: [job('typed-1', 'Backend Engineer')],
      }),
    );
    await upsert([job('real-1', 'Backend Engineer')]);
    const before = t.calls;
    await runEnrichPass({ data, gateway });
    expect(await level('real-1')).toMatchObject({ enrich_level: 'full', enrich_status: 'done' });
    expect(await level('typed-1')).toMatchObject({ enrich_level: 'basic', enrich_status: 'done' });
    expect(t.calls).toBe(before + 2);
  });
});

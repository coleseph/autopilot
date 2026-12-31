/**
 * T-894 part 2 (design test 8), real Postgres + DBOS: the match workflow itself, on the worker role.
 * A added a careers page; its job was written basic (nobody targeted the title). For A the workflow
 * upgrades it and matches it, and a second run keeps the match (`user_boards` is readable in the
 * workflow step, so `removeClosedMatches` does not take it away). For C, who shares the title but
 * did not add the page, the job is neither upgraded nor matched.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  ensureJobSources,
  importTitleCatalog,
  listMatches,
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
  createEmbedder,
  createGateway,
  createMemoryLedger,
  createReplayEmbeddingTransport,
  type ModelTransport,
} from '@autopilot/llm-gateway';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { originHook, originIt } from '@autopilot/observability/testing';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { readThenEnrich } from '../enrich/test-steps.js';
import { registerMatchProfile } from './workflow.js';

const it = originIt(vitestIt);

const NOW = new Date('2026-12-19T12:00:00Z');
const USAGE = { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };

const transport: ModelTransport = {
  kind: 'replay',
  send(req) {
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

const job: DiscoveredJob = {
  externalId: 'vis-1',
  canonicalUrl: 'https://boards.example/vis-1',
  title: 'Data Scientist',
  location: 'San Francisco, CA',
  descriptionText:
    'Northwind Example.\n\nRequirements:\n- 5+ years of Go\n\nWe are an equal opportunity employer.',
  termsFlags: TEST_TERMS_FLAGS,
};

describe.skipIf(DATABASE_URL === undefined)(
  'T-894 the match workflow and unconfirmed boards',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    let workflow: ReturnType<typeof registerMatchProfile>;
    const people: Record<'a' | 'c', { user: string; profile: string }> = {
      a: { user: randomUUID(), profile: '' },
      c: { user: randomUUID(), profile: '' },
    };
    let jobId = '';
    const modelGateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    let boardId = '';

    const q = <R extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
      tdb.pool.query<R>(text, args);
    const one = async (text: string, args: unknown[] = []) =>
      (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
    const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
      data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
    const run = (who: { user: string; profile: string }) =>
      workflow.run(
        { userId: who.user, profileId: who.profile },
        { workflowId: `t-${randomUUID()}` },
      );
    const matched = (who: { user: string; profile: string }) =>
      data
        .withUserTx(who.user, (tx) => listMatches(tx, who.user, who.profile))
        .then((rows) => rows.map((m) => m.jobId));
    const level = async () =>
      (await q<{ enrich_level: string }>('SELECT enrich_level FROM jobs WHERE id = $1', [jobId]))
        .rows[0]?.enrich_level;

    beforeAll(
      originHook(async () => {
        tdb = await createTestDatabase();
        const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
        data = await loginDataAccess(tdb, 'worker', { max: 4 });
        await importTitleCatalog(tdb.pool, []);
        const fam = await one(
          "INSERT INTO title_families (name, track) VALUES ('T-894 vis', 'tech') RETURNING id",
        );
        const title =
          (await one("SELECT id FROM title_catalog WHERE normalized = 'data scientist' LIMIT 1")) ||
          (await one(
            "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Data Scientist', 'data scientist', $1) RETURNING id",
            [fam],
          ));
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
        const company = await one(
          "INSERT INTO companies (name) VALUES ('Northwind Vis') RETURNING id",
        );
        boardId = await one(
          "INSERT INTO company_boards (company_id, ats, slug, discovered_via) VALUES ($1, 'fixture', 'vis', 'user') RETURNING id",
          [company],
        );
        await sys((tx) =>
          upsertDiscoveredJobs(tx, {
            sourceId: ids.get('fixture_ats') ?? '',
            boardId,
            jobs: [job],
          }),
        );
        jobId = await one('SELECT id FROM jobs WHERE external_id = $1', [job.externalId]);
        // Nobody targets the title yet, so the job is written basic (T-713).
        await readThenEnrich({ data, gateway: modelGateway });
        expect(await level()).toBe('basic');
        for (const [key, who] of Object.entries(people)) {
          await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
            who.user,
            `w_${key}${who.user.slice(0, 6)}`,
            `${key}@x.test`,
          ]);
          who.profile = await one(
            "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
            [who.user],
          );
          await q(
            'INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)',
            [who.user, who.profile, title],
          );
        }
        await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [
          people.a.user,
          boardId,
        ]);
        configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
        workflow = registerMatchProfile(
          {
            data,
            now: () => NOW,
            embedder: createEmbedder({
              consent: allowAllConsent(),
              transport: createReplayEmbeddingTransport(),
              ledger: createMemoryLedger(),
            }),
            gateway: createGateway({
              consent: allowAllConsent(),
              transport,
              ledger: createMemoryLedger(),
            }),
          },
          'vis',
        );
        await launchEngine();
      }),
      60_000,
    );
    afterAll(async () => {
      await shutdownEngine();
      await data.close();
      await tdb.drop();
    });

    it('T-894 AC 3: for a person who did not add the page the job stays basic and is never matched', async () => {
      await run(people.c);
      expect(await level()).toBe('basic');
      expect(await matched(people.c)).not.toContain(jobId);
    });

    it('T-894 AC 3: for the person who added the page the workflow upgrades the job and matches it, run after run', async () => {
      await run(people.a);
      expect(await level()).toBe('full');
      expect(await matched(people.a)).toContain(jobId);
      await run(people.a);
      expect(await matched(people.a)).toContain(jobId);
    });

    it('T-894 AC 3: once it is full, a person who did not add the page still does not get it', async () => {
      await run(people.c);
      expect(await matched(people.c)).not.toContain(jobId);
    });
  },
);

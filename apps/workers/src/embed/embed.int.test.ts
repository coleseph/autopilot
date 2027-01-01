/**
 * T-308 on real Postgres with pgvector: embed passes, staleness, recall and the user-scoped fact
 * vectors. The embedder is the offline replay one behind the real gateway ledger and budget.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  ensureJobSources,
  nearestFacts,
  recallJobs,
  invalidateFactEmbedding,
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
  EMBEDDING_MODEL,
  createEmbedder,
  createMemoryLedger,
  createReplayEmbeddingTransport,
  type Embedder,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { aboutWorkMark } from '@autopilot/core';
import { runEmbedFactsPass, runEmbedJobsPass } from './pass.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const transport = createReplayEmbeddingTransport();
const embedderOf = (
  limit?: number,
): { embedder: Embedder; ledger: ReturnType<typeof createMemoryLedger> } => {
  const ledger = createMemoryLedger();
  return {
    ledger,
    embedder: createEmbedder({
      consent: allowAllConsent(),
      transport,
      ledger,
      ...(limit === undefined
        ? {}
        : {
            limits: { userDailyMicros: limit, routeDailyMicros: {}, defaultRouteDailyMicros: 1e9 },
          }),
    }),
  };
};

const job = (externalId: string, title: string, description: string): DiscoveredJob => ({
  externalId,
  canonicalUrl: `https://boards.example/${externalId}`,
  title,
  location: 'Remote',
  descriptionText: description,
  termsFlags: TEST_TERMS_FLAGS,
});

describe.skipIf(DATABASE_URL === undefined)('embeddings (T-308)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  let boardId = '';

  // Vector recall reads fully enriched jobs only (T-713), and these tests are about the vectors.
  const upsert = async (jobs: DiscoveredJob[]) => {
    const n = await data.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }),
    );
    await tdb.pool.query("UPDATE jobs SET enrich_level = 'full' WHERE enrich_level = 'none'");
    return n;
  };
  const queryVec = async (text: string) =>
    (await embedderOf().embedder.embed('userQuery', { userId: randomUUID() }, [text], 'query'))
      .vectors[0] as number[];
  const jobIdOf = async (externalId: string) =>
    (
      await tdb.pool.query<{ id: string }>('SELECT id FROM jobs WHERE external_id = $1', [
        externalId,
      ])
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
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
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, $2, $3, 'import') RETURNING id",
      [c.rows[0]?.id, 'fixture', 'a'],
    );
    boardId = b.rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  describe('jobs', () => {
    it('embeds each open job once and ranks the closest posting first', async () => {
      await upsert([
        job('j1', 'Backend Engineer', 'Build typescript services on postgres and kafka.'),
        job('j2', 'Registered Nurse', 'Night shift nursing on a busy hospital ward.'),
        job('j3', 'Data Scientist', 'Train machine learning models in python and pandas.'),
      ]);
      const { embedder, ledger } = embedderOf();
      const first = await runEmbedJobsPass({ data, embedder });
      expect(first).toMatchObject({ embedded: 3, budgetExhausted: false });
      expect(ledger.rows).toHaveLength(1);
      const again = await runEmbedJobsPass({ data, embedder });
      expect(again.embedded).toBe(0);
      expect(ledger.rows).toHaveLength(1);

      const hits = await data.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        async (tx) =>
          recallJobs(tx, await queryVec('typescript postgres backend services'), {
            model: EMBEDDING_MODEL,
            limit: 3,
            userId: randomUUID(),
          }),
      );
      expect(hits).toHaveLength(3);
      expect(hits[0]?.jobId).toBe(await jobIdOf('j1'));
      expect(hits[0]?.similarity).toBeGreaterThan(hits[2]?.similarity ?? 1);
    });

    it('re-embeds only the posting whose text changed', async () => {
      await upsert([job('j2', 'Registered Nurse', 'Day shift nursing at an outpatient clinic.')]);
      const { embedder } = embedderOf();
      const pass = await runEmbedJobsPass({ data, embedder });
      expect(pass.embedded).toBe(1);
      const row = await tdb.pool.query<{ content_hash: string; job_hash: string }>(
        `SELECT e.content_hash, j.content_hash AS job_hash FROM job_embeddings e
           JOIN jobs j ON j.id = e.job_id WHERE j.external_id = 'j2'`,
      );
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0]?.content_hash).toBe(row.rows[0]?.job_hash);
    });

    it('drops the vector of a closed job and never recalls it', async () => {
      await tdb.pool.query("UPDATE jobs SET closed_at = now() WHERE external_id = 'j3'");
      const { embedder } = embedderOf();
      const pass = await runEmbedJobsPass({ data, embedder });
      expect(pass.pruned).toBe(1);
      const hits = await data.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        async (tx) =>
          recallJobs(tx, await queryVec('python machine learning pandas'), {
            model: EMBEDDING_MODEL,
            limit: 10,
            userId: randomUUID(),
          }),
      );
      expect(hits.map((h) => h.jobId)).not.toContain(await jobIdOf('j3'));
      expect(hits).toHaveLength(2);
    });

    it('restricts recall to a candidate set', async () => {
      const only = await jobIdOf('j2');
      const hits = await data.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        async (tx) =>
          recallJobs(tx, await queryVec('typescript postgres'), {
            model: EMBEDDING_MODEL,
            limit: 5,
            userId: randomUUID(),
            restrictTo: [only],
          }),
      );
      expect(hits.map((h) => h.jobId)).toEqual([only]);
    });

    it('leaves a job listed when the embedding call fails', async () => {
      await upsert([job('j4', 'Designer', 'Design systems and brand identity.')]);
      const { embedder } = embedderOf();
      // The failed pass writes nothing, so the job is still listed for the next one.
      const failing = createEmbedder({
        consent: allowAllConsent(),
        transport: { kind: 'live', embed: () => Promise.reject(new Error('down')) },
        ledger: createMemoryLedger(),
      });
      await expect(runEmbedJobsPass({ data, embedder: failing })).rejects.toMatchObject({
        code: 'transport_failed',
      });
      expect((await runEmbedJobsPass({ data, embedder })).embedded).toBe(1);
    });
  });

  describe('facts', () => {
    const userA = randomUUID();
    const userB = randomUUID();
    const fact = async (user: string, text: string, hash: string) =>
      (
        await tdb.pool.query<{ id: string }>(
          'INSERT INTO experience_facts (user_id, text, text_hash) VALUES ($1, $2, $3) RETURNING id',
          [user, text, hash],
        )
      ).rows[0]?.id ?? '';

    beforeAll(async () => {
      for (const u of [userA, userB]) {
        await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          u,
          `wos_${u}`,
          `${u}@example.test`,
        ]);
      }
    });

    it('embeds a user’s facts and recalls only that user’s rows', async () => {
      const a1 = await fact(userA, 'Led a team migrating payments to postgres', 'h1');
      await fact(userA, 'Cut build times by half with caching', 'h2');
      await fact(userB, 'Managed hospital night shift staffing', 'h3');
      const { embedder } = embedderOf();
      expect((await runEmbedFactsPass({ data, embedder }, userA)).embedded).toBe(2);
      expect((await runEmbedFactsPass({ data, embedder }, userB)).embedded).toBe(1);
      expect((await runEmbedFactsPass({ data, embedder }, userA)).embedded).toBe(0);
      const q = await queryVec('postgres payments migration');
      const hitsA = await data.withUserTx(userA, (tx) => nearestFacts(tx, q, 10));
      expect(hitsA).toHaveLength(2);
      expect(hitsA[0]?.factId).toBe(a1);
      const hitsB = await data.withUserTx(userB, (tx) => nearestFacts(tx, q, 10));
      expect(hitsB).toHaveLength(1);
      expect(hitsB.map((h) => h.factId)).not.toContain(a1);
    });

    it('re-embeds after an edit invalidates the vector, and skips facts with never_use', async () => {
      const id = await fact(userA, 'Original sentence about Kubernetes', 'h4');
      const { embedder } = embedderOf();
      await runEmbedFactsPass({ data, embedder }, userA);
      await tdb.pool.query(
        "UPDATE experience_facts SET text = 'Edited sentence', text_hash = 'h4b' WHERE id = $1",
        [id],
      );
      await data.withUserTx(userA, (tx) => invalidateFactEmbedding(tx, id));
      const never = await fact(userA, 'Sensitive thing', 'h5');
      await tdb.pool.query('UPDATE experience_facts SET never_use = true WHERE id = $1', [never]);
      expect((await runEmbedFactsPass({ data, embedder }, userA)).embedded).toBe(1);
      const r = await tdb.pool.query<{ has: boolean }>(
        'SELECT embedding IS NOT NULL AS has FROM experience_facts WHERE id = $1',
        [never],
      );
      expect(r.rows[0]?.has).toBe(false);
    });

    it('T-741 D11: embeds an unsure text only with the person’s mark, and refused facts do not fill the page', async () => {
      const { embedder } = embedderOf();
      const text = 'a veterans charity';
      const old = await fact(userB, text, 'h7');
      const marked = await fact(userB, text, 'h8');
      await tdb.pool.query('UPDATE experience_facts SET about_work_hash = $2 WHERE id = $1', [
        marked,
        aboutWorkMark([text]),
      ]);
      // A page of one: the refused row must not hide the marked one behind it.
      expect((await runEmbedFactsPass({ data, embedder }, userB, { limit: 1 })).embedded).toBe(1);
      const has = async (id: string) =>
        (
          await tdb.pool.query<{ has: boolean }>(
            'SELECT embedding IS NOT NULL AS has FROM experience_facts WHERE id = $1',
            [id],
          )
        ).rows[0]?.has;
      expect(await has(marked)).toBe(true);
      expect(await has(old)).toBe(false);
      // An edit that leaves the mark behind no longer fits.
      await tdb.pool.query(
        "UPDATE experience_facts SET text = 'adults with autism', text_hash = 'h9', embedding = NULL WHERE id = $1",
        [marked],
      );
      expect((await runEmbedFactsPass({ data, embedder }, userB)).embedded).toBe(0);
      expect(await has(marked)).toBe(false);
    });

    it('drops a vector computed from text that changed during the call', async () => {
      const id = await fact(userA, 'Racing sentence', 'h6');
      const racing = createEmbedder({
        consent: allowAllConsent(),
        transport: {
          kind: 'replay',
          async embed(req) {
            await tdb.pool.query("UPDATE experience_facts SET text_hash = 'h6b' WHERE id = $1", [
              id,
            ]);
            return transport.embed(req);
          },
        },
        ledger: createMemoryLedger(),
      });
      const res = await runEmbedFactsPass({ data, embedder: racing }, userA);
      expect(res.skippedStale).toBe(1);
      const r = await tdb.pool.query<{ has: boolean }>(
        'SELECT embedding IS NOT NULL AS has FROM experience_facts WHERE id = $1',
        [id],
      );
      expect(r.rows[0]?.has).toBe(false);
    });

    it('reports an exhausted budget instead of throwing', async () => {
      await fact(userB, 'Another sentence '.repeat(200), 'h7');
      const { embedder } = embedderOf(1);
      const res = await runEmbedFactsPass({ data, embedder }, userB);
      expect(res).toMatchObject({ embedded: 0, budgetExhausted: true });
    });
  });
});

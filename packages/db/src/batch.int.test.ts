/**
 * T-714 AC 3 (§5): batched writes. A counting proxy around Tx counts the statements each write
 * sends: upserting 1,000 jobs takes at most 3, saving 500 matches at most 2. The set-based title
 * mapping and enrichment read take 1 statement each per pass. Results match the per-row code.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chunks, WRITE_CHUNK } from './batch.js';
import { mapTitlesToCatalog, mapTitleToCatalog } from './catalog/map.js';
import { type Database } from './client.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { InvalidReferenceError } from './experience.js';
import { getEnrichment, getEnrichments, insertEnrichment } from './enrichment.js';
import { saveMatches, type ScoredResult } from './match-repo.js';
import { importTitleCatalog } from './seed/titles/import.js';
import { withSystemTx, withUserTx, type Tx } from './tx.js';
import { EMBEDDING_DIMS, upsertJobEmbeddings } from './vector.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const terms: TermsFlags = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
};

/** Wraps a Tx so every statement it sends is counted. */
function counting(tx: Tx): { tx: Tx; count: () => number } {
  let n = 0;
  const STATEMENTS = new Set(['execute', 'select', 'insert', 'update', 'delete']);
  const proxy = new Proxy(tx, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof prop === 'string' && STATEMENTS.has(prop) && typeof value === 'function') {
        return (...args: unknown[]) => {
          n += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value;
    },
  });
  return { tx: proxy, count: () => n };
}

describe('chunks', () => {
  it('splits into chunks of at most 500 and rejects a bad size', () => {
    expect(chunks(Array.from({ length: 1_001 }, (_, i) => i)).map((c) => c.length)).toEqual([
      WRITE_CHUNK,
      WRITE_CHUNK,
      1,
    ]);
    expect(chunks([])).toEqual([]);
    expect(() => chunks([1], 0)).toThrow(/positive integer/);
  });
});

describe.skipIf(DATABASE_URL === undefined)('batched writes (T-714 AC 3)', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  let sourceId: string;
  let boardId: string;
  const sys = <T>(fn: (tx: Tx) => Promise<T>) =>
    withSystemTx(wdb, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  const job = (n: number, title = `Engineer ${String(n)}`): DiscoveredJob => ({
    externalId: `x${String(n)}`,
    canonicalUrl: `https://example.com/jobs/${String(n)}`,
    title,
    location: n % 2 === 0 ? 'Remote, US' : undefined,
    remoteType: n % 2 === 0 ? 'remote' : undefined,
    compMin: n % 3 === 0 ? 100_000 : undefined,
    compMax: n % 3 === 0 ? 150_000 : undefined,
    compCurrency: n % 3 === 0 ? 'USD' : undefined,
    descriptionText: `Build things, number ${String(n)}.`,
    postedAt: new Date(Date.UTC(2026, 11, 1 + (n % 20))),
    termsFlags: terms,
    listingHash: `l${String(n)}`,
  });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    const ids = await sys((tx) =>
      ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
    );
    sourceId = ids.get('fixture_ats') as string;
    boardId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('fixture', 'batch', 'import') RETURNING id",
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('upserts 1,000 jobs in at most 3 statements, and a re-run changes no version', async () => {
    const jobs = Array.from({ length: 1_000 }, (_, i) => job(i));
    const n = await sys(async (tx) => {
      const c = counting(tx);
      const stored = await upsertDiscoveredJobs(c.tx, { sourceId, boardId, jobs });
      expect(c.count()).toBeLessThanOrEqual(3);
      return stored;
    });
    expect(n).toBe(1_000);
    const rows = await tdb.pool.query<{
      n: number;
      v1: number;
      hashed: number;
      remote: number;
      paid: number;
    }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE version = 1)::int AS v1,
              count(listing_hash)::int AS hashed,
              count(*) FILTER (WHERE remote_type = 'remote')::int AS remote,
              count(*) FILTER (WHERE comp_currency = 'USD' AND comp_min = 100000)::int AS paid
         FROM jobs WHERE board_id = $1`,
      [boardId],
    );
    expect(rows.rows[0]).toEqual({ n: 1_000, v1: 1_000, hashed: 1_000, remote: 500, paid: 334 });
    // Idempotent chunks (review condition 8): the same batch again changes no version.
    await sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs }));
    const again = await tdb.pool.query<{ v1: number }>(
      'SELECT count(*) FILTER (WHERE version = 1)::int AS v1 FROM jobs WHERE board_id = $1',
      [boardId],
    );
    expect(again.rows[0]?.v1).toBe(1_000);
    // A changed description bumps only that job's version and re-queues it.
    await tdb.pool.query("UPDATE jobs SET enrich_status = 'done' WHERE board_id = $1", [boardId]);
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId,
        boardId,
        jobs: [{ ...job(7), descriptionText: 'Changed.' }],
      }),
    );
    const changed = await tdb.pool.query<{
      external_id: string;
      version: number;
      enrich_status: string;
    }>(
      `SELECT external_id, version, enrich_status FROM jobs
        WHERE board_id = $1 AND (version > 1 OR enrich_status = 'pending')`,
      [boardId],
    );
    expect(changed.rows).toEqual([{ external_id: 'x7', version: 2, enrich_status: 'pending' }]);
  });

  it('a posting listed twice in one batch keeps its last entry', async () => {
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId,
        boardId,
        jobs: [job(5000, 'First'), job(5000, 'Last')],
      }),
    );
    const r = await tdb.pool.query<{ title: string }>(
      "SELECT title FROM jobs WHERE external_id = 'x5000'",
    );
    expect(r.rows).toEqual([{ title: 'Last' }]);
  });

  it('saves 500 matches in at most 2 statements; skips survive and filtered rows update in one', async () => {
    const user = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO users (workos_user_id, email) VALUES ('batch-user', 'batch@example.test') RETURNING id",
      )
    ).rows[0]?.id as string;
    const profile = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'Batch') RETURNING id",
        [user],
      )
    ).rows[0]?.id as string;
    const jobIds = (
      await tdb.pool.query<{ id: string }>(
        'SELECT id FROM jobs WHERE board_id = $1 ORDER BY external_id LIMIT 500',
        [boardId],
      )
    ).rows.map((r) => r.id);
    const result = (score: number): ScoredResult => ({
      status: 'scored',
      score,
      raw: score / 100,
      components: {} as never,
      knockouts: [],
      unknowns: [],
      explanation: `score ${String(score)}`,
      weightsVersion: 'fit-w1',
    });
    const scored = jobIds.map((jobId, i) => ({
      jobId,
      result: result(i % 100),
      lane: {
        lane: 'one_tap' as const,
        reasons: i % 2 === 0 ? [{ code: 'r1' }, { code: 'r2' }] : [],
        policyVersion: 'lane-v1',
      },
    })) as unknown as Parameters<typeof saveMatches>[3];
    const statements = await withUserTx(db, user, async (tx) => {
      const c = counting(tx);
      const out = await saveMatches(c.tx, user, profile, scored, []);
      expect(out).toEqual({ upserted: 500, filteredExisting: 0, removedClosed: 0 });
      return c.count();
    });
    expect(statements).toBeLessThanOrEqual(2);
    const stored = await tdb.pool.query<{ n: number; with_reasons: number }>(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE lane_reasons = ARRAY['r1','r2']::text[])::int AS with_reasons
         FROM matches WHERE profile_id = $1`,
      [profile],
    );
    expect(stored.rows[0]).toEqual({ n: 500, with_reasons: 250 });

    // A user's skip survives rescoring; two jobs become filtered in one more statement.
    await tdb.pool.query(
      "UPDATE matches SET status = 'skipped', skip_reason = 'wrong_level' WHERE job_id = $1",
      [jobIds[0]],
    );
    const filtered = [jobIds[1], jobIds[2]].map((jobId) => ({
      jobId: jobId as string,
      reason: 'location',
      weightsVersion: 'fit-w1',
    }));
    const second = await withUserTx(db, user, async (tx) => {
      const c = counting(tx);
      const out = await saveMatches(
        c.tx,
        user,
        profile,
        [...scored.slice(0, 1), ...scored.slice(0, 1)],
        filtered,
      );
      expect(out).toEqual({ upserted: 1, filteredExisting: 2, removedClosed: 0 });
      return c.count();
    });
    expect(second).toBe(3);
    const rows = await tdb.pool.query<{
      job_id: string;
      status: string;
      skip_reason: string | null;
    }>(
      'SELECT job_id, status, skip_reason FROM matches WHERE job_id = ANY($1::uuid[]) ORDER BY status',
      [jobIds.slice(0, 3)],
    );
    expect(rows.rows.map((r) => [r.status, r.skip_reason])).toEqual([
      ['filtered', 'location'],
      ['filtered', 'location'],
      ['skipped', 'wrong_level'],
    ]);

    // Another user's profile is refused before anything is written.
    await expect(
      withUserTx(db, randomUUID(), (tx) => saveMatches(tx, randomUUID(), profile, scored, [])),
    ).rejects.toThrow();

    // T-705 section 6: the closed-job delete runs inside the ownership statement, so it must scope
    // itself. Another user naming this profile removes nothing, even when the error is caught and
    // the transaction commits; the owner's next save removes the closed job's match.
    await tdb.pool.query('UPDATE jobs SET closed_at = now() WHERE id = $1', [jobIds[0]]);
    const stranger = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO users (workos_user_id, email) VALUES ('batch-other', 'other@example.test') RETURNING id",
      )
    ).rows[0]?.id as string;
    const refused = await withUserTx(db, stranger, (tx) =>
      saveMatches(tx, stranger, profile, [], []).then(
        () => 'saved',
        (e: unknown) => (e instanceof InvalidReferenceError ? 'refused' : 'error'),
      ),
    );
    expect(refused).toBe('refused');
    const kept = await tdb.pool.query('SELECT 1 FROM matches WHERE job_id = $1', [jobIds[0]]);
    expect(kept.rows).toHaveLength(1);
    const own = await withUserTx(db, user, (tx) => saveMatches(tx, user, profile, [], []));
    expect(own.removedClosed).toBe(1);
    const gone = await tdb.pool.query('SELECT 1 FROM matches WHERE job_id = $1', [jobIds[0]]);
    expect(gone.rows).toHaveLength(0);
  });

  it('upserts 600 embeddings in 6 statements of 100', async () => {
    const jobIds = (
      await tdb.pool.query<{ id: string }>(
        'SELECT id FROM jobs WHERE board_id = $1 ORDER BY external_id LIMIT 600',
        [boardId],
      )
    ).rows.map((r) => r.id);
    const vector = (i: number) =>
      Array.from({ length: EMBEDDING_DIMS }, (_, d) => (d === i % EMBEDDING_DIMS ? 1 : 0));
    const rows = jobIds.map((jobId, i) => ({
      jobId,
      model: 'voyage-4-lite',
      vector: vector(i),
      contentHash: `h${String(i)}`,
    }));
    const statements = await sys(async (tx) => {
      const c = counting(tx);
      await upsertJobEmbeddings(c.tx, rows);
      await upsertJobEmbeddings(c.tx, rows.slice(0, 10)); // re-run: same rows, one statement
      return c.count();
    });
    expect(statements).toBe(7);
    const stored = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM job_embeddings WHERE model = 'voyage-4-lite'",
    );
    expect(stored.rows[0]?.n).toBe(600);
  });

  it('maps a pass of titles in one statement, the same as one at a time', async () => {
    await importTitleCatalog(tdb.pool, []);
    const queries = [
      'software engineer',
      'data analyst',
      'product manager',
      'chief happiness wizard',
      'software engineer',
      '',
      'x'.repeat(200),
    ];
    const batched = await sys(async (tx) => {
      const c = counting(tx);
      const out = await mapTitlesToCatalog(c.tx, queries);
      expect(c.count()).toBe(1);
      return out;
    });
    for (const q of queries) {
      const single = await sys((tx) => mapTitleToCatalog(tx, q));
      expect(batched.get(q) ?? null).toEqual(single);
    }
    expect(batched.get('software engineer')).not.toBeNull();
    expect(batched.get('')).toBeNull();
  });

  it('reads the enrichment cache for many hashes in one statement', async () => {
    const row = (hash: string) => ({
      contentHash: hash,
      enrichmentVersion: 1,
      requirements: [],
      knockouts: [],
      modelSeniority: null,
      promptVersions: { requirements: 'v1' },
      costUsdMicros: 10,
    });
    await sys(async (tx) => {
      await insertEnrichment(tx, row('e1'));
      await insertEnrichment(tx, row('e2'));
    });
    const map = await sys(async (tx) => {
      const c = counting(tx);
      const out = await getEnrichments(c.tx, ['e1', 'e2', 'e1', 'missing'], 1);
      expect(c.count()).toBe(1);
      return out;
    });
    expect([...map.keys()].sort()).toEqual(['e1', 'e2']);
    expect(map.get('e1')).toEqual(await sys((tx) => getEnrichment(tx, 'e1', 1)));
    expect(await sys((tx) => getEnrichments(tx, [], 1))).toEqual(new Map());
  });
});

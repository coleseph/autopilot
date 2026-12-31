/**
 * T-828 D4 on real Postgres 16: the role step and the closing step add to crawl_latency_hourly in their own
 * transaction, grouped by hiring system, so a rolled-back batch counts nothing and a retried one counts once.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
import { reconcileBoardListing } from './job-closure.js';
import { placeJobsInRoles } from './role-placement.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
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
const job = (n: number): DiscoveredJob => ({
  externalId: `job-${String(n)}`,
  canonicalUrl: `https://boards.example/acme/${String(n)}`,
  title: `Engineer ${String(n)}`,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
});

describe.skipIf(DATABASE_URL === undefined)('T-828 latency counts', () => {
  let tdb: TestDatabase;
  let db: Database;
  let sourceId = '';
  let boardId = '';
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const counts = async () =>
    (
      await tdb.pool.query<{ ats: string; kind: string; within_n: number; over_n: number }>(
        'SELECT ats, kind, within_n, over_n FROM crawl_latency_hourly ORDER BY ats, kind',
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM crawl_latency_hourly');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    boardId = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme') RETURNING id",
      )
    ).rows[0]?.id as string;
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });

  const listing = (ids: readonly number[], fail = false) =>
    sys(async (tx) => {
      await upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: ids.map(job) });
      const r = await reconcileBoardListing(tx, boardId, [
        { sourceId, externalIds: ids.map((n) => job(n).externalId) },
      ]);
      if (fail) throw new Error('rolled back');
      return r;
    });

  it('T-828 AC 3: a closed job counts once, within 36 hours of its last sighting or over', async () => {
    await listing([1, 2, 3]);
    await listing([1]);
    await tdb.pool.query("UPDATE jobs SET first_missing_at = now() - interval '7 hours'");
    await tdb.pool.query(
      "UPDATE jobs SET last_seen_at = now() - interval '40 hours' WHERE external_id = 'job-2'",
    );
    await tdb.pool.query(
      "UPDATE jobs SET last_seen_at = now() - interval '10 hours' WHERE external_id = 'job-3'",
    );
    await expect(listing([1], true)).rejects.toThrow('rolled back');
    expect(await counts()).toEqual([]);
    await listing([1]);
    expect(await counts()).toEqual([{ ats: 'fixture', kind: 'closed', within_n: 1, over_n: 1 }]);
    // A listing that closes nothing adds nothing.
    await listing([1]);
    expect(await counts()).toEqual([{ ats: 'fixture', kind: 'closed', within_n: 1, over_n: 1 }]);
  });

  it('T-828 AC 3: a job counts as searchable when it first gets its role, once', async () => {
    await listing([1, 2]);
    await tdb.pool.query(
      "UPDATE jobs SET first_seen_at = now() - interval '30 minutes' WHERE external_id = 'job-1'",
    );
    await tdb.pool.query(
      "UPDATE jobs SET first_seen_at = now() - interval '3 hours' WHERE external_id = 'job-2'",
    );
    const ids = (
      await tdb.pool.query<{ id: string }>('SELECT id FROM jobs ORDER BY external_id')
    ).rows.map((r) => r.id);
    const place = () =>
      sys((tx) =>
        placeJobsInRoles(
          tx,
          ids.map((jobId) => ({
            jobId,
            previousDuplicateOf: null,
            duplicateOf: null,
            repointedIds: [],
          })),
          { reason: 'test', traceId: '0af7651916cd43dd8448eb211c80319c' },
        ),
      );
    await place();
    expect(await counts()).toEqual([
      { ats: 'fixture', kind: 'searchable', within_n: 1, over_n: 1 },
    ]);
    // Placing the same jobs again: they already have a role, so nothing is counted twice.
    await place();
    expect(await counts()).toEqual([
      { ats: 'fixture', kind: 'searchable', within_n: 1, over_n: 1 },
    ]);
  });
});

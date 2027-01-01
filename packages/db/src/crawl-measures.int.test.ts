/**
 * T-828 D3 and D5 on real Postgres 16: the pass writes counts per hiring system. The expected numbers are
 * counted in plain SQL here, not through the code under test.
 */
import type { TermsFlags } from '@autopilot/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { purgeOldMeasures, staleHosts, writeCrawlMeasures } from './crawl-measures.js';
import { ensureJobSources, upsertDiscoveredJobs, type DiscoveredJob } from './discovery.js';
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
const job = (board: string, n: number): DiscoveredJob => ({
  externalId: `${board}-${String(n)}`,
  canonicalUrl: `https://boards.example/${board}/${String(n)}`,
  title: `Engineer ${String(n)}`,
  descriptionText: `Build things, role ${String(n)}`,
  termsFlags: terms,
});

describe.skipIf(DATABASE_URL === undefined)('T-828 the measures pass', () => {
  let tdb: TestDatabase;
  let db: Database;
  let sourceId = '';
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args).then((r) => r.rows);
  const board = async (slug: string): Promise<string> =>
    (
      await q<{ id: string }>(
        `INSERT INTO company_boards (ats, slug) VALUES ('fixture', $1) RETURNING id`,
        [slug],
      )
    )[0]?.id as string;
  const store = (boardId: string, slug: string, ns: number[]) =>
    sys((tx) => upsertDiscoveredJobs(tx, { sourceId, boardId, jobs: ns.map((n) => job(slug, n)) }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [{ key: 'fixture_ats', name: 'Fixture', terms, licenceNote: 'test' }]),
      )
    ).get('fixture_ats') as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-828 AC 2: every kind of board lands in its own count, and the totals equal plain counts', async () => {
    const healthy = await board('healthy');
    const cut = await board('cutoff');
    const never = await board('never');
    const failing = await board('failing');
    const paused = await board('paused');
    const retired = await board('retired');
    await store(healthy, 'healthy', [1, 2, 3, 4, 5]);
    await store(cut, 'cutoff', [1, 2]);
    await store(never, 'never', [1]);
    await store(retired, 'retired', [1]);
    await q(
      `UPDATE company_boards SET read_ok_at = now(), listed_count = 4, elsewhere_count = 0, listing_complete = true
        WHERE id = $1`,
      [healthy],
    );
    await q(
      `UPDATE company_boards SET read_ok_at = now(), listed_count = 9, elsewhere_count = 0, listing_complete = false
        WHERE id = $1`,
      [cut],
    );
    await q(
      `UPDATE company_boards SET read_ok_at = now() - interval '3 days', listed_count = 0, listing_complete = true,
              fail_reason = 'timeout', failing_since = now() WHERE id = $1`,
      [failing],
    );
    await q(
      `UPDATE company_boards SET read_ok_at = now(), listed_count = 0, listing_complete = true,
              paused_until = now() + interval '1 day', paused_reason = 'bot_check' WHERE id = $1`,
      [paused],
    );
    await q('UPDATE company_boards SET retired_at = now() WHERE id = $1', [retired]);
    const rows = await sys((tx) => writeCrawlMeasures(tx));
    expect(rows).toHaveLength(1);
    const m = rows[0];
    expect(m).toMatchObject({
      ats: 'fixture',
      boardsActive: 5,
      boardsNeverRead: 1,
      boardsFresh: 2, // healthy and cut-off were read now; failing is 3 days old (cadence 1 h) and paused counts as not fresh
      boardsPaused: 1,
      boardsFailing: 1,
      boardsCutOff: 1,
      listed: 4,
      stored: 5,
      covered: 4,
      leftover: 1,
      jobsOpen: 8,
      jobsUnconfirmed: 1, // only the never-read board's job
    });
    // The same totals counted in plain SQL.
    const [plain] = await q<{ open: number; stored: number }>(
      `SELECT count(*)::int AS open, count(*) FILTER (WHERE b.id = $1)::int AS stored
         FROM jobs j JOIN company_boards b ON b.id = j.board_id
        WHERE j.closed_at IS NULL AND b.retired_at IS NULL`,
      [healthy],
    );
    expect(plain).toEqual({ open: m?.jobsOpen, stored: m?.stored });
    // Run again in the same hour: the row is overwritten, not added to.
    await sys((tx) => writeCrawlMeasures(tx));
    expect(await q('SELECT 1 FROM crawl_measures')).toHaveLength(1);
  });

  it('T-828 AC 2: a host with five boards of which fewer than half are fresh is stale', async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      const id = await board(`host-${String(n)}`);
      await q(
        `UPDATE company_boards SET host_key = 'jobs.example.com', read_ok_at = $2 WHERE id = $1`,
        [id, n <= 2 ? new Date() : new Date(Date.now() - 5 * 3600_000)],
      );
    }
    const hosts = await sys((tx) => staleHosts(tx));
    expect(hosts.filter((h) => h.hostKey === 'jobs.example.com')).toEqual([
      { hostKey: 'jobs.example.com', boards: 5, fresh: 2 },
    ]);
  });

  it('T-828 AC 5: the register ages (90 days of counts, 400 of measures) are applied by the pass', async () => {
    await q(
      `INSERT INTO crawl_latency_hourly (hour, ats, kind, within_n, over_n) VALUES
         (now() - interval '91 days', 'old', 'searchable', 1, 1), (now() - interval '89 days', 'new', 'searchable', 1, 1)`,
    );
    await q(
      `INSERT INTO crawl_measures (hour, ats) VALUES (now() - interval '401 days', 'old'), (now() - interval '399 days', 'new')`,
    );
    const removed = await sys((tx) => purgeOldMeasures(tx));
    expect(removed).toBe(2);
    expect(
      (
        await q<{ ats: string }>(`SELECT ats FROM crawl_latency_hourly WHERE ats IN ('old','new')`)
      ).map((r) => r.ats),
    ).toEqual(['new']);
    expect(
      (await q<{ ats: string }>(`SELECT ats FROM crawl_measures WHERE ats IN ('old','new')`)).map(
        (r) => r.ats,
      ),
    ).toEqual(['new']);
  });
});

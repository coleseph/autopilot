/**
 * T-822 AC 3 on real Postgres: a posting that was live and can no longer be read is set aside, and
 * it stays open for as long as the board's list still names it. A posting that really left the
 * board closes by the usual rule (T-706) in the same listings.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  type SourceConnector,
  type Transport,
} from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from './tick.js';

const it = originIt(vitestIt);

interface Entry {
  readonly id: string;
  readonly title: string;
}

const connector: SourceConnector = {
  ats: 'fixture',
  mode: 'api',
  source: {
    key: 'fixture_ats',
    name: 'Fixture ATS',
    licenceNote: 'Synthetic test source.',
    terms: {
      v: 1,
      source: 'fixture_ats',
      access: 'public_api',
      automatedApply: 'allowed',
      attributionRequired: false,
      rawRetentionDays: 90,
      reviewedAt: '2026-12-19',
    },
  },
  async list(board, client, signal) {
    const res = await client.fetch(
      { url: `https://board.fixture-ats.test/api/${board.slug}/jobs` },
      signal,
    );
    const jobs = JSON.parse(res.body.toString()) as Entry[];
    return {
      notModified: false,
      postings: jobs.map((j) => ({
        externalId: j.id,
        url: `https://board.fixture-ats.test/${board.slug}/jobs/${j.id}`,
        payload: j,
      })),
    };
  },
  normalize(p) {
    const j = p.payload as Entry;
    return { externalId: j.id, canonicalUrl: p.url, title: j.title };
  },
};

describe.skipIf(DATABASE_URL === undefined)('T-822 AC 3: a quarantined posting stays open', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let listing: Entry[] = [];
  const transport: Transport = () =>
    Promise.resolve({
      status: 200,
      headers: {},
      body: Readable.from([Buffer.from(JSON.stringify(listing))]),
    });
  const refresh = async () => {
    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    return runDiscovery(data, new ConnectorRegistry([connector]), runtime);
  };
  const jobs = async () =>
    (
      await tdb.pool.query<{ id: string; title: string; open: boolean; missing: number }>(
        `SELECT external_id AS id, title, closed_at IS NULL AS open, missing_count AS missing
           FROM jobs ORDER BY external_id`,
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme')");
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('keeps the unreadable posting open and closes only the one that left', async () => {
    listing = [
      { id: '1', title: 'Platform Engineer' },
      { id: '2', title: 'Data Engineer' },
      { id: '3', title: 'Designer' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1, jobs: 3 });

    // Posting 2 now has an empty title (it cannot be stored); posting 3 left the board.
    listing = [
      { id: '1', title: 'Platform Engineer' },
      { id: '2', title: '' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0, jobs: 1 });
    expect(await jobs()).toEqual([
      { id: '1', title: 'Platform Engineer', open: true, missing: 0 },
      { id: '2', title: 'Data Engineer', open: true, missing: 0 },
      { id: '3', title: 'Designer', open: true, missing: 1 },
    ]);

    // Six hours later the same listing arrives again: only posting 3 closes.
    await tdb.pool.query(
      `UPDATE jobs SET first_missing_at = first_missing_at - interval '7 hours',
                       last_seen_at = last_seen_at - interval '7 hours'`,
    );
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    expect(await jobs()).toEqual([
      { id: '1', title: 'Platform Engineer', open: true, missing: 0 },
      { id: '2', title: 'Data Engineer', open: true, missing: 0 },
      { id: '3', title: 'Designer', open: false, missing: 1 },
    ]);
  });

  it('does not reopen a closed job for a posting it cannot read', async () => {
    await tdb.pool.query("UPDATE jobs SET closed_at = now() WHERE external_id = '2'");
    listing = [
      { id: '1', title: 'Platform Engineer v2' },
      { id: '2', title: '' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1 });
    const two = (await jobs()).find((j) => j.id === '2');
    expect(two).toMatchObject({ open: false, title: 'Data Engineer' });
  });
});

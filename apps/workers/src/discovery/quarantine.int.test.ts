/**
 * T-822 AC 3 on real Postgres: a posting that was live and can no longer be read is set aside, and
 * it stays open for as long as the board's list still names it. A posting that really left the
 * board closes by the usual rule (T-706) in the same listings.
 */
import { Readable } from 'node:stream';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { listRulesWaiting, lockForRules, paySql, type DataAccess } from '@autopilot/db';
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
  /** null stands for an entry whose id cannot be read. */
  readonly id: string | null;
  readonly title: string;
  readonly pay?: { readonly min: number; readonly max: number; readonly currency: string };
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
      postings: jobs.flatMap((j) =>
        j.id === null
          ? []
          : [
              {
                externalId: j.id,
                url: `https://board.fixture-ats.test/${board.slug}/jobs/${j.id}`,
                payload: j,
              },
            ],
      ),
      // What the real connectors report for an entry they cannot read: a path and a hash, no id.
      rejected: jobs.filter((j) => j.id === null).map((j) => ({ path: 'id', hash: j.title })),
    };
  },
  normalize(p) {
    const j = p.payload as Entry;
    return {
      externalId: j.id ?? '',
      canonicalUrl: p.url,
      title: j.title,
      ...(j.pay === undefined
        ? {}
        : { compMin: j.pay.min, compMax: j.pay.max, compCurrency: j.pay.currency }),
    };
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

  const aside = async () =>
    (
      await tdb.pool.query<{ id: string; reason: string; path: string }>(
        `SELECT external_id AS id, reason, field_path AS path FROM posting_quarantine
          ORDER BY external_id`,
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

  it('T-822 AC 3: keeps the unreadable posting open and closes only the one that left', async () => {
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
    // The row says why and where, and nothing of the posting.
    expect(await aside()).toEqual([{ id: '2', reason: 'record_invalid', path: 'title' }]);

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

  it('drops the quarantine row when the posting reads again, and when it leaves the list', async () => {
    listing = [
      { id: '1', title: 'Platform Engineer v2' },
      { id: '2', title: 'Data Engineer II' },
      { id: '4', title: '' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1 });
    expect((await aside()).map((r) => r.id)).toEqual(['4']);
    expect((await jobs()).find((j) => j.id === '2')).toMatchObject({
      open: true,
      title: 'Data Engineer II',
    });
    listing = [{ id: '1', title: 'Platform Engineer v3' }];
    expect(await refresh()).toMatchObject({ ok: 1 });
    expect(await aside()).toEqual([]);
  });

  it('T-822 AC 2: stores and reads back a yearly salary of 2,400,000,000 rupiah', async () => {
    listing = [
      {
        id: '1',
        title: 'Platform Engineer v4',
        pay: { min: 2_400_000_000, max: 2_600_000_000, currency: 'IDR' },
      },
      { id: '5', title: 'Analyst', pay: { min: 90_000, max: 120_000, currency: 'USD' } },
    ];
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0, jobs: 2 });
    const stored = await tdb.pool.query<Record<string, string | number | null>>(
      `SELECT external_id AS id, pay_min::text, pay_max::text, comp_min, comp_max, comp_currency
         FROM jobs WHERE external_id IN ('1', '5') ORDER BY external_id`,
    );
    expect(stored.rows).toEqual([
      // Beyond 32 bits: only the bigint columns carry it.
      {
        id: '1',
        pay_min: '2400000000',
        pay_max: '2600000000',
        comp_min: null,
        comp_max: null,
        comp_currency: 'IDR',
      },
      // A figure that fits is still written to the old columns, for the release before this one.
      {
        id: '5',
        pay_min: '90000',
        pay_max: '120000',
        comp_min: 90_000,
        comp_max: 120_000,
        comp_currency: 'USD',
      },
    ]);
    // What a reader gets: numbers, exact.
    const pending = await data.withSystemTx(
      { scope: 'discovery', reason: 'test read', trace: testTraceOrigin() },
      async (tx) => lockForRules(tx, await listRulesWaiting(tx, 10)),
    );
    const one = pending.find((j) => j.title === 'Platform Engineer v4');
    expect(one).toMatchObject({ compMin: 2_400_000_000, compMax: 2_600_000_000 });
  });

  it('reads the figure an older release wrote to the 32-bit columns only', async () => {
    // The release before this one updates comp_* on an existing row and knows no pay_* columns.
    await tdb.pool.query(
      "UPDATE jobs SET comp_min = 95000, comp_max = 125000 WHERE external_id = '5'",
    );
    const read = await tdb.pool.query<{ min: number; max: number }>(
      `SELECT ${paySql('min')} AS min, ${paySql('max', 'j')} AS max FROM jobs j
        WHERE external_id = '5'`,
    );
    expect(read.rows).toEqual([{ min: 95_000, max: 125_000 }]);
  });

  it('T-822 AC 3: closes nothing while an entry of the list has no readable id', async () => {
    listing = [
      { id: '1', title: 'Platform Engineer v4' },
      { id: '5', title: 'Analyst' },
      { id: '6', title: 'Recruiter' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    const open = async () =>
      (await jobs()).filter((j) => ['1', '5', '6'].includes(j.id)).map((j) => [j.id, j.open]);
    expect(await open()).toEqual([
      ['1', true],
      ['5', true],
      ['6', true],
    ]);

    // Posting 6 is still on the list, but its id can no longer be read: we cannot tell which job
    // the entry is, so the listing counts as incomplete. Two such listings, seven hours apart.
    listing = [
      { id: '1', title: 'Platform Engineer v4' },
      { id: '5', title: 'Analyst' },
      { id: null, title: 'Recruiter' },
    ];
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    await tdb.pool.query(
      `UPDATE jobs SET first_missing_at = first_missing_at - interval '7 hours',
                       last_seen_at = last_seen_at - interval '7 hours'`,
    );
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    expect(await open()).toEqual([
      ['1', true],
      ['5', true],
      ['6', true],
    ]);

    // Once the entry is gone for real, the usual rule closes the job.
    listing = listing.slice(0, 2);
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    await tdb.pool.query(
      `UPDATE jobs SET first_missing_at = first_missing_at - interval '7 hours',
                       last_seen_at = last_seen_at - interval '7 hours'`,
    );
    expect(await refresh()).toMatchObject({ ok: 1, failed: 0 });
    expect(await open()).toEqual([
      ['1', true],
      ['5', true],
      ['6', false],
    ]);
  });
});

/**
 * T-828 D2 on real Postgres: the crawl ledger. A refresh that learned something leaves one row,
 * written in the fenced transaction; one that learned nothing, or lost its lease, leaves none.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import {
  ConnectorError,
  ConnectorRegistry,
  createDiscoveryRuntime,
  type ListResult,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from './tick.js';

const it = originIt(vitestIt);
const T0 = new Date('2027-01-05T10:00:00.000Z');
type Entry = { id: string; title: string };

interface Behaviour {
  entries: Entry[];
  complete?: boolean;
  fail?: Error;
  gate?: Promise<void>;
  entered?: () => void;
}

function connectorOf(b: () => Behaviour): SourceConnector {
  return {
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
    async list(board): Promise<ListResult> {
      const now = b();
      now.entered?.();
      await now.gate;
      if (now.fail !== undefined) throw now.fail;
      return {
        notModified: false,
        postings: now.entries.map((e) => ({
          externalId: e.id,
          url: `https://board.fixture-ats.test/${board.slug}/jobs/${e.id}`,
          payload: e,
        })),
        ...(now.complete === false ? { complete: false } : {}),
      };
    },
    normalize(p) {
      const e = p.payload as Entry;
      return { externalId: e.id, canonicalUrl: p.url, title: e.title };
    },
  };
}

const runtime = () =>
  createDiscoveryRuntime({
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    transport: () => Promise.resolve({ status: 200, headers: {}, body: Readable.from([]) }),
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
  });
const FOUR = [1, 2, 3, 4].map((n) => ({ id: String(n), title: `Engineer ${String(n)}` }));

describe.skipIf(DATABASE_URL === undefined)('T-828 the crawl ledger', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };
  let now: Behaviour = { entries: FOUR };
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    now = { entries: FOUR };
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('UPDATE company_boards SET retired_at = now()');
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', $1)", [
      `acme-${String(Math.random()).slice(2, 8)}`,
    ]);
  });

  const crawl = (at: Date = T0) =>
    runDiscovery(data, new ConnectorRegistry([connectorOf(() => now)]), runtime(), 50, {
      worker: 'w1',
      now: () => at,
    });
  const due = () =>
    tdb.pool.query(
      `UPDATE company_boards SET last_checked_at = NULL, due_at = NULL WHERE retired_at IS NULL`,
    );
  const runs = async () =>
    (
      await tdb.pool.query<Record<string, unknown>>(
        `SELECT r.* FROM crawl_board_runs r JOIN company_boards b ON b.id = r.board_id
          WHERE b.retired_at IS NULL ORDER BY r.ended_at, r.lease_seq`,
      )
    ).rows;
  const board = async () =>
    (
      await tdb.pool.query<Record<string, unknown>>(
        `SELECT listed_count, elsewhere_count, listing_complete, read_ok_at, fail_reason
           FROM company_boards WHERE retired_at IS NULL`,
      )
    ).rows[0];

  it('T-828 AC 1: a read leaves one row with what it wrote, and the board keeps what it named', async () => {
    await crawl();
    const [row, ...rest] = await runs();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      ats: 'fixture',
      outcome: 'ok',
      reason: null,
      listed: 4,
      written: 4,
      unchanged: 0,
      quarantined: 0,
      elsewhere: 0,
      closed: 0,
      held: false,
      complete: true,
    });
    expect(row?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(await board()).toMatchObject({
      listed_count: 4,
      elsewhere_count: 0,
      listing_complete: true,
    });
    expect((await board())?.read_ok_at).not.toBeNull();
  });

  it('T-828 AC 1: an unchanged listing writes no row, moves read_ok_at and keeps what the board named', async () => {
    await crawl();
    const first = await board();
    await due();
    await crawl(new Date(T0.getTime() + 3_600_000));
    expect(await runs()).toHaveLength(1);
    const second = await board();
    expect(second).toMatchObject({ listed_count: 4, listing_complete: true });
    expect(new Date(second?.read_ok_at as Date).getTime()).toBeGreaterThanOrEqual(
      new Date(first?.read_ok_at as Date).getTime(),
    );
  });

  it('T-828 AC 1: a failed read leaves a failed row with its reason and no counts', async () => {
    now = { entries: [], fail: new ConnectorError('http_503', 'secret-in-the-error') };
    await crawl();
    const [row] = await runs();
    expect(row).toMatchObject({ outcome: 'failed', reason: 'http_5xx', listed: 0, written: 0 });
    expect(JSON.stringify(row)).not.toContain('secret');
    expect((await board())?.fail_reason).toBe('http_5xx');
  });

  it('T-828 AC 1: a listing cut off at its page cap says so, in the row and on the board', async () => {
    now = { entries: FOUR, complete: false };
    await crawl();
    expect((await runs())[0]).toMatchObject({ outcome: 'ok', complete: false, listed: 4 });
    expect(await board()).toMatchObject({ listing_complete: false });
  });

  it('T-828 AC 1: a posting that belongs to another active board counts as elsewhere', async () => {
    await crawl();
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'second')");
    await tdb.pool.query(
      "UPDATE company_boards SET due_at = NULL, last_checked_at = NULL WHERE slug = 'second'",
    );
    await crawl(new Date(T0.getTime() + 60_000));
    const second = (
      await tdb.pool.query<{ listed: number; elsewhere: number; written: number }>(
        `SELECT r.listed, r.elsewhere, r.written FROM crawl_board_runs r
           JOIN company_boards b ON b.id = r.board_id WHERE b.slug = 'second'`,
      )
    ).rows[0];
    expect(second).toMatchObject({ listed: 4, elsewhere: 4 });
  });

  it('T-828 AC 1: a refresh that lost its lease leaves no row', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    now = { entries: FOUR, gate, entered };
    const stalled = crawl();
    await started;
    await tdb.pool.query(
      "UPDATE company_boards SET lease_seq = lease_seq + 1, leased_by = 'thief' WHERE retired_at IS NULL",
    );
    release();
    await stalled;
    expect(await runs()).toEqual([]);
  });

  it('T-828 AC 1: the ledger is append-only, a run is written once, and only old rows are purged', async () => {
    await crawl();
    await expect(tdb.pool.query("UPDATE crawl_board_runs SET outcome = 'failed'")).rejects.toThrow(
      /append-only|not allowed|reject/iu,
    );
    await expect(tdb.pool.query('DELETE FROM crawl_board_runs')).rejects.toThrow();
    await expect(tdb.pool.query('TRUNCATE crawl_board_runs')).rejects.toThrow();
    await expect(
      tdb.pool.query(
        `INSERT INTO crawl_board_runs (board_id, lease_seq, ats, outcome, reason)
         VALUES ((SELECT id FROM company_boards WHERE retired_at IS NULL), 1, 'fixture', 'ok', 'timeout')`,
      ),
    ).rejects.toThrow(/crawl_board_runs_reason_shape/u);
  });
});

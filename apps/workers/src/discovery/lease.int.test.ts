/**
 * T-950 §D3 end to end on real Postgres: the discovery tick claims boards under a numbered lease and
 * writes each refresh in one transaction fenced on it. A worker whose lease was taken over writes no
 * posting, closes no job and moves no cadence; a failed renewal aborts its fetch; a listing cut
 * short at a page cap stores its postings but closes nothing (read whole).
 */
import { Readable } from 'node:stream';
import { type DataAccess, type BoardLease } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  type ListResult,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { originIt } from '@autopilot/observability/testing';
import { runDiscovery, type LeaseTimers } from './tick.js';

const it = originIt(vitestIt);
const T0 = new Date('2027-01-05T10:00:00.000Z');
const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);

type Entry = { id: string; title: string };
interface Behaviour {
  list(signal: AbortSignal | undefined): Promise<{ entries: Entry[]; complete?: boolean }>;
}

/** A connector whose listing is whatever the test's behaviour returns. */
function connectorOf(behaviour: Behaviour): SourceConnector {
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
    async list(board, _client, signal): Promise<ListResult> {
      const { entries, complete } = await behaviour.list(signal);
      return {
        notModified: false,
        postings: entries.map((e) => ({
          externalId: e.id,
          url: `https://board.fixture-ats.test/${board.slug}/jobs/${e.id}`,
          payload: e,
        })),
        ...(complete === false ? { complete } : {}),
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
const fixed = (entries: Entry[], complete?: boolean): Behaviour => ({
  list: () => Promise.resolve({ entries, ...(complete === undefined ? {} : { complete }) }),
});
const ENTRIES = [
  { id: '1', title: 'Engineer 1' },
  { id: '2', title: 'Engineer 2' },
  { id: '3', title: 'Engineer 3' },
  { id: '4', title: 'Engineer 4' },
];

/** Timers the test fires by hand, so nothing sleeps. */
function manualTimers(): LeaseTimers & { fire(): void; pending(): number } {
  let next = 0;
  const handles = new Map<number, () => void>();
  return {
    setTimeout: (fn) => {
      next += 1;
      handles.set(next, fn);
      return next;
    },
    clearTimeout: (h) => {
      handles.delete(h as number);
    },
    fire: () => {
      for (const fn of [...handles.values()]) fn();
    },
    pending: () => handles.size,
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-950 leased discovery tick', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme')");
  });

  const run = (
    behaviour: Behaviour,
    options: Parameters<typeof runDiscovery>[4],
  ): ReturnType<typeof runDiscovery> =>
    runDiscovery(data, new ConnectorRegistry([connectorOf(behaviour)]), runtime(), 50, options);
  const board = async () =>
    (
      await tdb.pool.query<{
        lease_seq: string;
        leased_by: string | null;
        failure_count: number;
        health: string | null;
        refresh_interval_s: number;
        listing_hash: string | null;
      }>(
        'SELECT lease_seq::text, leased_by, failure_count, health, refresh_interval_s, listing_hash FROM company_boards',
      )
    ).rows[0];
  const open = async (): Promise<string[]> =>
    (
      await tdb.pool.query<{ title: string }>(
        'SELECT title FROM jobs WHERE closed_at IS NULL ORDER BY title',
      )
    ).rows.map((r) => r.title);
  const makeDue = () =>
    tdb.pool.query(
      'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, listing_hash = NULL, etag = NULL',
    );

  it('T-950 AC 2 refreshes a board under a lease and frees it with the outcome', async () => {
    const summary = await run(fixed(ENTRIES), { worker: 'w1', now: () => T0 });
    expect(summary).toMatchObject({ boards: 1, ok: 1, jobs: 4 });
    expect(await board()).toMatchObject({ lease_seq: '1', leased_by: null, health: 'ok' });
    expect(await open()).toHaveLength(4);
  });

  it('T-950 AC 2 writes nothing for a worker whose lease was taken over', async () => {
    await run(fixed(ENTRIES), { worker: 'w0', now: () => T0 });
    await makeDue();
    const lost: BoardLease[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    // Worker A claims the board at T0, then stalls inside its listing.
    const stalled = run(
      {
        list: async () => {
          entered();
          await gate;
          return {
            entries: [
              { id: '1', title: 'Engineer 1' },
              { id: '9', title: 'Late' },
            ],
          };
        },
      },
      {
        worker: 'worker-a',
        leaseSeconds: 120,
        now: () => T0,
        timers: manualTimers(),
        onLeaseLost: (l) => lost.push(l),
      },
    );
    await started;
    // Past A's lease, worker B takes the board over and commits the whole listing.
    await run(fixed(ENTRIES), { worker: 'worker-b', leaseSeconds: 120, now: () => minutes(3) });
    const afterB = { board: await board(), open: await open() };
    expect(afterB.board).toMatchObject({ lease_seq: '3', leased_by: null, health: 'ok' });
    release();
    await stalled;
    // A's late write was refused: no posting, no closure, no cadence.
    expect(lost.map((l) => [l.seq, l.worker])).toEqual([[2, 'worker-a']]);
    expect(await board()).toEqual(afterB.board);
    expect(await open()).toEqual(afterB.open);
    expect(afterB.open).not.toContain('Late');
    expect((await tdb.pool.query("SELECT 1 FROM jobs WHERE external_id = '9'")).rowCount).toBe(0);
  });

  it('T-950 AC 2 aborts a refresh whose lease cannot be renewed, and writes nothing', async () => {
    const timers = manualTimers();
    const lost: BoardLease[] = [];
    let aborted = false;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const refreshing = run(
      {
        list: (signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
            entered();
          }),
      },
      {
        worker: 'worker-a',
        leaseSeconds: 120,
        now: () => T0,
        timers,
        onLeaseLost: (l) => lost.push(l),
      },
    );
    await started;
    expect(timers.pending()).toBe(1);
    // Another worker took the board over while this one was fetching.
    await tdb.pool.query(
      "UPDATE company_boards SET lease_seq = lease_seq + 1, leased_by = 'thief'",
    );
    timers.fire();
    const summary = await refreshing;
    expect(aborted).toBe(true);
    expect(summary).toMatchObject({ boards: 1, failed: 1, ok: 0 });
    expect(lost).toHaveLength(1);
    // The failure was not recorded against the board: it is the thief's now.
    expect(await board()).toMatchObject({
      lease_seq: '2',
      leased_by: 'thief',
      failure_count: 0,
      health: null,
    });
    expect((await tdb.pool.query('SELECT 1 FROM jobs')).rowCount).toBe(0);
    expect(timers.pending()).toBe(0);
  });

  it('T-950 AC 2 renews a lease that is still ours while the fetch runs', async () => {
    const timers = manualTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const refreshing = run(
      {
        list: async () => {
          entered();
          await gate;
          return { entries: ENTRIES };
        },
      },
      { worker: 'worker-a', leaseSeconds: 120, now: () => T0, timers },
    );
    await started;
    const until = async () =>
      (await tdb.pool.query<{ lease_until: Date }>('SELECT lease_until FROM company_boards'))
        .rows[0]?.lease_until;
    expect(await until()).toEqual(minutes(2));
    timers.fire();
    // The renewal re-arms its timer once it is confirmed.
    await expect.poll(() => timers.pending()).toBe(1);
    release();
    expect(await refreshing).toMatchObject({ ok: 1, jobs: 4 });
    expect(await board()).toMatchObject({ leased_by: null, health: 'ok' });
    expect(timers.pending()).toBe(0);
  });

  it('T-950 read whole: a listing cut short at a page cap stores its postings but closes nothing', async () => {
    await run(fixed(ENTRIES), { worker: 'w1' });
    expect(await open()).toHaveLength(4);
    // A complete listing without job 4 marks it missing; six hours later a second one closes it.
    await makeDue();
    await run(fixed(ENTRIES.slice(0, 3)), { worker: 'w1' });
    await tdb.pool.query(
      "UPDATE jobs SET first_missing_at = first_missing_at - interval '7 hours' WHERE first_missing_at IS NOT NULL",
    );
    // The cut-short listing (job 4 is simply beyond the cap) must not close it.
    await makeDue();
    await run(fixed(ENTRIES.slice(0, 2), false), { worker: 'w1' });
    expect(await open()).toHaveLength(4);
    await makeDue();
    await run(fixed(ENTRIES.slice(0, 3)), { worker: 'w1' });
    expect(await open()).toEqual(['Engineer 1', 'Engineer 2', 'Engineer 3']);
  });

  it('T-824 a refresh that Postgres ends to break a deadlock is written again, whole', async () => {
    await run(fixed(ENTRIES), { worker: 'w1', now: () => T0 });
    await makeDue();
    const touch = (id: string) =>
      rival.query('UPDATE jobs SET ghost_score = 0.5 WHERE external_id = $1', [id]);
    // The duplicate finder's part: it holds the last posting and will want the first one. Its own
    // deadlock check is put off, so Postgres always ends the refresh.
    const rival = await tdb.pool.connect();
    try {
      await rival.query('BEGIN');
      await rival.query("SET LOCAL deadlock_timeout = '1min'");
      await touch('4');
      const renamed = ENTRIES.map((e) => ({ ...e, title: `${e.title} II` }));
      const refreshing = run(fixed(renamed), { worker: 'w1', now: () => minutes(10) });
      const settled = refreshing.catch(() => undefined);
      await expect
        .poll(
          async () =>
            (
              await tdb.pool.query(
                `SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              )
            ).rowCount,
        )
        .toBe(1);
      await touch('1');
      await rival.query('COMMIT');
      await settled;
      expect(await refreshing).toMatchObject({ boards: 1, ok: 1, jobs: 4 });
    } finally {
      rival.release();
    }
    expect(await open()).toEqual(ENTRIES.map((e) => `${e.title} II`));
    expect(await board()).toMatchObject({ leased_by: null, health: 'ok', failure_count: 0 });
  });
});

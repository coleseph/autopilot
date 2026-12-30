/**
 * T-950 §D2 and D6 on real Postgres and a simulated clock: an idle lane wakes on `NOTIFY crawl_due`
 * instead of waiting for its poll, a refresh that outlives its lane's deadline is aborted and fails
 * with the usual backoff, the lane loops never take the reserved `source_finding` lane, and a shared
 * budget that does not answer stops every claim (fail closed).
 */
import { Readable } from 'node:stream';
import { notifyCrawlDue, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import {
  CRAWL_LANES,
  ConnectorRegistry,
  createDiscoveryRuntime,
  type CrawlLane,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt, vi } from 'vitest';
import { currentOrigin } from '@autopilot/observability';
import { originIt } from '@autopilot/observability/testing';
import { runLanes, type LaneEvent } from './lane-loop.js';
import { SimClock } from './sim-clock.js';

const it = originIt(vitestIt);
const T0 = Date.parse('2027-01-05T10:00:00.000Z');

const connector: SourceConnector = {
  ats: 'greenhouse',
  mode: 'api',
  source: {
    key: 'sim_greenhouse',
    name: 'Simulated Greenhouse',
    licenceNote: 'Synthetic test source.',
    terms: {
      v: 1,
      source: 'sim_greenhouse',
      access: 'public_api',
      automatedApply: 'allowed',
      attributionRequired: false,
      rawRetentionDays: 90,
      reviewedAt: '2026-12-19',
    },
  },
  async list(board, client, signal) {
    await client.fetch({ url: `https://boards-api.greenhouse.io/v1/boards/${board.slug}` }, signal);
    return {
      notModified: false,
      postings: [{ externalId: '1', url: `https://example.test/${board.slug}/1`, payload: {} }],
    };
  },
  normalize: (p) => ({ externalId: p.externalId, canonicalUrl: p.url, title: 'Engineer' }),
};

describe.skipIf(DATABASE_URL === undefined)('T-950 lane loops (real Postgres)', () => {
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
  });

  interface Opts {
    hang?: boolean;
    budgetDown?: boolean;
    lanes?: readonly CrawlLane[];
    deadlineSeconds?: number;
    /** Leave the clock out, so the loops run on the real one (the default in production). */
    systemClock?: boolean;
    /** Run the backlog gauge loop (off by default: its minute timer would only add noise). */
    gauge?: boolean;
    /** The data access to run on (a wrapper that fails a query, say). */
    data?: DataAccess;
  }
  function start(sim: SimClock, opts: Opts = {}) {
    const events: LaneEvent[] = [];
    const wakers: (() => void)[] = [];
    const abort = new AbortController();
    const store = {
      hit: () => {
        if (opts.budgetDown === true) return Promise.reject(new Error('down'));
        return Promise.resolve({ count: 1, ttlMs: 1 });
      },
      get: () =>
        opts.budgetDown === true ? Promise.reject(new Error('down')) : Promise.resolve(null),
      set: () => Promise.resolve(),
    };
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      clock: sim.ms,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      sharedBudget: { store, jitterMs: () => 0 },
      transport: async (req) => {
        if (opts.hang === true)
          await new Promise<never>((_, reject) => {
            req.signal.addEventListener('abort', () => {
              reject(req.signal.reason as Error);
            });
          });
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Readable.from([Buffer.from('{}')]),
        };
      },
    });
    let finished = false;
    const run = runLanes({
      data: sim.track(opts.data ?? data),
      registry: new ConnectorRegistry([connector]),
      runtimeFor: () => runtime,
      worker: 'lane-test',
      ...(opts.systemClock === true ? {} : { clock: sim.lane }),
      signal: abort.signal,
      ...(opts.gauge === true ? {} : { gaugeEveryMs: 0 }),
      ...(opts.lanes === undefined ? {} : { lanes: opts.lanes }),
      ...(opts.deadlineSeconds === undefined
        ? {}
        : {
            settings: {
              ...CRAWL_LANES,
              ats_feed: {
                ...CRAWL_LANES.ats_feed,
                slots: 1,
                deadlineSeconds: opts.deadlineSeconds,
              },
            },
          }),
      listen: (wake) => {
        wakers.push(wake);
        return Promise.resolve(undefined);
      },
      onEvent: (e) => events.push(e),
    }).then(() => {
      finished = true;
    });
    return {
      events,
      wake: () => {
        for (const w of wakers) w();
      },
      stop: async () => {
        abort.abort();
        if (opts.systemClock !== true) await sim.run(() => finished, 3_600_000);
        await run;
      },
    };
  }
  const board = async () =>
    (
      await tdb.pool.query<{
        leased_by: string | null;
        failure_count: number;
        health: string | null;
        last_checked_at: Date | null;
      }>(
        'SELECT leased_by, failure_count, health, last_checked_at FROM company_boards ORDER BY ats LIMIT 1',
      )
    ).rows[0];

  it('T-950 wakes an idle lane on NOTIFY crawl_due instead of waiting for its poll', async () => {
    const sim = new SimClock(T0);
    const lane = start(sim, { lanes: ['ats_feed'] });
    await sim.run(() => false, 1_000);
    // The lane is idle and asleep for up to 30 simulated seconds.
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme')");
    const before = sim.nowMs;
    lane.wake();
    await sim.run(() => lane.events.some((e) => e.kind === 'refresh'), 25_000);
    expect(lane.events.filter((e) => e.kind === 'refresh')).toHaveLength(1);
    expect(sim.nowMs - before).toBeLessThan(5_000);
    expect(await board()).toMatchObject({ leased_by: null, health: 'ok' });
    await lane.stop();
  });

  it('T-950 the database sends the notification when a board is added to the registry', async () => {
    const got: string[] = [];
    const listener = await data.listenCrawlDue?.({ onReady: () => got.push('ready') });
    await data.withSystemTx(
      { scope: 'discovery', reason: 'test notify', trace: currentOrigin() },
      (tx) => notifyCrawlDue(tx),
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(got.length).toBeGreaterThanOrEqual(2);
    await listener?.close();
  });

  // The real process has no ambient origin (the test `it` above opens one): the idle poll and the
  // gauge sample each open their own system trace, or the first idle lane ended every loop.
  vitestIt('T-950 an idle lane and the gauge need no ambient trace', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'no-span')");
    // A board in a lane this run does not work, checked just now: the gauge always has a row to
    // report, whether or not the lane's own board is leased at the moment of the sample.
    await tdb.pool.query(
      "INSERT INTO company_boards (ats, slug, last_checked_at) VALUES ('zz-site', 'idle', now())",
    );
    const lane = start(new SimClock(T0), { lanes: ['ats_feed'], systemClock: true, gauge: true });
    await vi.waitFor(
      () => {
        expect(lane.events.some((e) => e.kind === 'backlog')).toBe(true);
        expect(lane.events.some((e) => e.kind === 'refresh')).toBe(true);
      },
      { timeout: 20_000 },
    );
    await lane.stop();
  });

  it('T-950 runs on the system clock when none is given: a due board is refreshed and abort stops the loops', async () => {
    await tdb.pool.query(
      "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'real-time')",
    );
    // A board in a lane this run does not work, checked just now: the gauge always has a row to
    // report, whether or not the lane's own board is leased at the moment of the sample.
    await tdb.pool.query(
      "INSERT INTO company_boards (ats, slug, last_checked_at) VALUES ('zz-site', 'idle', now())",
    );
    const lane = start(new SimClock(T0), {
      lanes: ['ats_feed'],
      systemClock: true,
      gauge: true,
    });
    await vi.waitFor(
      () => {
        expect(lane.events.some((e) => e.kind === 'refresh')).toBe(true);
      },
      { timeout: 20_000 },
    );
    await lane.stop();
    expect(await board()).toMatchObject({ leased_by: null, health: 'ok' });
    // The gauge loop sampled the backlog at the start.
    await vi.waitFor(() => {
      const lanes = lane.events.flatMap((e) => (e.kind === 'backlog' ? [e.backlog.lane] : []));
      expect(lanes).toContain('company_site');
    });
  });

  it('T-950 a failing gauge query is reported and retried, and the lanes keep running', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'gauge')");
    const sim = new SimClock(T0);
    let calls = 0;
    const flaky: DataAccess & { close(): Promise<void> } = Object.assign(Object.create(data), {
      withSystemTx: (opts: { reason: string }, fn: never) => {
        if (opts.reason === 'lane backlog' && (calls += 1) === 1)
          return Promise.reject(new Error('gauge query failed'));
        return (data.withSystemTx as (o: unknown, f: unknown) => Promise<unknown>)(opts, fn);
      },
    }) as DataAccess & { close(): Promise<void> };
    const lane = start(sim, { lanes: ['ats_feed'], gauge: true, data: flaky });
    await sim.run(() => lane.events.some((e) => e.kind === 'refresh'), 5_000);
    await sim.run(() => lane.events.some((e) => e.kind === 'backlog'), 120_000);
    expect(lane.events.some((e) => e.kind === 'gauge_error')).toBe(true);
    expect(lane.events.some((e) => e.kind === 'refresh')).toBe(true);
    await lane.stop();
  });

  it('T-950 ends a refresh at its lane deadline with a failed outcome and the usual backoff', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme')");
    const sim = new SimClock(T0);
    const lane = start(sim, { hang: true, lanes: ['ats_feed'], deadlineSeconds: 30 });
    await sim.run(() => lane.events.some((e) => e.kind === 'timeout'), 120_000);
    await sim.run(() => lane.events.some((e) => e.kind === 'refresh'), 5_000);
    expect(lane.events.find((e) => e.kind === 'timeout')).toMatchObject({ lane: 'ats_feed' });
    expect(lane.events.find((e) => e.kind === 'refresh')).toMatchObject({ outcome: 'failed' });
    expect(sim.nowMs - T0).toBeGreaterThanOrEqual(30_000);
    expect(await board()).toMatchObject({ leased_by: null, failure_count: 1, health: 'failing' });
    await lane.stop();
  });

  it('T-950 never claims a source_finding board: the lane is reserved until T-971', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme')");
    await tdb.pool.query("UPDATE company_boards SET crawl_lane = 'source_finding'");
    const sim = new SimClock(T0);
    const lane = start(sim);
    await sim.run(() => false, 120_000);
    expect(lane.events.filter((e) => e.kind === 'refresh')).toEqual([]);
    expect((await board())?.last_checked_at).toBeNull();
    await lane.stop();
  });

  it('T-950 claims nothing while the shared budget does not answer (fail closed)', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme')");
    const sim = new SimClock(T0);
    const lane = start(sim, { budgetDown: true, lanes: ['ats_feed'] });
    await sim.run(() => false, 120_000);
    expect(lane.events.filter((e) => e.kind === 'refresh')).toEqual([]);
    expect((await board())?.last_checked_at).toBeNull();
    await lane.stop();
  });
});

/**
 * T-950 AC 1 and AC 3 on real Postgres and a simulated clock. The lane loops, the host limiter, the
 * shared budget and the lease renewals all read one simulated clock (sim-clock.ts); the fake hosts
 * answer after latencies drawn per host class, and log every arrival. Three in-process workers,
 * each with its own pool and worker id, claim from the same table. The budget check reads the fake
 * transport's own log of arrivals, not the limiter's counters.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import {
  budgetFor,
  ConnectorRegistry,
  createDiscoveryRuntime,
  hostClass,
  laneOf,
  type CrawlLane,
  type DiscoveryRuntime,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { originIt } from '@autopilot/observability/testing';
import { runLanes, type LaneEvent } from './lane-loop.js';
import { SimClock } from './sim-clock.js';

const it = originIt(vitestIt);
const T0 = Date.parse('2027-01-05T10:00:00.000Z');
const HOUR = 3_600_000;
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
/** The seeded registry's mix (packages/sources/src/core/capacity.ts): 9,000 boards. */
const MIX: readonly (readonly [string, number])[] = [
  ['greenhouse', 4_500],
  ['lever', 2_000],
  ['ashby', 1_200],
  ['smartrecruiters', 600],
  ['workable', 500],
  ['recruitee', 200],
];
const ATS_FEED = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'] as const;

/** A small seeded generator, so a run is the same every time. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Latency in ms: lognormal with the given median and p95 (design section 5, AC 1). */
function latency(random: () => number, median: number, p95: number): number {
  const sigma = Math.log(p95 / median) / 1.645;
  const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return Math.round(median * Math.exp(sigma * z));
}

function connectorFor(ats: string): SourceConnector {
  return {
    ats,
    mode: 'api',
    source: {
      key: `sim_${ats}`,
      name: `Simulated ${ats}`,
      licenceNote: 'Synthetic test source.',
      terms: {
        v: 1,
        source: `sim_${ats}`,
        access: 'public_api',
        automatedApply: 'allowed',
        attributionRequired: false,
        rawRetentionDays: 90,
        reviewedAt: '2026-12-19',
      },
    },
    async list(board, client, signal) {
      const host = board.ats === 'recruitee' ? `${board.slug}.recruitee.com` : hostOf(board.ats);
      await client.fetch({ url: `https://${host}/boards/${board.slug}` }, signal);
      return {
        notModified: false,
        postings: [
          {
            externalId: `${board.slug}-1`,
            url: `https://${host}/${board.slug}/1`,
            payload: { id: `${board.slug}-1` },
          },
        ],
      };
    },
    normalize(p, board) {
      return { externalId: p.externalId, canonicalUrl: p.url, title: `Engineer at ${board.slug}` };
    },
  };
}

const HOSTS: Readonly<Record<string, string>> = {
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
  smartrecruiters: 'api.smartrecruiters.com',
  workable: 'apply.workable.com',
};
const hostOf = (ats: string): string => HOSTS[ats] ?? 'unknown.test';

interface Arrival {
  readonly host: string;
  readonly at: number;
}

describe.skipIf(DATABASE_URL === undefined)(
  'T-950 lanes on a simulated clock (real Postgres)',
  () => {
    let tdb: TestDatabase;
    const pools: (DataAccess & { close(): Promise<void> })[] = [];
    let login = '';
    beforeAll(async () => {
      tdb = await createTestDatabase();
      for (let i = 0; i < 3; i += 1) pools.push(await loginDataAccess(tdb, 'worker', { max: 8 }));
      login = new URL(await tdb.loginUrl('worker')).username;
    });
    afterAll(async () => {
      for (const p of pools) await p.close();
      await tdb.drop();
    });
    beforeEach(async () => {
      await tdb.pool.query('DELETE FROM jobs');
      await tdb.pool.query('DELETE FROM crawl_host_holds');
      await tdb.pool.query('DELETE FROM company_boards');
    });

    const seed = (ats: string, n: number): Promise<unknown> =>
      tdb.pool.query(
        `INSERT INTO company_boards (ats, slug)
         SELECT $1, $1 || '-' || g FROM generate_series(1, $2::int) g`,
        [ats, n],
      );

    interface Rig {
      readonly sim: SimClock;
      readonly arrivals: Arrival[];
      readonly refreshes: { lane: CrawlLane; at: number; outcome: string }[];
      readonly hanging: { count: number };
      start(workers: number, lanes: readonly CrawlLane[]): { stop(): Promise<void> };
    }

    function rig(opts: { hangCompany?: boolean; seed?: number } = {}): Rig {
      const sim = new SimClock(T0);
      const random = rng(opts.seed ?? 7);
      const arrivals: Arrival[] = [];
      const refreshes: Rig['refreshes'] = [];
      const hanging = { count: 0 };
      const store = new MemoryKv(() => sim.nowMs);
      const registry = new ConnectorRegistry([
        ...ATS_FEED.map(connectorFor),
        connectorFor('recruitee'),
      ]);
      const runtimeFor = (): DiscoveryRuntime =>
        createDiscoveryRuntime({
          userAgent: UA,
          clock: sim.ms,
          resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
          sharedBudget: { store, jitterMs: () => 0 },
          transport: async (req) => {
            const host = req.url.hostname;
            arrivals.push({ host, at: sim.nowMs });
            if (opts.hangCompany === true && host.endsWith('.recruitee.com')) {
              hanging.count += 1;
              try {
                await new Promise<never>((_, reject) => {
                  req.signal.addEventListener('abort', () => {
                    reject(req.signal.reason as Error);
                  });
                });
              } finally {
                hanging.count -= 1;
              }
            }
            const ats = hostClass(host) === 'ats_api';
            await sim.ms.sleep(ats ? latency(random, 400, 2000) : latency(random, 1200, 6000));
            return {
              status: 200,
              headers: { 'content-type': 'application/json' },
              body: Readable.from([Buffer.from('{}')]),
            };
          },
        });
      return {
        sim,
        arrivals,
        refreshes,
        hanging,
        start(workers, lanes) {
          const abort = new AbortController();
          const runs = Array.from({ length: workers }, (_, i) =>
            runLanes({
              data: sim.track(pools[i] as DataAccess),
              registry,
              runtimeFor,
              lanes,
              worker: `sim-worker-${String(i)}`,
              clock: sim.lane,
              signal: abort.signal,
              gaugeEveryMs: 0,
              onEvent: (e: LaneEvent) => {
                if (e.kind === 'refresh')
                  refreshes.push({ lane: e.lane, at: sim.nowMs, outcome: e.outcome });
              },
            }),
          );
          let finished = false;
          const all = Promise.all(runs).then(() => {
            finished = true;
          });
          return {
            stop: async () => {
              abort.abort();
              await sim.run(() => finished, HOUR);
              await all;
            },
          };
        },
      };
    }

    const count = (r: Rig, lane: CrawlLane): number =>
      r.refreshes.filter((x) => x.lane === lane).length;

    it('T-950 AC 1 refreshes 2,000 of 9,000 due boards in one simulated hour within every host budget', async () => {
      for (const [ats, n] of MIX) await seed(ats, n);
      const total = (
        await tdb.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM company_boards')
      ).rows[0]?.n;
      expect(total).toBe(9_000);
      const r = rig();
      const running = r.start(3, ['ats_feed', 'company_site']);
      await r.sim.run(() => r.refreshes.length >= 2_000, HOUR);
      const elapsed = r.sim.nowMs - T0;
      await running.stop();
      expect(r.refreshes.length).toBeGreaterThanOrEqual(2_000);
      expect(elapsed).toBeLessThanOrEqual(HOUR);
      expect(r.refreshes.every((x) => x.outcome === 'ok')).toBe(true);
      // Every refreshed board is stored, and its lease is free.
      const boards = (
        await tdb.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM company_boards WHERE last_checked_at IS NOT NULL AND leased_by IS NULL AND health = $1',
          ['ok'],
        )
      ).rows[0]?.n;
      expect(boards).toBeGreaterThanOrEqual(2_000);
      // The fake hosts' own log: no host over its window or hourly budget.
      const perWindow = new Map<string, number>();
      const perHour = new Map<string, number>();
      for (const a of r.arrivals) {
        const b = budgetFor(a.host);
        const w = `${a.host}|${String(Math.floor(a.at / b.windowMs))}`;
        perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
        const h = `${a.host}|${String(Math.floor(a.at / HOUR))}`;
        perHour.set(h, (perHour.get(h) ?? 0) + 1);
      }
      for (const [key, n] of perWindow)
        expect(n, key).toBeLessThanOrEqual(budgetFor(key.split('|')[0] as string).perWindow);
      for (const [key, n] of perHour)
        expect(n, key).toBeLessThanOrEqual(budgetFor(key.split('|')[0] as string).perHour);
      expect(r.arrivals.length).toBeGreaterThan(2_000);
    }, 300_000);

    it('T-950 AC 3 a lane whose hosts all hang does not slow the others, and holds no connection', async () => {
      for (const ats of ['greenhouse', 'lever', 'ashby']) await seed(ats, 500);
      await seed('recruitee', 300);
      expect(laneOf('recruitee')).toBe('company_site');

      const measure = async (hang: boolean): Promise<{ atsMs: number; rig: Rig }> => {
        await tdb.pool.query('DELETE FROM jobs');
        await tdb.pool.query(
          'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL, listing_hash = NULL, etag = NULL, failure_count = 0, health = NULL, lease_until = NULL, leased_by = NULL',
        );
        const r = rig({ hangCompany: hang });
        const running = r.start(2, ['ats_feed', 'company_site']);
        await r.sim.run(() => count(r, 'ats_feed') >= 1_500, HOUR);
        const atsMs = r.sim.nowMs - T0;
        expect(count(r, 'ats_feed')).toBe(1_500);
        if (hang) {
          // The company hosts are still hanging: look at the database while they do.
          const looked = await r.sim.runUntilQuiet(async () => {
            if (r.hanging.count === 0) return false;
            const open = (
              await tdb.pool.query<{ n: number }>(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND state <> 'idle'",
                [login],
              )
            ).rows[0]?.n;
            expect(open).toBe(0);
            return true;
          }, HOUR);
          expect(looked).toBe(true);
        }
        await running.stop();
        return { atsMs, rig: r };
      };

      const baseline = await measure(false);
      const hung = await measure(true);
      // No lane-other slot waited on the hung lane: the ats_feed hour is within 10% of the baseline.
      expect(hung.atsMs).toBeLessThanOrEqual(baseline.atsMs * 1.1);
      // The hung boards ended at their deadline with a failed outcome, none succeeded.
      const company = hung.rig.refreshes.filter((x) => x.lane === 'company_site');
      expect(company.length).toBeGreaterThan(0);
      expect(company.every((x) => x.outcome === 'failed')).toBe(true);
      const early = hung.rig.refreshes.filter((x) => x.lane === 'ats_feed')[0];
      expect(early).toBeDefined();
    }, 300_000);

    it("T-823 AC 1 claims every other host's boards within a minute while one host is saturated", async () => {
      // Greenhouse has 3,000 boards due and is first in due order: at 2 requests a second it is
      // saturated for 25 minutes. Twenty boards of each other hiring system are due as well.
      await seed('greenhouse', 3_000);
      const others = ATS_FEED.filter((a) => a !== 'greenhouse');
      for (const ats of others) await seed(ats, 20);
      const r = rig();
      const running = r.start(1, ['ats_feed']);
      await r.sim.run(() => r.sim.nowMs - T0 >= 60_000, HOUR);
      await running.stop();
      const within = (host: string): number =>
        r.arrivals.filter((a) => a.host === host && a.at - T0 <= 60_000).length;
      for (const ats of others) expect(within(hostOf(ats)), ats).toBe(20);
      // The saturated host is still read at the full rate of one worker (the in-process limiter
      // spaces one worker's starts on a host a second apart): fairness costs it nothing.
      expect(within(hostOf('greenhouse'))).toBeGreaterThanOrEqual(55);
      expect(r.refreshes.every((x) => x.outcome === 'ok')).toBe(true);
    }, 300_000);
  },
);

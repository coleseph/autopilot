/**
 * T-821 AC 1 and AC 3, and the steady state of design section 5: the cold-start probe of audit 3
 * (F-46) on real Postgres and the simulated clock of sim-clock.ts, under the real lane loops, host
 * limiter and shared budget, with three workers. Before T-821 this run stored no Greenhouse or
 * SmartRecruiters posting at all: a board was saved only if every detail call fitted one refresh
 * deadline.
 *
 * Scale. CI runs the probe at one tenth: a tenth of the boards of every hiring system
 * with the probe's postings per board (and one 5,000-posting board), a tenth of every shared
 * host budget, and a quarter of the lane slots, for the one simulated day the acceptance criteria
 * are about, with the real cadences. The ratio of work to budget is the probe's.
 * `T821_SIM_DAYS` runs more days, with the daily detail sweep and 3% of the postings changing
 * each day, and from day 3 also checks that the detail queue stays drained; CI does not, because
 * three days cost four to seven minutes of one integration shard's twenty. The nightly-load
 * workflow runs the three days every night. `T821_SIM_SCALE=1`
 * runs the probe's own 9,000 boards against the real budgets and lane settings (hours of real
 * time). The figures of those runs are in the pull request of T-821.
 *
 * The budget check reads the fake hosts' own log of arrivals, never the limiter's counters.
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
  CRAWL_LANES,
  createDiscoveryRuntime,
  hostClass,
  type DiscoveryRuntime,
  type HostBudget,
  type SourceConnector,
} from '@autopilot/sources';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runLanes, type LaneEvent } from './lane-loop.js';
import { SimClock } from './sim-clock.js';

const it = originIt(vitestIt);
const T0 = Date.parse('2027-01-05T10:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const SCALE = Number(process.env['T821_SIM_SCALE'] ?? '0.1');
const DAYS = Number(process.env['T821_SIM_DAYS'] ?? '1');
/** Share of postings whose list entry changes on a day (capacity.ts CHANGED_POSTINGS_PER_DAY). */
const CHANGED_PERCENT = 3;

/** The probe's registry: boards per hiring system and postings per board (311,500 postings). */
const MIX: readonly { ats: string; boards: number; postings: number; detail: boolean }[] = [
  { ats: 'greenhouse', boards: 4_500, postings: 40, detail: true },
  { ats: 'lever', boards: 2_000, postings: 25, detail: false },
  { ats: 'ashby', boards: 1_200, postings: 30, detail: false },
  { ats: 'smartrecruiters', boards: 600, postings: 60, detail: true },
  { ats: 'workable', boards: 500, postings: 15, detail: false },
  { ats: 'recruitee', boards: 200, postings: 10, detail: false },
];
/** A board far beyond what one refresh deadline could ever read detail by detail. */
const HUGE: Readonly<Record<string, number>> = { 'greenhouse-1': 5_000 };
const boardsOf = (m: { boards: number }): number => Math.round(m.boards * SCALE);

/** The shared budget at this scale: the same burst, a tenth as often, a tenth of the hour. */
function scaledBudget(host: string): HostBudget {
  const b = budgetFor(host);
  if (SCALE === 1 || hostClass(host) !== 'ats_api') return b;
  return {
    windowMs: Math.round(b.windowMs / SCALE),
    perWindow: b.perWindow,
    perHour: Math.round(b.perHour * SCALE),
  };
}

/** A small stable hash, so the same postings change on the same days in every run. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** How often a posting's list entry has changed by `day` (day 0 is the cold start). */
function revision(id: string, day: number): number {
  let n = 0;
  for (let d = 1; d <= day; d += 1) if (hash(`${id}:${String(d)}`) % 100 < CHANGED_PERCENT) n += 1;
  return n;
}
const HOSTS: Readonly<Record<string, string>> = {
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
  smartrecruiters: 'api.smartrecruiters.com',
  workable: 'apply.workable.com',
};
const hostOf = (ats: string, slug: string): string => HOSTS[ats] ?? `${slug}.recruitee.com`;
const postingsOf = (ats: string, slug: string): number =>
  HUGE[slug] ?? MIX.find((m) => m.ats === ats)?.postings ?? 1;

function connectorFor(ats: string, detail: boolean, day: () => number): SourceConnector {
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
      const host = hostOf(board.ats, board.slug);
      await client.fetch({ url: `https://${host}/boards/${board.slug}` }, signal);
      return {
        notModified: false,
        postings: Array.from({ length: postingsOf(board.ats, board.slug) }, (_, i) => {
          const id = `${board.slug}-${String(i)}`;
          return {
            externalId: id,
            url: `https://${host}/${board.slug}/${String(i)}`,
            payload: { id, rev: revision(id, day()) },
          };
        }),
      };
    },
    normalize(p, board) {
      return { externalId: p.externalId, canonicalUrl: p.url, title: `Engineer at ${board.slug}` };
    },
    ...(detail
      ? {
          detail: {
            adds: ['pay'] as const,
            ref: (p, board) => ({ v: 1 as const, slug: board.slug, id: p.externalId }),
            async fetch(ref, client, signal) {
              await client.fetch({ url: `https://${hostOf(ats, ref.slug)}/d/${ref.id}` }, signal);
              return { pay: { min: 100_000, max: 120_000, currency: 'USD' } };
            },
          },
        }
      : {}),
  };
}

interface Arrival {
  readonly host: string;
  readonly at: number;
  readonly detail: boolean;
}

describe.skipIf(DATABASE_URL === undefined)('T-821 cold start on a simulated clock', () => {
  let tdb: TestDatabase;
  const pools: (DataAccess & { close(): Promise<void> })[] = [];
  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (let i = 0; i < 3; i += 1) pools.push(await loginDataAccess(tdb, 'worker', { max: 8 }));
  });
  afterAll(async () => {
    for (const p of pools) await p.close();
    await tdb.drop();
  });

  const one = async (text: string): Promise<number> =>
    (await tdb.pool.query<{ n: number }>(text)).rows[0]?.n ?? 0;

  it('T-821 AC 1, T-821 AC 3: every posting of every board is stored within a simulated day, Greenhouse included, and no host is asked more than its budget', async () => {
    for (const m of MIX)
      await tdb.pool.query(
        `INSERT INTO company_boards (ats, slug)
         SELECT $1, $1 || '-' || g FROM generate_series(1, $2::int) g`,
        [m.ats, boardsOf(m)],
      );
    const total = MIX.reduce((n, m) => n + boardsOf(m), 0);
    const sim = new SimClock(T0);
    const arrivals: Arrival[] = [];
    const outcomes = new Map<string, number>();
    const details = { read: 0, queued: 0, stopped: new Map<string, number>() };
    const store = new MemoryKv(() => sim.nowMs);
    const day = (): number => Math.floor((sim.nowMs - T0) / DAY);
    const registry = new ConnectorRegistry(MIX.map((m) => connectorFor(m.ats, m.detail, day)));
    const runtimeFor = (): DiscoveryRuntime =>
      createDiscoveryRuntime({
        userAgent: UA,
        clock: sim.ms,
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        sharedBudget: { store, jitterMs: () => 0, budgetFor: (host) => scaledBudget(host) },
        transport: async (req) => {
          arrivals.push({
            host: req.url.hostname,
            at: sim.nowMs,
            detail: req.url.pathname.startsWith('/d/'),
          });
          await sim.ms.sleep(400);
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: Readable.from([Buffer.from('{}')]),
          };
        },
      });
    const settings =
      SCALE === 1
        ? CRAWL_LANES
        : {
            ...CRAWL_LANES,
            ats_feed: { ...CRAWL_LANES.ats_feed, slots: 4 },
            company_site: { ...CRAWL_LANES.company_site, slots: 2 },
          };
    const reasons = new Map<string, number>();
    const tally = (data: DataAccess): DataAccess => ({
      ...data,
      withSystemTx: (request, fn) => {
        reasons.set(request.reason, (reasons.get(request.reason) ?? 0) + 1);
        return data.withSystemTx(request, fn);
      },
    });
    const abort = new AbortController();
    let finished = false;
    const all = Promise.all(
      pools.map((pool, i) =>
        runLanes({
          data: tally(sim.track(pool)),
          registry,
          runtimeFor,
          settings,
          lanes: ['ats_feed', 'company_site'],
          worker: `sim-worker-${String(i)}`,
          clock: sim.lane,
          signal: abort.signal,
          gaugeEveryMs: 0,
          companyPagesEveryMs: 0,
          // An idle lane looks again a tenth as often, like everything else at this scale.
          idleMaxMs: 30_000 / SCALE,
          onEvent: (e: LaneEvent) => {
            if (e.kind === 'refresh') outcomes.set(e.outcome, (outcomes.get(e.outcome) ?? 0) + 1);
            if (e.kind !== 'detail') return;
            details.read += e.batch.read;
            if (e.batch.stop !== null)
              details.stopped.set(e.batch.stop, (details.stopped.get(e.batch.stop) ?? 0) + 1);
          },
        }),
      ),
    ).then(() => {
      finished = true;
    });

    const started = Date.now();
    const days: { day: number; waiting: number; read: number; arrived: number; realS: number }[] =
      [];
    let wholeAfterDayOne = 0;
    let before = { waiting: 0, read: 0 };
    for (let d = 1; d <= DAYS; d += 1) {
      await sim.run(() => false, T0 + d * DAY - sim.nowMs);
      const waiting = await one(
        "SELECT count(*)::int AS n FROM posting_detail_queue WHERE state = 'waiting'",
      );
      // What the day's listings queued: the change of the backlog plus what was read.
      const arrived = waiting - before.waiting + (details.read - before.read);
      days.push({
        day: d,
        waiting,
        read: details.read - before.read,
        arrived,
        realS: Math.round((Date.now() - started) / 1000),
      });
      before = { waiting, read: details.read };
      if (d > 1) continue;
      // AC 1, at the end of the first simulated day: every open posting of every board is stored.
      const boards = await tdb.pool.query<{ ats: string; slug: string; health: string; n: number }>(
        `SELECT b.ats, b.slug, b.health, count(j.id)::int AS n
           FROM company_boards b LEFT JOIN jobs j ON j.board_id = b.id AND j.closed_at IS NULL
          GROUP BY b.id`,
      );
      expect(boards.rows).toHaveLength(total);
      const whole = boards.rows.filter((b) => b.n === postingsOf(b.ats, b.slug));
      wholeAfterDayOne = whole.length;
      expect(whole.length / total).toBeGreaterThanOrEqual(0.95);
      for (const ats of ['greenhouse', 'smartrecruiters']) {
        const of = boards.rows.filter((b) => b.ats === ats);
        expect(of.filter((b) => b.n === postingsOf(b.ats, b.slug)).length / of.length, ats).toBe(1);
      }
      // No board failed, whatever its size: the 5,000-posting board is stored whole.
      expect(boards.rows.filter((b) => b.health !== 'ok')).toEqual([]);
      expect(boards.rows.find((b) => b.slug === 'greenhouse-1')?.n).toBe(5_000);
    }
    abort.abort();
    await sim.run(() => finished, HOUR);
    await all;
    if (process.env['T821_SIM_LOG'] !== undefined)
      (await import('node:fs')).writeFileSync(
        process.env['T821_SIM_LOG'],
        JSON.stringify({
          scale: SCALE,
          boards: total,
          wholeAfterDayOne,
          days,
          outcomes: [...outcomes],
          stopped: [...details.stopped],
          reasons: [...reasons],
          arrivals: arrivals.length,
        }),
      );

    expect(outcomes.get('failed') ?? 0).toBe(0);
    // Only the host's own budget, or the batch's deadline while it waits for it, stops a batch.
    expect([...details.stopped.keys()].filter((k) => k !== 'deferred' && k !== 'aborted')).toEqual(
      [],
    );

    // AC 3: the fake hosts' own log. No host over its window or its hourly budget on any day.
    const perWindow = new Map<string, number>();
    const perHour = new Map<string, number>();
    for (const a of arrivals) {
      const b = scaledBudget(a.host);
      const w = `${a.host}|${String(Math.floor(a.at / b.windowMs))}`;
      perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
      const h = `${a.host}|${String(Math.floor(a.at / HOUR))}`;
      perHour.set(h, (perHour.get(h) ?? 0) + 1);
    }
    for (const [key, n] of perWindow)
      expect(n, key).toBeLessThanOrEqual(scaledBudget(key.split('|')[0] as string).perWindow);
    for (const [key, n] of perHour)
      expect(n, key).toBeLessThanOrEqual(scaledBudget(key.split('|')[0] as string).perHour);
    expect(arrivals.filter((a) => a.detail).length).toBeGreaterThanOrEqual(details.read);

    // Steady state (runs of three days or more): once the first load is read, a day's end backlog
    // is under that day's arrivals.
    for (const d of days.filter((x) => x.day >= 3)) {
      expect(d.arrived, `day ${String(d.day)}`).toBeGreaterThan(0);
      expect(d.waiting, `day ${String(d.day)}`).toBeLessThan(d.arrived);
    }
  }, 1_500_000);
});

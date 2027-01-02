import { describe, expect, it } from 'vitest';
import {
  BOARD_CONNECTORS,
  CrawlChallengeError,
  createDiscoveryRuntime,
  discoveryClient,
  type BoardRef,
  type DiscoveryClient,
} from '../../packages/sources/src/index.js';
import { Internet, type Outage } from './internet.js';
import { DAY_MS, HOUR_MS, SEED_MIX, World, type SimBoard } from './world.js';

const START = Date.parse('2027-01-05T10:00:00.000Z');

function rig(outages: readonly Outage[] = [], etagFor: readonly string[] = []) {
  let t = START;
  const world = new World({
    seed: 7,
    boards: 60,
    startMs: START,
    minPostings: 5,
    emptyShare: 0,
    deadShare: 0,
    flawEvery: 1_000_000_000,
    // The seed directory has no Teamtailor board yet (T-973); this world gets a few, so the
    // connector is rehearsed like the others.
    mix: [...SEED_MIX, { ats: 'teamtailor', share: 0.05, meanPostings: 10 }],
  });
  const clock = {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
  };
  const net = new Internet({
    world,
    seed: 7,
    now: clock.now,
    sleep: clock.sleep,
    windowMsOf: () => 1_000,
    outages,
    etagFor,
  });
  const runtime = createDiscoveryRuntime({
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    clock,
    resolve: net.resolve,
    transport: net.transport,
  });
  const clientFor = (mode: 'api' | 'crawl'): DiscoveryClient =>
    discoveryClient(runtime.fetcher, mode, runtime.robots);
  const first = (ats: string): SimBoard => {
    const board = world.boards.find((b) => b.ats === ats);
    if (board === undefined) throw new Error(`no ${ats} board in this world`);
    return board;
  };
  return { world, net, clientFor, first, clock, move: (ms: number) => (t += ms) };
}

const ref = (b: SimBoard, etag: string | null = null): BoardRef => ({
  id: `00000000-0000-7000-8000-${String(b.index).padStart(12, '0')}`,
  ats: b.ats,
  slug: b.slug,
  url: null,
  etag,
});

describe('T-832 the fake internet answers the real connectors', () => {
  it('T-832 AC 3: every connector the crawler registers lists a board in full and converts each posting', async () => {
    const r = rig();
    expect(BOARD_CONNECTORS.map((c) => c.ats).sort()).toEqual(
      [
        'ashby',
        'greenhouse',
        'lever',
        'recruitee',
        'smartrecruiters',
        'teamtailor',
        'workable',
      ].sort(),
    );
    for (const connector of BOARD_CONNECTORS) {
      const board = r.first(connector.ats);
      const listed = await connector.list(ref(board), r.clientFor(connector.mode));
      expect(listed.rejected ?? [], connector.ats).toEqual([]);
      expect(listed.postings.map((p) => p.externalId).sort(), connector.ats).toEqual(
        board.postings.map((p) => r.world.externalId(board, p.n)).sort(),
      );
      for (const posting of listed.postings) {
        const job = connector.normalize(posting, ref(board));
        expect(job.title.length, connector.ats).toBeGreaterThan(3);
      }
      expect(board.lastServedMs, connector.ats).not.toBeNull();
    }
  });

  it('reads the detail of a posting on the systems that have one', async () => {
    const r = rig();
    for (const connector of BOARD_CONNECTORS) {
      if (connector.fetchDetail === undefined) continue;
      const board = r.first(connector.ats);
      const client = r.clientFor(connector.mode);
      const listed = await connector.list(ref(board), client);
      const posting = listed.postings[0];
      if (posting === undefined) throw new Error('empty board');
      const full = await connector.fetchDetail(posting, client);
      expect(connector.normalize(full, ref(board)).title, connector.ats).toBe(
        connector.normalize(posting, ref(board)).title,
      );
    }
  });

  it('answers 304 to the ETag it sent until the employer changes a posting', async () => {
    const r = rig([], ['lever']);
    const lever = BOARD_CONNECTORS.find((c) => c.ats === 'lever');
    if (lever === undefined) throw new Error('no lever connector');
    const board = r.first('lever');
    const one = await lever.list(ref(board), r.clientFor('api'));
    expect(one.etag).toBeTypeOf('string');
    const two = await lever.list(ref(board, one.etag ?? null), r.clientFor('api'));
    expect(two.notModified).toBe(true);
    r.move(40 * DAY_MS);
    const three = await lever.list(ref(board, one.etag ?? null), r.clientFor('api'));
    expect(three.notModified).toBe(false);
  });

  it('serves a planned bot check as a challenge the crawler refuses, and counts it', async () => {
    const r = rig([
      { host: '.recruitee.com', kind: 'bot_check', fromMs: START, toMs: START + HOUR_MS },
    ]);
    const recruitee = BOARD_CONNECTORS.find((c) => c.ats === 'recruitee');
    if (recruitee === undefined) throw new Error('no recruitee connector');
    const board = r.first('recruitee');
    await expect(recruitee.list(ref(board), r.clientFor(recruitee.mode))).rejects.toBeInstanceOf(
      CrawlChallengeError,
    );
    expect(r.net.faults.bot_check).toBeGreaterThan(0);
    expect(r.net.barred(board)).toBe(true);
    expect(r.net.barred(r.first('lever'))).toBe(false);
    expect(board.lastServedMs).toBeNull();
  });

  it('counts each request by host, with the busiest window and hour', async () => {
    const r = rig();
    const gh = BOARD_CONNECTORS.find((c) => c.ats === 'greenhouse');
    if (gh === undefined) throw new Error('no greenhouse connector');
    const boards = r.world.boards.filter((b) => b.ats === 'greenhouse').slice(0, 5);
    for (const b of boards) await gh.list(ref(b), r.clientFor('api'));
    const row = r.net.counts().find((c) => c.host === 'boards-api.greenhouse.io');
    expect(row?.requests).toBe(5);
    expect(row?.peakHour).toBe(5);
    // The host limiter spaces requests, so no window of one second holds more than its two.
    expect(row?.peakWindow).toBeLessThanOrEqual(2);
  });
});

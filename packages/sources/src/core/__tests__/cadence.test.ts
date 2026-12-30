/** Adaptive cadence, conditional requests and detail only on change (T-714 §3, §4, AC 2). */
import { describe, expect, it } from 'vitest';
import { safeLastModified, validators } from '../../ats/common.js';
import { greenhouseConnector } from '../../ats/greenhouse.js';
import {
  DEMAND_MAX_INTERVAL_S,
  dueInSeconds,
  listingHash,
  MAX_INTERVAL_S,
  MIN_INTERVAL_S,
  nextInterval,
  postingHash,
  sweepBucketOf,
} from '../cadence.js';
import { ConnectorRegistry, type BoardRef, type JobRecord } from '../connector.js';
import { createDiscoveryRuntime } from '../runtime.js';
import {
  refreshBoard,
  type BoardOutcome,
  type BoardStore,
  type UnchangedPosting,
} from '../scheduler.js';
import type { DetailWant } from '../posting-collect.js';
import { fakeTransport, tableResolver, UA } from './fakes.js';

describe('nextInterval (T-714 §3.2)', () => {
  it('a static board drifts to daily, a busy one to hourly', () => {
    let quiet = MIN_INTERVAL_S;
    let busy = MAX_INTERVAL_S;
    const quietSteps: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      quiet = nextInterval(quiet, 'unchanged');
      busy = nextInterval(busy, 'changed');
      quietSteps.push(quiet);
    }
    expect(quiet).toBe(MAX_INTERVAL_S);
    expect(busy).toBe(MIN_INTERVAL_S);
    // Daily is reached in 8 unchanged checks: 1, 1.5, 2.25 ... hours.
    expect(quietSteps.indexOf(MAX_INTERVAL_S)).toBe(7);
  });

  it('a board with demand is checked at least every 6 hours', () => {
    let s = MIN_INTERVAL_S;
    for (let i = 0; i < 20; i += 1) s = nextInterval(s, 'unchanged', { hasDemand: true });
    expect(s).toBe(DEMAND_MAX_INTERVAL_S);
    expect(nextInterval(MAX_INTERVAL_S, 'unchanged', { hasDemand: true })).toBe(
      DEMAND_MAX_INTERVAL_S,
    );
  });

  it('clamps a stored value out of range and never leaves [1 h, 24 h]', () => {
    expect(nextInterval(10, 'changed')).toBe(MIN_INTERVAL_S);
    expect(nextInterval(10 ** 9, 'unchanged')).toBe(MAX_INTERVAL_S);
    expect(nextInterval(Number.NaN, 'unchanged')).toBe(5_400);
  });

  it('jitters the due time by at most 10%', () => {
    expect(dueInSeconds(10_000, () => 0)).toBe(9_000);
    expect(dueInSeconds(10_000, () => 0.5)).toBe(10_000);
    expect(dueInSeconds(10_000, () => 0.999_999)).toBe(11_000);
  });
});

describe('Last-Modified is echoed only as a valid HTTP-date (T-714 §3.3)', () => {
  it('keeps an IMF-fixdate and drops anything else', () => {
    expect(safeLastModified('Sat, 19 Dec 2026 10:00:00 GMT')).toBe('Sat, 19 Dec 2026 10:00:00 GMT');
    for (const bad of [
      'Sat, 19 Dec 2026 10:00:00 GMT\r\nX-Evil: 1',
      'Saturday, 19-Dec-26 10:00:00 GMT',
      'yesterday',
      `Sat, 19 Dec 2026 10:00:00 GMT${' '.repeat(64)}`,
      '',
    ]) {
      expect(safeLastModified(bad)).toBeUndefined();
    }
    expect(validators({ etag: '"e"', lastModified: 'not a date' })).toEqual({ etag: '"e"' });
  });

  it('a stored value that is not an HTTP-date is never sent', async () => {
    const { server, deps, board } = harness();
    await refreshBoard(deps, board({ lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT\r\nX: 1' }));
    expect(server.transport.requests[0]?.headers['if-modified-since']).toBeUndefined();
  });
});

describe('listing hashes (T-714 §3.1)', () => {
  it('ignore posting order and payload key order', () => {
    const a = { externalId: '1', url: 'https://x/1', payload: { b: 1, a: [1, { y: 2, x: 1 }] } };
    const a2 = { externalId: '1', url: 'https://x/1', payload: { a: [1, { x: 1, y: 2 }], b: 1 } };
    expect(postingHash(a)).toBe(postingHash(a2));
    const h = (id: string) => ({ externalId: id, hash: id.repeat(3) });
    expect(listingHash([h('1'), h('2')])).toBe(listingHash([h('2'), h('1')]));
    expect(listingHash([h('1'), h('2')])).not.toBe(listingHash([h('1')]));
  });

  it('change when any list field changes', () => {
    const p = { externalId: '1', url: 'https://x/1', payload: { updated_at: '2026-12-01' } };
    expect(postingHash(p)).not.toBe(postingHash({ ...p, payload: { updated_at: '2026-12-02' } }));
  });

  it('spread postings over the seven sweep buckets', () => {
    const counts = new Array<number>(7).fill(0);
    for (let i = 0; i < 7_000; i += 1) {
      const b = sweepBucketOf(String(i));
      counts[b] = (counts[b] ?? 0) + 1;
    }
    for (const c of counts) expect(c).toBeGreaterThan(800);
  });
});

/** A Greenhouse board server: list with ETag and Last-Modified, 304 on a matching validator. */
function greenhouseServer() {
  const state = {
    etag: '"gh-1"',
    lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT',
    jobs: [
      { id: 101, updated: '2026-12-01T00:00:00Z' },
      { id: 102, updated: '2026-12-01T00:00:00Z' },
      { id: 103, updated: '2026-12-01T00:00:00Z' },
    ],
  };
  const transport = fakeTransport((req) => {
    const path = req.url.pathname;
    if (path === '/v1/boards/acme/jobs') {
      if (req.headers['if-none-match'] === state.etag) return { status: 304 };
      if (req.headers['if-modified-since'] === state.lastModified) return { status: 304 };
      return {
        status: 200,
        headers: {
          'content-type': 'application/json',
          etag: state.etag,
          'last-modified': state.lastModified,
        },
        body: JSON.stringify({
          jobs: state.jobs.map((j) => ({
            id: j.id,
            title: `Engineer ${String(j.id)}`,
            absolute_url: `https://boards.greenhouse.io/acme/jobs/${String(j.id)}`,
            updated_at: j.updated,
          })),
        }),
      };
    }
    if (path.startsWith('/v1/boards/acme/jobs/')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ questions: [] }),
      };
    }
    return { status: 404 };
  });
  const lists = () =>
    transport.requests.filter((r) => r.url.pathname === '/v1/boards/acme/jobs').length;
  const details = () =>
    transport.requests.filter((r) => r.url.pathname.startsWith('/v1/boards/acme/jobs/')).length;
  /** The server's validators move (a new deploy, or a real change). */
  const bump = (n: number) => {
    state.etag = `"gh-${String(n)}"`;
    state.lastModified = `Sat, 19 Dec 2026 1${String(n)}:00:00 GMT`;
  };
  return { state, transport, lists, details, bump };
}

function harness() {
  const server = greenhouseServer();
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport: server.transport,
    resolve: tableResolver(),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  const stored = new Map<string, string>();
  const sunk: { jobs: JobRecord[]; unchanged: UnchangedPosting[]; wants: DetailWant[] } = {
    jobs: [],
    unchanged: [],
    wants: [],
  };
  const store: BoardStore = {
    claimDue: () => Promise.resolve([]),
    record: () => Promise.resolve(),
    listingHashes: () => Promise.resolve(new Map(stored)),
  };
  const deps = {
    store,
    registry: new ConnectorRegistry([greenhouseConnector]),
    fetcher: rt.fetcher,
    robots: rt.robots,
    random: () => 0.5,
    sink: {
      upsert: (
        _b: BoardRef,
        jobs: readonly JobRecord[],
        unchanged?: readonly UnchangedPosting[],
        listing?: { readonly details?: readonly DetailWant[] },
      ) => {
        sunk.jobs = [...jobs];
        sunk.unchanged = [...(unchanged ?? [])];
        sunk.wants = [...(listing?.details ?? [])];
        for (const j of jobs)
          if (j.listingHash !== undefined) stored.set(j.externalId, j.listingHash);
        return Promise.resolve();
      },
    },
  };
  const board = (over: Partial<BoardRef> = {}): BoardRef => ({
    id: '00000000-0000-4000-8000-000000000001',
    ats: 'greenhouse',
    slug: 'acme',
    url: null,
    etag: null,
    ...over,
  });
  /** Applies an outcome the way the board store would. */
  const after = (b: BoardRef, o: BoardOutcome): BoardRef =>
    o.status === 'ok'
      ? {
          ...b,
          etag: o.etag,
          lastModified: o.lastModified,
          listingHash: o.listingHash,
          refreshIntervalS: o.next.intervalS,
          sweepBucket: null,
        }
      : o.status === 'not_modified'
        ? { ...b, refreshIntervalS: o.next.intervalS }
        : b;
  return { server, deps, sunk, board, after };
}

describe('refreshBoard: one request for an unchanged board (T-714 AC 2)', () => {
  it('first refresh stores from the list, queues every detail and stores the validators and listing hash', async () => {
    const { server, deps, sunk, board } = harness();
    const o = await refreshBoard(deps, board());
    expect(o).toMatchObject({
      status: 'ok',
      etag: '"gh-1"',
      lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT',
      jobs: 3,
      unchanged: 0,
      details: 3,
      next: { intervalS: MIN_INTERVAL_S, dueInS: MIN_INTERVAL_S },
    });
    expect(server.lists()).toBe(1);
    // T-821: the list step makes no detail call, whatever the board's size.
    expect(server.details()).toBe(0);
    expect(sunk.wants.map((w) => [w.externalId, w.reason, w.ref])).toEqual(
      ['101', '102', '103'].map((id) => [id, 'new', { v: 1, slug: 'acme', id }]),
    );
  });

  it('a 304 to If-None-Match costs exactly one request and no detail call', async () => {
    const { server, deps, board, after } = harness();
    const first = board();
    const known = after(first, await refreshBoard(deps, first));
    const before = server.transport.requests.length;
    const o = await refreshBoard(deps, known);
    expect(o).toEqual({ status: 'not_modified', next: { intervalS: 5_400, dueInS: 5_400 } });
    expect(server.transport.requests.length - before).toBe(1);
    expect(server.transport.requests.at(-1)?.headers['if-none-match']).toBe('"gh-1"');
  });

  it('sends If-Modified-Since when the board stored a Last-Modified', async () => {
    const { server, deps, board } = harness();
    const o = await refreshBoard(
      deps,
      board({ etag: null, lastModified: 'Sat, 19 Dec 2026 10:00:00 GMT' }),
    );
    expect(o.status).toBe('not_modified');
    expect(server.transport.requests[0]?.headers['if-modified-since']).toBe(
      'Sat, 19 Dec 2026 10:00:00 GMT',
    );
    expect(server.details()).toBe(0);
  });

  it('a 200 with an unchanged listing hash fetches no detail and stores nothing', async () => {
    const { server, deps, sunk, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    server.bump(2); // the server's validators moved, the content did not
    sunk.jobs = [];
    const o = await refreshBoard(deps, known);
    expect(o).toMatchObject({ status: 'not_modified', etag: '"gh-2"' });
    expect(server.details()).toBe(0);
    expect(sunk.jobs).toEqual([]);
  });

  it('one changed posting queues exactly one detail; the rest are only marked seen', async () => {
    const { server, deps, sunk, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    server.bump(2);
    const changedJob = server.state.jobs[1];
    if (changedJob) changedJob.updated = '2026-12-19T09:00:00Z';
    const o = await refreshBoard(deps, known);
    expect(o).toMatchObject({ status: 'ok', jobs: 1, unchanged: 2, details: 1 });
    expect(o.status === 'ok' && o.next.intervalS).toBe(MIN_INTERVAL_S);
    expect(server.details()).toBe(0);
    expect(sunk.wants.map((w) => [w.externalId, w.reason])).toEqual([['102', 'changed']]);
    expect(sunk.jobs.map((j) => j.externalId)).toEqual(['102']);
    expect(sunk.unchanged.map((u) => u.externalId).sort()).toEqual(['101', '103']);
  });

  it('a new posting is queued for its detail; a known one is not', async () => {
    const { server, deps, sunk, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    server.bump(3);
    server.state.jobs.push({ id: 104, updated: '2026-12-19T09:00:00Z' });
    await refreshBoard(deps, known);
    expect(sunk.jobs.map((j) => j.externalId)).toEqual(['104']);
    expect(sunk.wants.map((w) => [w.externalId, w.reason])).toEqual([['104', 'new']]);
    expect(server.details()).toBe(0);
  });

  it('the sweep lists without validators and queues only its bucket (T-714 §4)', async () => {
    const { server, deps, sunk, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    const bucket = sweepBucketOf('102');
    const inBucket = server.state.jobs
      .map((j) => String(j.id))
      .filter((id) => sweepBucketOf(id) === bucket);
    const o = await refreshBoard(deps, { ...known, sweepBucket: bucket });
    const list = server.transport.requests.filter((r) => r.url.pathname === '/v1/boards/acme/jobs');
    expect(list.at(-1)?.headers['if-none-match']).toBeUndefined();
    expect(o).toMatchObject({ status: 'ok', swept: true, details: inBucket.length });
    // A swept posting is unchanged: it is marked seen and its detail queued, never stored again.
    expect(sunk.jobs).toEqual([]);
    expect(sunk.wants.map((w) => w.reason)).toEqual(inBucket.map(() => 'sweep'));
    expect(sunk.wants.map((w) => w.externalId).sort()).toEqual(inBucket.sort());
    expect(server.details()).toBe(0);
    // Unchanged listing: the interval still grows.
    expect(o.status === 'ok' && o.next.intervalS).toBe(5_400);
  });

  it('a pending closure lists without validators and hands every posting to the sink (T-706)', async () => {
    const { server, deps, sunk, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    const o = await refreshBoard(deps, { ...known, closurePending: true });
    expect(server.transport.requests.at(-1)?.headers['if-none-match']).toBeUndefined();
    expect(o).toMatchObject({ status: 'ok', changed: false, jobs: 0, unchanged: 3, details: 0 });
    expect(sunk.unchanged).toHaveLength(3);
  });

  it('a board with demand never waits more than 6 hours', async () => {
    const { deps, board, after } = harness();
    const known = after(board(), await refreshBoard(deps, board()));
    const o = await refreshBoard(deps, {
      ...known,
      refreshIntervalS: MAX_INTERVAL_S,
      hasDemand: true,
    });
    expect(o).toMatchObject({ status: 'not_modified', next: { intervalS: DEMAND_MAX_INTERVAL_S } });
  });
});

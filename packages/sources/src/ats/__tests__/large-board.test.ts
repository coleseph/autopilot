/**
 * T-825: the board of the largest employers, with every description, in one answer. Three thousand
 * postings of 13 KB are 40 MB: each connector stores all of them while one posting at a time is
 * held, and an answer that never ends is stopped at the hard cap with its reason.
 */
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry, discoveryClient, type BoardRef } from '../../core/connector.js';
import { STREAMED_LIST_MAX_BYTES } from '../../core/fetcher.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { runDiscoveryTick, type BoardOutcome, type BoardStore } from '../../core/scheduler.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { ashbyConnector } from '../ashby.js';
import { greenhouseConnector } from '../greenhouse.js';
import { leverConnector } from '../lever.js';
import { recruiteeConnector } from '../recruitee.js';
import { SMARTRECRUITERS_MAX_PAGES, smartrecruitersConnector } from '../smartrecruiters.js';
import { workableConnector } from '../workable.js';

const MiB = 1024 * 1024;
const COUNT = 3_000;
const WORDS = 'We build tools for people who hire and we mean it. '.repeat(260);
const text = (i: number): string => `<p>${String(i)} ${WORDS}</p>`;

interface Shape {
  readonly name: string;
  readonly connector: typeof leverConnector;
  readonly head: string;
  readonly tail: string;
  readonly item: (i: number) => unknown;
}

const SHAPES: readonly Shape[] = [
  {
    name: 'greenhouse',
    connector: greenhouseConnector,
    head: '{"jobs":[',
    tail: ']}',
    item: (i) => ({
      id: 5_000_000 + i,
      title: `Engineer ${String(i)}`,
      absolute_url: `https://boards.greenhouse.io/bigco/jobs/${String(5_000_000 + i)}`,
      location: { name: 'Austin, TX' },
      updated_at: '2026-12-01T10:00:00Z',
      content: text(i),
    }),
  },
  {
    name: 'lever',
    connector: leverConnector,
    head: '[',
    tail: ']',
    item: (i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      text: `Engineer ${String(i)}`,
      hostedUrl: `https://jobs.lever.co/bigco/${String(i)}`,
      categories: { location: 'Austin, TX' },
      descriptionPlain: text(i),
      createdAt: 1_790_000_000_000,
    }),
  },
  {
    name: 'ashby',
    connector: ashbyConnector,
    head: '{"jobs":[',
    tail: ']}',
    item: (i) => ({
      id: `a-${String(i)}`,
      title: `Engineer ${String(i)}`,
      jobUrl: `https://jobs.ashbyhq.com/bigco/a-${String(i)}`,
      location: 'Austin, TX',
      descriptionHtml: text(i),
    }),
  },
  {
    name: 'workable',
    connector: workableConnector,
    head: '{"jobs":[',
    tail: ']}',
    item: (i) => ({
      shortcode: `W${String(i)}`,
      title: `Engineer ${String(i)}`,
      url: `https://apply.workable.com/bigco/j/W${String(i)}`,
      description: text(i),
    }),
  },
  {
    name: 'recruitee',
    connector: recruiteeConnector,
    head: '{"offers":[',
    tail: ']}',
    item: (i) => ({
      id: 7_000_000 + i,
      title: `Engineer ${String(i)}`,
      careers_url: `https://bigco.recruitee.com/o/engineer-${String(i)}`,
      location: 'Austin, TX',
      description: text(i),
    }),
  },
];

const board = (ats: string): BoardRef => ({
  id: '00000000-0000-7000-8000-000000000001',
  ats,
  slug: 'bigco',
  url: null,
  etag: null,
});

/** The body as a gzip stream made posting by posting, so the test itself holds none of it. */
function gzipped(shape: Shape, count: number): () => Readable {
  return () => {
    function* pieces(): Generator<string> {
      yield shape.head;
      for (let i = 0; i < count; i++) yield `${i === 0 ? '' : ','}${JSON.stringify(shape.item(i))}`;
      yield shape.tail;
    }
    return Readable.from(pieces()).pipe(createGzip({ level: 1 }));
  };
}

function clientFor(body: () => Readable) {
  const transport = fakeTransport(() => ({
    status: 200,
    headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' },
    body,
  }));
  const clock = { now: () => 0, sleep: () => Promise.resolve() };
  const rt = createDiscoveryRuntime({ userAgent: UA, transport, resolve: tableResolver(), clock });
  return discoveryClient(rt.fetcher, 'api', rt.robots);
}

const inUse = (): number => process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;

describe('a board of 40 MB in one answer', () => {
  it.each(SHAPES)(
    'T-825 AC 1: $name stores all 3,000 postings while memory grows by under 100 MB',
    async (shape) => {
      global.gc?.();
      const before = inUse();
      let peak = 0;
      const watch = setInterval(() => (peak = Math.max(peak, inUse() - before)), 2);
      let listed;
      try {
        listed = await shape.connector.list(board(shape.name), clientFor(gzipped(shape, COUNT)));
      } finally {
        clearInterval(watch);
      }
      expect(listed.postings).toHaveLength(COUNT);
      expect(listed.complete).not.toBe(false);
      const sent = shape.item(0) as object;
      expect(JSON.stringify(sent).length * COUNT).toBeGreaterThan(36 * MiB);
      expect(peak).toBeLessThan(100 * MiB);
    },
    120_000,
  );
});

describe('an answer that never ends', () => {
  // Blanks inside the list: a fast stream that never closes it, so the cap is reached in
  // well under the fetcher's deadline even on a slow machine.
  const blanks = Buffer.alloc(4 * MiB, ' ');
  const endless = (): Readable =>
    Readable.from(
      (function* () {
        yield Buffer.from('{"jobs":[');
        for (;;) yield blanks;
      })(),
    ).pipe(createGzip({ level: 1 }));

  it('T-825 AC 3: stops at the hard cap and records the reason on the board', async () => {
    const transport = fakeTransport(() => ({
      status: 200,
      headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' },
      body: endless,
    }));
    const rt = createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: tableResolver(),
      hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
      limits: { streamedMaxBytes: 16 * MiB },
    });
    const outcomes: BoardOutcome[] = [];
    const store: BoardStore = {
      claimDue: () => Promise.resolve([board('greenhouse')]),
      record: (_b, outcome) => {
        outcomes.push(outcome);
        return Promise.resolve();
      },
    };
    const sunk: unknown[] = [];
    const summary = await runDiscoveryTick({
      store,
      registry: new ConnectorRegistry([greenhouseConnector]),
      sink: { upsert: (_b, jobs) => Promise.resolve(void sunk.push(...jobs)) },
      ...rt,
    });
    expect(summary).toMatchObject({ boards: 1, failed: 1 });
    expect(outcomes).toEqual([
      { status: 'failed', error: 'FetchPolicyError:response_too_large', reason: 'too_large' },
    ]);
    expect(sunk).toHaveLength(0);
    expect(STREAMED_LIST_MAX_BYTES).toBe(128 * MiB); // the limit the real fetcher runs with
  }, 120_000);
});

describe('a listing cut off at its page cap', () => {
  it('T-825 AC 2: SmartRecruiters says the listing is incomplete, so no job is closed on it', async () => {
    let pages = 0;
    const client = {
      fetch: () => {
        pages += 1;
        const body = {
          totalFound: 1_000_000,
          content: [{ id: `sr-${String(pages)}`, name: 'Engineer' }],
        };
        return Promise.resolve({
          status: 200,
          url: 'https://api.smartrecruiters.com/',
          notModified: false,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify(body)),
          redirects: [],
        });
      },
    };
    const listed = await smartrecruitersConnector.list(board('smartrecruiters'), client);
    expect(pages).toBe(SMARTRECRUITERS_MAX_PAGES);
    expect(listed.postings).toHaveLength(SMARTRECRUITERS_MAX_PAGES);
    expect(listed.complete).toBe(false);
  });
});

describe('a client that does not stream', () => {
  const plain = (body: string) => ({
    fetch: () =>
      Promise.resolve({
        status: 200,
        url: 'https://boards-api.greenhouse.io/',
        notModified: false,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(body),
        redirects: [],
      }),
  });

  it('T-825 AC 1: a whole body it hands back is read, never taken for an empty board', async () => {
    const shape = SHAPES[0] as Shape;
    const body = `${shape.head}${JSON.stringify(shape.item(1))},${JSON.stringify(shape.item(2))}${shape.tail}`;
    const listed = await shape.connector.list(board('greenhouse'), plain(body));
    expect(listed.postings).toHaveLength(2);
  });

  it('T-825 AC 2: a body with no list is an error, not an empty board', async () => {
    await expect(
      greenhouseConnector.list(board('greenhouse'), plain('{"other":[]}')),
    ).rejects.toThrow(/no list/);
  });
});

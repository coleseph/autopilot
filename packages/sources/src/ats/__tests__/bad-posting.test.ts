/**
 * T-822 (F-47): one bad posting never blocks a board. For every board connector, a listing of 99
 * good postings and one bad one stores at least the 99, and the bad one is repaired or set aside
 * with a reason. A listing that is mostly unreadable fails the board instead.
 */
import { describe, expect, it } from 'vitest';
import type { BoardRef, JobRecord } from '../../core/connector.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import {
  settleBoard,
  SHAPE_CHANGED,
  type BoardOutcome,
  type BoardStore,
  type JobSink,
} from '../../core/scheduler.js';
import type { LinkProbe, QuarantinedPosting } from '../../core/posting-repair.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { boardConnectors } from '../index.js';

type Entry = Record<string, unknown>;

interface ConnectorCase {
  readonly ats: string;
  /** A good list entry. */
  readonly entry: (i: number) => Entry;
  readonly id: (i: number) => string;
  readonly titleKey: string;
  readonly linkKey: string | null;
  /** The list response for these entries (one page). */
  readonly body: (entries: readonly Entry[]) => unknown;
  /** The detail answer for one posting, for connectors that have a detail call. */
  readonly detail?: (id: string) => unknown;
  readonly isDetail?: (url: string) => string | null;
  /** A field that makes the entry unreadable. */
  readonly brokenShape: Entry;
  /** An entry change (or detail answer) carrying a yearly salary beyond the sanity range. */
  readonly hugePay?: Entry;
  readonly hugePayDetail?: unknown;
}

/** Beyond the sanity range of any currency (a trillion). */
const HUGE = 9_000_000_000_000;

const CASES: readonly ConnectorCase[] = [
  {
    ats: 'greenhouse',
    id: (i) => String(1000 + i),
    entry: (i) => ({
      id: 1000 + i,
      title: `Engineer ${String(i)}`,
      absolute_url: `https://boards.greenhouse.io/acme/jobs/${String(1000 + i)}`,
      location: { name: 'Remote' },
      content: '<p>Build things</p>',
    }),
    titleKey: 'title',
    linkKey: 'absolute_url',
    body: (jobs) => ({ jobs }),
    isDetail: (url) => /\/jobs\/(\d+)\?/u.exec(url)?.[1] ?? null,
    detail: () => ({ questions: [] }),
    brokenShape: { location: 42 },
    hugePayDetail: {
      questions: [],
      pay_input_ranges: [
        { min_cents: HUGE * 100, max_cents: HUGE * 100 + 100, currency_type: 'IDR' },
      ],
    },
  },
  {
    ats: 'lever',
    id: (i) => `lv-${String(i)}`,
    entry: (i) => ({
      id: `lv-${String(i)}`,
      text: `Engineer ${String(i)}`,
      hostedUrl: `https://jobs.lever.co/acme/lv-${String(i)}`,
      descriptionPlain: 'Build things',
    }),
    titleKey: 'text',
    linkKey: 'hostedUrl',
    body: (entries) => entries,
    brokenShape: { categories: 'none' },
    hugePay: {
      salaryRange: { min: HUGE, max: HUGE + 1, currency: 'IDR', interval: 'per-year-salary' },
    },
  },
  {
    ats: 'ashby',
    id: (i) => `as-${String(i)}`,
    entry: (i) => ({
      id: `as-${String(i)}`,
      title: `Engineer ${String(i)}`,
      jobUrl: `https://jobs.ashbyhq.com/acme/as-${String(i)}`,
      descriptionPlain: 'Build things',
    }),
    titleKey: 'title',
    linkKey: 'jobUrl',
    body: (jobs) => ({ jobs }),
    brokenShape: { compensation: 'none' },
    hugePay: {
      compensation: {
        summaryComponents: [
          {
            compensationType: 'Salary',
            interval: '1 YEAR',
            currencyCode: 'IDR',
            minValue: HUGE,
            maxValue: HUGE + 1,
          },
        ],
      },
    },
  },
  {
    ats: 'recruitee',
    id: (i) => String(2000 + i),
    entry: (i) => ({
      id: 2000 + i,
      slug: `engineer-${String(i)}`,
      title: `Engineer ${String(i)}`,
      careers_url: `https://acme.recruitee.com/o/engineer-${String(i)}`,
      description: '<p>Build things</p>',
    }),
    titleKey: 'title',
    linkKey: 'careers_url',
    body: (offers) => ({ offers }),
    brokenShape: { salary: 'none' },
    hugePay: { salary: { min: HUGE, max: HUGE + 1, currency: 'IDR', period: 'year' } },
  },
  {
    ats: 'workable',
    id: (i) => `WK${String(i)}`,
    entry: (i) => ({
      shortcode: `WK${String(i)}`,
      title: `Engineer ${String(i)}`,
      url: `https://apply.workable.com/j/WK${String(i)}`,
      description: '<p>Build things</p>',
    }),
    titleKey: 'title',
    linkKey: 'url',
    body: (jobs) => ({ jobs }),
    brokenShape: { telecommuting: 'sometimes' },
  },
  {
    ats: 'smartrecruiters',
    id: (i) => `sr-${String(i)}`,
    entry: (i) => ({ id: `sr-${String(i)}`, name: `Engineer ${String(i)}` }),
    titleKey: 'name',
    linkKey: null,
    body: (content) => ({ totalFound: content.length, content }),
    isDetail: (url) => /\/postings\/([^/?]+)$/u.exec(url)?.[1] ?? null,
    detail: () => ({ applyUrl: 'https://jobs.smartrecruiters.com/acme/apply' }),
    brokenShape: { location: 'Berlin' },
  },
];

const BOARD = (ats: string): BoardRef => ({
  id: '00000000-0000-4000-8000-000000000001',
  ats,
  slug: 'acme',
  url: null,
  etag: null,
});

const json = (body: unknown) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

interface Run {
  readonly outcome: BoardOutcome;
  readonly jobs: readonly JobRecord[];
  readonly quarantined: readonly QuarantinedPosting[];
}

async function refresh(
  c: ConnectorCase,
  entries: readonly Entry[],
  options: { detail?: (id: string) => unknown; httpsAnswers?: boolean } = {},
): Promise<Run> {
  const transport = fakeTransport((req) => {
    const id = c.isDetail?.(req.url.href) ?? null;
    if (id !== null) return json(options.detail?.(id) ?? c.detail?.(id) ?? {});
    return json(c.body(entries));
  });
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  const jobs: JobRecord[] = [];
  const quarantined: QuarantinedPosting[] = [];
  const store: BoardStore = {
    claimDue: () => Promise.resolve([]),
    record: () => Promise.resolve(),
  };
  const sink: JobSink = {
    upsert: (_b, js, _unchanged, listing) => {
      jobs.push(...js);
      quarantined.push(...(listing?.quarantined ?? []));
      return Promise.resolve();
    },
  };
  const linkProbe: LinkProbe = {
    answersHttps: () => Promise.resolve(options.httpsAnswers === true),
  };
  const outcome = await settleBoard(
    { store, registry: boardConnectors(), sink, linkProbe, ...rt },
    BOARD(c.ats),
  );
  return { outcome, jobs, quarantined };
}

const good = (c: ConnectorCase, n = 99): Entry[] => Array.from({ length: n }, (_, i) => c.entry(i));
const BAD = 500;

/** The helpers of one connector's tests: 99 good postings plus the one under test. */
function helpers(c: ConnectorCase) {
  return {
    withBad: (over: Entry): Entry[] => [...good(c), { ...c.entry(BAD), ...over }],
    stored: (run: Run) => run.jobs.find((j) => j.externalId === c.id(BAD)),
    aside: (run: Run) => run.quarantined.find((q) => q.externalId === c.id(BAD)),
    expectGoodStored: (run: Run): void => {
      expect(run.outcome.status).toBe('ok');
      const ids = new Set(run.jobs.map((j) => j.externalId));
      for (let i = 0; i < 99; i++) expect(ids.has(c.id(i))).toBe(true);
    },
  };
}

const WITH_LINK = CASES.filter((c) => c.linkKey !== null);
const WITH_PAY = CASES.filter((c) => c.hugePay !== undefined || c.hugePayDetail !== undefined);
const WITH_DETAIL = CASES.filter((c) => c.detail !== undefined);

describe.each(CASES)('T-822 AC 1: one bad posting on a $ats board', (c) => {
  const { withBad, stored, aside, expectGoodStored } = helpers(c);

  it('stores all 100 when nothing is wrong, with nothing set aside', async () => {
    const run = await refresh(c, [...good(c), c.entry(BAD)]);
    expectGoodStored(run);
    expect(run.jobs).toHaveLength(100);
    expect(run.quarantined).toEqual([]);
    expect(run.outcome).not.toHaveProperty('quarantined');
    expect(run.outcome).not.toHaveProperty('repaired');
  });

  it('sets aside a posting with an empty title, with the field path and no text', async () => {
    const run = await refresh(c, withBad({ [c.titleKey]: '' }));
    expectGoodStored(run);
    expect(stored(run)).toBeUndefined();
    expect(aside(run)).toEqual({
      sourceKey: `${c.ats}_api`,
      externalId: c.id(BAD),
      reason: 'entry_unreadable',
      path: c.titleKey,
    });
    expect(run.outcome).toMatchObject({ status: 'ok', jobs: 99, quarantined: 1 });
  });

  it('cuts a 301-character title at a word and stores the posting', async () => {
    const long = `${'Senior Staff Engineer '.repeat(13)}Platform Infrastructure`;
    expect(long.length).toBeGreaterThan(300);
    const run = await refresh(c, withBad({ [c.titleKey]: long }));
    expectGoodStored(run);
    const job = stored(run);
    expect(job?.title.length).toBeLessThanOrEqual(300);
    expect(long.startsWith(job?.title ?? '?')).toBe(true);
    expect(job?.title.endsWith(' ')).toBe(false);
    expect(run.outcome).toMatchObject({ jobs: 100, repaired: 1, repairs: { title_cut: 1 } });
  });

  it('sets aside a posting whose entry has an unknown shape', async () => {
    const run = await refresh(c, withBad(c.brokenShape));
    expectGoodStored(run);
    expect(aside(run)).toMatchObject({
      reason: 'entry_unreadable',
      path: Object.keys(c.brokenShape)[0],
    });
  });

  it('fails the board, storing nothing, when most of the listing is unreadable', async () => {
    const entries = [
      ...good(c, 4),
      ...Array.from({ length: 6 }, (_, i) => ({ ...c.entry(600 + i), ...c.brokenShape })),
    ];
    const run = await refresh(c, entries);
    expect(run.outcome).toEqual({ status: 'failed', error: SHAPE_CHANGED });
    expect(run.jobs).toEqual([]);
  });

  it('does not fail a small board for four unreadable postings', async () => {
    const entries = [
      ...good(c, 2),
      ...Array.from({ length: 4 }, (_, i) => ({ ...c.entry(600 + i), ...c.brokenShape })),
    ];
    const run = await refresh(c, entries);
    expect(run.outcome).toMatchObject({ status: 'ok', jobs: 2, quarantined: 4 });
  });

  it('fails the board when the envelope itself is unreadable', async () => {
    const run = await refresh(c, 'not a list' as unknown as Entry[]);
    expect(run.outcome.status).toBe('failed');
  });
});

describe.each(WITH_LINK)('T-822 AC 1: an http careers link on a $ats board', (c) => {
  const { withBad, stored, expectGoodStored } = helpers(c);

  it('upgrades an http careers link when the host answers on https', async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://careers.acme.test/jobs/1' }), {
      httpsAnswers: true,
    });
    expectGoodStored(run);
    expect(stored(run)?.canonicalUrl).toBe('https://careers.acme.test/jobs/1');
    expect(run.outcome).toMatchObject({ jobs: 100, repaired: 1 });
    expect(run.outcome).toHaveProperty('repairs.link_upgraded');
  });

  it("falls back to the hiring system's own page when the host does not answer on https", async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://careers.acme.test/jobs/1' }));
    expectGoodStored(run);
    const url = stored(run)?.canonicalUrl ?? '';
    expect(url.startsWith('https://')).toBe(true);
    expect(new URL(url).host).not.toBe('careers.acme.test');
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { link_replaced: 1 } });
  });
});

describe.each(WITH_PAY)('T-822 AC 1: pay on a $ats board', (c) => {
  const { withBad, stored, expectGoodStored } = helpers(c);

  it('stores a posting with an absurd pay figure, without the pay', async () => {
    const run = await refresh(c, withBad(c.hugePay ?? {}), {
      detail: (id) => (id === c.id(BAD) ? c.hugePayDetail : undefined),
    });
    expectGoodStored(run);
    const job = stored(run);
    expect(job).toBeDefined();
    expect(job).not.toHaveProperty('compMin');
    expect(job).not.toHaveProperty('compMax');
    expect(job).not.toHaveProperty('compCurrency');
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { pay_dropped: 1 } });
  });

  it('T-822 AC 2: keeps a yearly salary of 2,400,000,000 rupiah', async () => {
    const scale = (v: unknown): unknown =>
      JSON.parse(
        JSON.stringify(v)
          .replaceAll(String(HUGE * 100 + 100), '250000000000')
          .replaceAll(String(HUGE * 100), '240000000000')
          .replaceAll(String(HUGE + 1), '2500000000')
          .replaceAll(String(HUGE), '2400000000'),
      );
    const run = await refresh(c, withBad(scale(c.hugePay ?? {}) as Entry), {
      detail: (id) => (id === c.id(BAD) ? scale(c.hugePayDetail) : undefined),
    });
    expectGoodStored(run);
    expect(stored(run)).toMatchObject({
      compMin: 2_400_000_000,
      compMax: 2_500_000_000,
      compCurrency: 'IDR',
    });
    expect(run.outcome).not.toHaveProperty('repaired');
  });
});

describe.each(WITH_DETAIL)('T-822 AC 1: an unreadable detail on a $ats board', (c) => {
  const { stored, expectGoodStored } = helpers(c);

  it('keeps the list data of a posting whose detail has an unknown shape', async () => {
    const run = await refresh(c, [...good(c), c.entry(BAD)], {
      detail: (id) => (id === c.id(BAD) ? { questions: 'none', location: 7 } : undefined),
    });
    expectGoodStored(run);
    expect(stored(run)?.title).toBe(`Engineer ${String(BAD)}`);
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { detail_unreadable: 1 } });
  });
});

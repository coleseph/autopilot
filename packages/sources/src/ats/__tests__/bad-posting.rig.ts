/** The rig of bad-posting.test.ts (T-822): one case per board connector and a refresh on a fake transport. */
import { expect } from 'vitest';
import { discoveryClient, type BoardRef, type JobRecord } from '../../core/connector.js';
import { readPostingDetail, type DetailRead } from '../../core/detail-read.js';
import type { DetailWant } from '../../core/posting-collect.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import {
  settleBoard,
  type BoardOutcome,
  type BoardStore,
  type JobSink,
} from '../../core/scheduler.js';
import type { LinkProbe, QuarantinedPosting } from '../../core/posting-repair.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { boardConnectors } from '../index.js';

export type Entry = Record<string, unknown>;

export interface ConnectorCase {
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
export const HUGE = 9_000_000_000_000;

export const CASES: readonly ConnectorCase[] = [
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

export interface Run {
  readonly outcome: BoardOutcome;
  readonly jobs: readonly JobRecord[];
  readonly quarantined: readonly QuarantinedPosting[];
  /** Every host the refresh sent a request to. */
  readonly hosts: readonly string[];
  /**
   * T-821: the details the listing queued, each read the way the detail loop reads it (after the
   * refresh, never inside it), by posting id. Empty for a connector without a detail call.
   */
  readonly details: ReadonlyMap<string, DetailRead>;
  /** Detail requests made while the listing itself was refreshed: always 0 since T-821. */
  readonly detailCallsInRefresh: number;
}

interface RefreshOptions {
  readonly detail?: (id: string) => unknown;
  /** The stub probe's answer; ignored with `realProbe`. */
  readonly httpsAnswers?: boolean;
  /** Use the probe the workers use, so its requests reach the fake transport. */
  readonly realProbe?: boolean;
  /** Answers for pages outside the hiring system's API (the probe's requests). */
  readonly page?: (url: URL) => { status: number; headers?: Record<string, string> } | null;
}

export async function refresh(
  c: ConnectorCase,
  entries: readonly Entry[],
  options: RefreshOptions = {},
): Promise<Run> {
  const transport = fakeTransport((req) => {
    const page = options.page?.(req.url) ?? null;
    if (page !== null) return page;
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
  const wants: DetailWant[] = [];
  const store: BoardStore = {
    claimDue: () => Promise.resolve([]),
    record: () => Promise.resolve(),
  };
  const sink: JobSink = {
    upsert: (_b, js, _unchanged, listing) => {
      jobs.push(...js);
      quarantined.push(...(listing?.quarantined ?? []));
      wants.push(...(listing?.details ?? []));
      return Promise.resolve();
    },
  };
  const linkProbe: LinkProbe = {
    answersHttps: () => Promise.resolve(options.httpsAnswers === true),
  };
  const outcome = await settleBoard(
    {
      store,
      registry: boardConnectors(),
      sink,
      ...(options.realProbe === true ? {} : { linkProbe }),
      ...rt,
    },
    BOARD(c.ats),
  );
  const hosts = transport.requests.map((r) => r.url.hostname);
  const detailCallsInRefresh = transport.requests.filter(
    (r) => (c.isDetail?.(r.url.href) ?? null) !== null,
  ).length;
  const connector = boardConnectors().forAts(c.ats);
  const details = new Map<string, DetailRead>();
  if (connector !== undefined) {
    const client = discoveryClient(rt.fetcher, connector.mode, rt.robots);
    for (const w of wants)
      details.set(w.externalId, await readPostingDetail(connector, w.ref, client));
  }
  return { outcome, jobs, quarantined, hosts, details, detailCallsInRefresh };
}

export const good = (c: ConnectorCase, n = 99): Entry[] =>
  Array.from({ length: n }, (_, i) => c.entry(i));
export const BAD = 500;

/** The helpers of one connector's tests: 99 good postings plus the one under test. */
export function helpers(c: ConnectorCase) {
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

export const WITH_LINK = CASES.filter((c) => c.linkKey !== null);
export const WITH_PAY = CASES.filter(
  (c) => c.hugePay !== undefined || c.hugePayDetail !== undefined,
);
export const WITH_DETAIL = CASES.filter((c) => c.detail !== undefined);

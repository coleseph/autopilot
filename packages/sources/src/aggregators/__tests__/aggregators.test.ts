/** Replay tests for the aggregator connectors (T-305): recorded-shape API responses, no network. */
import { describe, expect, it } from 'vitest';
import { toJobRecord, type BoardRef, type SourceConnector } from '../../core/connector.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { discoveryClient } from '../../core/connector.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import {
  aggregatorConnectors,
  aggregatorHostPolicies,
  AGGREGATOR_META,
  arbeitnowConnector,
  createAdzunaConnector,
  hnConnector,
  isAggregatorEnabled,
  museConnector,
  renderAttribution,
  usajobsConnector,
} from '../index.js';
import { htmlToText } from '../text.js';

function first<T>(xs: readonly T[]): T {
  const x = xs[0];
  if (x === undefined) throw new Error('expected a posting');
  return x;
}

function board(ats: string, slug: string): BoardRef {
  return { id: '00000000-0000-4000-8000-000000000001', ats, slug, url: null, etag: null };
}

function client(
  answer: (url: string) => unknown,
  mode: SourceConnector['mode'] = 'api',
): { c: ReturnType<typeof discoveryClient>; urls: string[] } {
  const urls: string[] = [];
  const transport = fakeTransport((req) => {
    urls.push(req.url.href);
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(answer(req.url.href)),
    };
  });
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver(),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  return { c: discoveryClient(rt.fetcher, mode, rt.robots), urls };
}

const HN_STORY = {
  hits: [
    { objectID: '1', title: 'Ask HN: Who wants to be hired?' },
    { objectID: '4242', title: 'Ask HN: Who is hiring? (December 2026)' },
  ],
};
const HN_COMMENTS = {
  nbPages: 1,
  hits: [
    {
      objectID: '9001',
      parent_id: 4242,
      comment_text:
        'Acme | Senior Backend Engineer | Austin, TX | REMOTE<p>We build things. Apply: https://boards.greenhouse.io/acme/jobs/123.',
      created_at_i: 1_766_000_000,
    },
    { objectID: '9002', parent_id: 9001, comment_text: 'reply, not a posting' },
    { objectID: '9003', parent_id: 4242, comment_text: '   ' },
  ],
};

describe('HN Who is hiring', () => {
  it('finds the latest thread, keeps top-level posts only and links to the HN comment', async () => {
    const { c, urls } = client((u) => (u.includes('author_whoishiring') ? HN_STORY : HN_COMMENTS));
    const res = await hnConnector.list(board('hn_whos_hiring', 'latest'), c);
    expect(res.postings.map((p) => p.externalId)).toEqual(['9001']);
    expect(urls[1]).toContain('story_4242');
    const job = toJobRecord(hnConnector, first(res.postings), board('hn_whos_hiring', 'latest'));
    expect(job.canonicalUrl).toBe('https://news.ycombinator.com/item?id=9001');
    expect(job.applyUrl).toBe('https://boards.greenhouse.io/acme/jobs/123');
    expect(job.title).toBe('Senior Backend Engineer at Acme');
    expect(job.remoteType).toBe('remote');
    expect(job.termsFlags.attributionRequired).toBe(true);
    expect(job.termsFlags.automatedApply).toBe('manual_only');
  });

  it('rejects a board slug that is not latest or a numeric id', async () => {
    const { c } = client(() => ({}));
    await expect(hnConnector.list(board('hn_whos_hiring', '../x'), c)).rejects.toThrow();
  });

  it('never makes more than the documented request cap', async () => {
    const { c, urls } = client((u) =>
      u.includes('author_whoishiring') ? HN_STORY : { ...HN_COMMENTS, nbPages: 99 },
    );
    await hnConnector.list(board('hn_whos_hiring', 'latest'), c);
    const meta = AGGREGATOR_META.find((m) => m.key === 'hn_whos_hiring');
    expect(meta).toBeDefined();
    expect(urls.length).toBeLessThanOrEqual(meta?.maxRequestsPerList ?? 0);
  });
});

describe('The Muse', () => {
  const page = (n: number) => ({
    page_count: 50,
    results: [
      {
        id: n,
        name: 'Data Engineer',
        publication_date: '2026-12-01T10:00:00Z',
        contents: '<p>Build <b>pipelines</b> &amp; more</p>',
        locations: [{ name: 'Flexible / Remote' }],
        company: { name: 'Globex' },
        refs: { landing_page: `https://www.themuse.com/jobs/globex/${String(n)}` },
      },
    ],
  });

  it('normalizes with a link back and caps pages', async () => {
    const { c, urls } = client((u) => page(Number(new URL(u).searchParams.get('page')) + 1));
    const res = await museConnector.list(board('the_muse', 'all'), c);
    const meta = AGGREGATOR_META.find((m) => m.key === 'the_muse');
    expect(meta).toBeDefined();
    expect(urls.length).toBeLessThanOrEqual(meta?.maxRequestsPerList ?? 0);
    const job = toJobRecord(museConnector, first(res.postings), board('the_muse', 'all'));
    expect(job.title).toBe('Data Engineer at Globex');
    expect(job.descriptionText).toBe('Build pipelines & more');
    expect(job.remoteType).toBe('remote');
    expect(job.canonicalUrl.startsWith('https://www.themuse.com/')).toBe(true);
  });

  it('refuses a hostile category slug instead of injecting it into the URL', async () => {
    const { c, urls } = client(() => ({ page_count: 1, results: [] }));
    await museConnector.list(board('the_muse', 'x&evil=1#'), c);
    expect(urls[0]).not.toContain('evil');
  });
});

describe('Arbeitnow', () => {
  it('normalizes jobs and follows next links up to the cap', async () => {
    const { c, urls } = client(() => ({
      data: [
        {
          slug: 'dev-1',
          company_name: 'Initech',
          title: 'Developer',
          description: '<p>Hello</p>',
          remote: true,
          url: 'https://www.arbeitnow.com/jobs/companies/initech/dev-1',
          location: 'Berlin',
          created_at: 1_766_000_000,
        },
      ],
      links: { next: 'https://www.arbeitnow.com/api/job-board-api?page=2' },
    }));
    const res = await arbeitnowConnector.list(board('arbeitnow', 'all'), c);
    expect(urls).toHaveLength(3);
    const job = toJobRecord(arbeitnowConnector, first(res.postings), board('arbeitnow', 'all'));
    expect(job.remoteType).toBe('remote');
    expect(job.descriptionText).toBe('Hello');
  });
});

describe('licence-gated sources', () => {
  it('are off by default and on only with their flag', () => {
    expect(aggregatorConnectors().map((x) => x.source.key)).toEqual([
      'hn_whos_hiring',
      'the_muse',
      'arbeitnow',
    ]);
    const on = aggregatorConnectors({
      flags: (f) => (f === 'source_usajobs' || f === 'source_adzuna' ? true : undefined),
      adzuna: { appId: 'id', appKey: 'key' },
    });
    expect(on.map((x) => x.source.key)).toContain('usajobs');
    expect(on.map((x) => x.source.key)).toContain('adzuna');
    expect(isAggregatorEnabled('adzuna')).toBe(false);
    expect(
      isAggregatorEnabled('the_muse', (f) => (f === 'source_the_muse' ? false : undefined)),
    ).toBe(false);
  });

  it('Adzuna normalizes comp and never leaks its key in an error', async () => {
    const adz = createAdzunaConnector({ appId: 'id', appKey: 'sekret-key' });
    const { c } = client(() => ({
      results: [
        {
          id: 77,
          title: 'Platform Engineer',
          redirect_url: 'https://www.adzuna.com/land/ad/77',
          location: { display_name: 'Denver, CO' },
          company: { display_name: 'Hooli' },
          salary_min: 150000.4,
          salary_max: 190000,
        },
      ],
    }));
    const res = await adz.list(board('adzuna', 'platform engineer'), c);
    const job = toJobRecord(adz, first(res.postings), board('adzuna', 'x'));
    expect(job).toMatchObject({ compMin: 150000, compMax: 190000, compCurrency: 'USD' });
    const failing = {
      fetch: () => Promise.reject(new Error('boom https://api.adzuna.com/?app_key=sekret-key')),
    };
    await expect(adz.list(board('adzuna', 'x'), failing)).rejects.toThrow(
      /^adzuna request failed$/,
    );
  });

  it('USAJOBS refuses to list until header support exists', async () => {
    const { c } = client(() => ({}));
    await expect(usajobsConnector.list(board('usajobs', 'x'), c)).rejects.toThrow(/headers/);
  });
});

describe('attribution and limits', () => {
  it('renders attribution for jobs whose terms ask for it', () => {
    const job = toJobRecord(
      museConnector,
      {
        externalId: '1',
        url: 'https://www.themuse.com/jobs/x/1',
        payload: {
          id: 1,
          name: 'A',
          refs: { landing_page: 'https://www.themuse.com/jobs/x/1' },
        },
      },
      board('the_muse', 'all'),
    );
    expect(renderAttribution(job)).toEqual({
      text: 'via The Muse',
      url: 'https://www.themuse.com/',
    });
    expect(
      renderAttribution({
        sourceKey: 'x',
        termsFlags: { ...job.termsFlags, attributionRequired: false },
      }),
    ).toBeNull();
  });

  it('every source has a host pacing policy and a call cap', () => {
    const hp = aggregatorHostPolicies();
    for (const m of AGGREGATOR_META) {
      expect(hp[m.host]?.minIntervalMs).toBeGreaterThanOrEqual(2000);
      expect(m.maxRequestsPerList).toBeGreaterThan(0);
    }
  });
});

describe('htmlToText', () => {
  it('strips tags, decodes entities and stays fast on hostile input', () => {
    expect(htmlToText('<p>a &lt;b&gt;</p><script>x</script>')).toContain('a <b>');
    const t = Date.now();
    htmlToText('<'.repeat(200_000));
    htmlToText('& '.repeat(200_000));
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

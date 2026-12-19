/**
 * T-604 AC 1 (design section 12, test 1): no LinkedIn, Indeed or Glassdoor host is ever fetched,
 * on the request or on any redirect hop, and a company whose own domain is denied gets no request.
 */
import { describe, expect, it } from 'vitest';
import { createOutreachCrawler } from '../crawl.js';
import {
  OUTREACH_DENY_HOSTS,
  allowedHostsFor,
  isDeniedHost,
  normalizeCompanyDomain,
} from '../deny.js';
import { UA, recordingTransport, resolver, virtualClock } from './harness.js';

const DENIED = [
  'linkedin.com',
  'www.linkedin.com',
  'WWW.LinkedIn.com.',
  'lnkd.in',
  'media.licdn.com',
  'indeed.com',
  'uk.indeed.com',
  'glassdoor.com',
  'www.glassdoor.com',
];

describe('deny list', () => {
  it.each(DENIED)('denies %s', (host) => {
    expect(isDeniedHost(host)).toBe(true);
  });
  it.each(['acme.example', 'notlinkedin.com', 'linkedin.com.evil.example', 'myindeed.com'])(
    'does not deny %s',
    (host) => {
      expect(isDeniedHost(host)).toBe(false);
    },
  );
  it('lists the five registrable names', () => {
    expect([...OUTREACH_DENY_HOSTS].sort()).toEqual([
      'glassdoor.com',
      'indeed.com',
      'licdn.com',
      'linkedin.com',
      'lnkd.in',
    ]);
  });
});

describe('company domains', () => {
  it.each([
    ['Acme.Example', 'acme.example'],
    ['acme.example.', 'acme.example'],
    ['eu.acme.example', 'eu.acme.example'],
  ])('accepts %s', (input, out) => {
    expect(normalizeCompanyDomain(input)).toBe(out);
    expect(allowedHostsFor(out)).toEqual([out, `www.${out}`]);
  });
  it.each([
    null,
    '',
    'localhost',
    '127.0.0.1',
    '10.0.0.1',
    'https://acme.example',
    'acme.example/team',
    'acme.example:443',
    'user@acme.example',
    'acme..example',
    '-acme.example',
    'acme.example\n.evil.test',
    'linkedin.com',
    'company.linkedin.com',
    'glassdoor.com',
    'a.b',
    'x'.repeat(64) + '.example',
  ])('refuses %j', (input) => {
    expect(normalizeCompanyDomain(input)).toBeNull();
  });
});

describe('crawl egress', () => {
  const crawler = (
    pages: Parameters<typeof recordingTransport>[0],
    domains: string[],
    maxFetches?: number,
  ) => {
    const transport = recordingTransport(pages);
    const c = createOutreachCrawler({
      userAgent: UA,
      domains,
      transport,
      resolve: resolver,
      clock: virtualClock(),
      ...(maxFetches === undefined ? {} : { maxFetches }),
    });
    return { c, transport };
  };

  it.each(DENIED.filter((h) => !h.endsWith('.')))(
    'a company whose domain is %s gets no request at all',
    async (host) => {
      const { c, transport } = crawler({}, [host]);
      const r = await c.crawl(host);
      expect(r.stopped).toBe('domain_not_allowed');
      expect(r.candidates).toEqual([]);
      expect(transport.requests).toEqual([]);
    },
  );

  it('a domain that is not one of the run’s companies gets no request', async () => {
    const { c, transport } = crawler({}, ['acme.example']);
    expect((await c.crawl('other.example')).stopped).toBe('domain_not_allowed');
    expect(transport.requests).toEqual([]);
  });

  it.each([
    'https://www.linkedin.com/company/acme',
    'https://uk.indeed.com/x',
    'https://www.glassdoor.com/a',
    'https://github.com/acme',
    'https://api.github.com/orgs/acme/members',
  ])('a redirect to %s is refused and nothing connects there', async (to) => {
    const { c, transport } = crawler({ 'acme.example/about': { status: 302, location: to } }, [
      'acme.example',
    ]);
    const r = await c.crawl('acme.example');
    expect(r.refused['host_not_allowed']).toBe(1);
    const hosts = new Set(transport.requests.map((q) => q.host));
    expect([...hosts]).toEqual(['acme.example']);
  });

  it('follows a redirect from the apex to www and stays on the company', async () => {
    const { c, transport } = crawler(
      {
        'acme.example/about': { status: 301, location: 'https://www.acme.example/about' },
        'www.acme.example/about': { body: '<h1>About</h1>' },
      },
      ['acme.example'],
    );
    const r = await c.crawl('acme.example');
    expect(r.pagesRead).toBe(1);
    expect(new Set(transport.requests.map((q) => q.host))).toEqual(
      new Set(['acme.example', 'www.acme.example']),
    );
  });

  it('only the fixed seven paths are ever requested (plus robots.txt)', async () => {
    const { c, transport } = crawler({}, ['acme.example']);
    await c.crawl('acme.example');
    expect(transport.requests.map((q) => q.path)).toEqual([
      '/robots.txt',
      '/about',
      '/team',
      '/about-us',
      '/company',
      '/people',
      '/careers',
      '/contact',
    ]);
  });
});

import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { crawlChallengeOf, CrawlChallengeError, CHALLENGE_BODY_BYTES } from '../challenge.js';
import { discoveryClient, RobotsDisallowed } from '../connector.js';
import type { FetchResult } from '../fetcher.js';
import { createDiscoveryRuntime } from '../runtime.js';

const page = (status: number, headers: Record<string, string>, body: string) => ({
  status,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  body: Buffer.from(body),
});

// Shortened recordings of the block and interstitial pages of each vendor. Only the markers matter.
const CLOUDFLARE_JUST_A_MOMENT = `<!DOCTYPE html><html><head><title>Just a moment...</title></head>
<body><noscript>Enable JavaScript and cookies to continue</noscript>
<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=8f"></script></body></html>`;
const CLOUDFLARE_ATTENTION = `<html><head><title>Attention Required! | Cloudflare</title></head>
<body><h1>Sorry, you have been blocked</h1><p>Cloudflare Ray ID: 8f</p></body></html>`;
const PERIMETERX = `<html><body><div id="px-captcha"></div><script>window._pxAppId='PX1abc';</script></body></html>`;
const DATADOME = `<html><body><script src="https://ct.captcha-delivery.com/c.js"></script>
<iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=abc"></iframe></body></html>`;
const IMPERVA = `<html><body><iframe src="/_Incapsula_Resource?SWUDNSAI=31"></iframe></body></html>`;
const AKAMAI = `<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1>
You don't have permission to access this server. Reference #18.5c0d1202.1700000000.1a2b3c
<a href="https://errors.edgesuite.net/18.5c0d1202.1700000000.1a2b3c">errors</a></body></html>`;
const RECAPTCHA_BLOCK = `<html><body><h1>Verify you are human</h1><div class="g-recaptcha" data-sitekey="k"></div></body></html>`;

describe('crawlChallengeOf', () => {
  it.each([
    ['cloudflare just a moment', page(403, {}, CLOUDFLARE_JUST_A_MOMENT), 'cloudflare'],
    ['cloudflare interstitial on a 200', page(200, {}, CLOUDFLARE_JUST_A_MOMENT), 'cloudflare'],
    ['cloudflare attention required', page(403, {}, CLOUDFLARE_ATTENTION), 'cloudflare'],
    ['cloudflare mitigated header', page(403, { 'cf-mitigated': 'challenge' }, ''), 'cloudflare'],
    ['perimeterx', page(403, {}, PERIMETERX), 'perimeterx'],
    ['perimeterx header', page(403, { 'x-px-block': '1' }, ''), 'perimeterx'],
    ['datadome', page(403, {}, DATADOME), 'datadome'],
    ['datadome header', page(403, { 'x-datadome': 'protected' }, ''), 'datadome'],
    ['imperva', page(403, {}, IMPERVA), 'imperva'],
    ['akamai', page(403, {}, AKAMAI), 'akamai'],
    ['a rate limit with a check widget', page(429, {}, RECAPTCHA_BLOCK), 'captcha'],
    ['a 503 with a check widget', page(503, {}, RECAPTCHA_BLOCK), 'captcha'],
  ])('T-950 AC 4 detects a bot check: %s', (_name, res, vendor) => {
    expect(crawlChallengeOf(res)?.vendor).toBe(vendor);
  });

  it.each([
    ['an ordinary 403', page(403, {}, '<html><body>Forbidden</body></html>')],
    ['an ordinary 503', page(503, {}, '<html><body>Service Unavailable</body></html>')],
    ['a 429 with Retry-After', page(429, { 'retry-after': '120' }, 'Too Many Requests')],
    ['a 404', page(404, {}, '<html><body>Not Found</body></html>')],
    ['a JSON listing', page(200, { 'content-type': 'application/json' }, '{"jobs":[]}')],
    [
      'a JSON listing that mentions cloudflare',
      page(
        200,
        { 'content-type': 'application/json' },
        '{"jobs":[{"title":"Cloudflare engineer"}]}',
      ),
    ],
    [
      'a careers page with an application form check',
      page(
        200,
        {},
        `<html><body>${'<p>Open role</p>'.repeat(2000)}<div class="g-recaptcha"></div></body></html>`,
      ),
    ],
    [
      'a long page that embeds a vendor script',
      page(
        200,
        {},
        `<html><body>${'x'.repeat(CHALLENGE_BODY_BYTES)}<script src="/cdn-cgi/challenge-platform/x"></script></body></html>`,
      ),
    ],
    ['a 200 widget on a short page', page(200, {}, RECAPTCHA_BLOCK)],
  ])('T-950 AC 4 does not call %s a bot check', (_name, res) => {
    expect(crawlChallengeOf(res)).toBeNull();
  });

  it('T-950 AC 4 reads no more than the first 16 KB of the body', () => {
    const late = page(
      403,
      {},
      `${'a'.repeat(CHALLENGE_BODY_BYTES)}<title>Just a moment...</title>`,
    );
    expect(crawlChallengeOf(late)).toBeNull();
  });
});

const body = (res: { body: Buffer }) => Readable.from([res.body]);
function clientFor(res: ReturnType<typeof page>, mode: 'api' | 'crawl', robotsTxt = '') {
  const requests: string[] = [];
  const rt = createDiscoveryRuntime({
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    transport: (req) => {
      requests.push(`${req.url.pathname}|${req.headers['user-agent'] ?? ''}`);
      const r =
        req.url.pathname === '/robots.txt'
          ? page(200, { 'content-type': 'text/plain' }, robotsTxt)
          : res;
      return Promise.resolve({ status: r.status, headers: r.headers, body: body(r) });
    },
    resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
  });
  return { client: discoveryClient(rt.fetcher, mode, rt.robots), requests };
}

describe('the discovery client (T-950 §D5)', () => {
  it('T-950 AC 4 throws a bot check error and fetches the page once, with one user agent', async () => {
    const { client, requests } = clientFor(page(403, {}, CLOUDFLARE_JUST_A_MOMENT), 'api');
    await expect(client.fetch({ url: 'https://careers.acme.test/jobs' })).rejects.toBeInstanceOf(
      CrawlChallengeError,
    );
    expect(requests).toEqual(['/jobs|AutopilotBot/0.1 (+https://autopilot.example/bot)']);
  });

  it('T-950 AC 4 returns an ordinary answer untouched', async () => {
    const { client } = clientFor(page(200, { 'content-type': 'application/json' }, '{}'), 'api');
    const res: FetchResult = await client.fetch({ url: 'https://careers.acme.test/jobs' });
    expect(res.status).toBe(200);
  });

  it('T-950 AC 4 names the refused path when robots.txt disallows it', async () => {
    const { client, requests } = clientFor(
      page(200, {}, ''),
      'crawl',
      'User-agent: *\nDisallow: /careers\n',
    );
    const err = await client
      .fetch({ url: 'https://acme.test/careers/jobs' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RobotsDisallowed);
    expect((err as RobotsDisallowed).path).toBe('/careers/jobs');
    expect((err as RobotsDisallowed).code).toBe('robots_disallowed');
    expect(requests.map((r) => r.split('|')[0])).toEqual(['/robots.txt']);
  });

  it('T-950 AC 4 names the site root when robots.txt disallows everything', async () => {
    const { client } = clientFor(page(200, {}, ''), 'crawl', 'User-agent: *\nDisallow: /\n');
    const err = await client.fetch({ url: 'https://acme.test/' }).catch((e: unknown) => e);
    expect((err as RobotsDisallowed).path).toBe('/');
  });
});

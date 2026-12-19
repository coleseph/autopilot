/** robots.txt (RFC 9309) for crawl-mode sources (T-301, TM-DSC-04). */
import { describe, expect, it } from 'vitest';
import { createSafeFetcher } from '../fetcher.js';
import { parseRobots, RobotsCache } from '../robots.js';
import { fakeTransport, tableResolver, UA } from './fakes.js';

const TXT = `
# comment
User-agent: *
Disallow: /private
Allow: /private/jobs
Disallow: /*.pdf$
Disallow: /search?

User-agent: OtherBot
Disallow: /

User-agent: autopilotbot
User-agent: SomeoneElse
Disallow: /careers/internal
Allow: /
`;

describe('parseRobots', () => {
  const star = parseRobots(TXT, 'UnknownBot');
  it.each([
    ['/', true],
    ['/private', false],
    ['/private/x', false],
    ['/private/jobs/1', true], // longer Allow wins
    ['/files/a.pdf', false],
    ['/files/a.pdf?x=1', true], // $ anchors the end
    ['/search?q=x', false],
    ['/search', true],
  ])('* group: %s -> %s', (path, allowed) => {
    expect(star.isAllowed(path)).toBe(allowed);
  });

  it('uses our own group, matched case-insensitively, instead of *', () => {
    const mine = parseRobots(TXT, 'AutopilotBot');
    expect(mine.isAllowed('/private')).toBe(true);
    expect(mine.isAllowed('/careers/internal/1')).toBe(false);
  });

  it('an empty file or empty Disallow allows everything', () => {
    expect(parseRobots('', 'AutopilotBot').isAllowed('/x')).toBe(true);
    expect(parseRobots('User-agent: *\nDisallow:\n', 'AutopilotBot').isAllowed('/x')).toBe(true);
  });

  it('ties between Allow and Disallow of equal length go to Allow', () => {
    const r = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a\n', 'X');
    expect(r.isAllowed('/a')).toBe(true);
  });
});

describe('RobotsCache', () => {
  const resolve = tableResolver();
  const cacheFor = (status: number, body = '') => {
    const transport = fakeTransport(() => ({ status, body }));
    const fetcher = createSafeFetcher({ transport, resolve, userAgent: UA });
    return { cache: new RobotsCache(fetcher, 'AutopilotBot'), transport };
  };

  it('fetches once per origin and caches', async () => {
    const { cache, transport } = cacheFor(200, 'User-agent: *\nDisallow: /no\n');
    expect(await cache.isAllowed(new URL('https://co.example.com/no/1'))).toBe(false);
    expect(await cache.isAllowed(new URL('https://co.example.com/yes'))).toBe(true);
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url.pathname).toBe('/robots.txt');
  });

  it('4xx means no restrictions', async () => {
    expect(await cacheFor(404).cache.isAllowed(new URL('https://co.example.com/x'))).toBe(true);
  });

  it('5xx means disallow everything', async () => {
    expect(await cacheFor(503).cache.isAllowed(new URL('https://co.example.com/x'))).toBe(false);
  });

  it('an unreachable robots.txt means disallow everything', async () => {
    const fetcher = createSafeFetcher({
      transport: () => Promise.reject(new Error('ECONNRESET')),
      resolve,
      userAgent: UA,
    });
    const cache = new RobotsCache(fetcher, 'AutopilotBot');
    expect(await cache.isAllowed(new URL('https://co.example.com/x'))).toBe(false);
  });
});

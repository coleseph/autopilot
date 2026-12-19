/** robots.txt (RFC 9309) for crawl-mode sources (T-301, TM-DSC-04). */
import { describe, expect, it } from 'vitest';
import { createSafeFetcher } from '../fetcher.js';
import { parseRobots, robotsPatternMatches, RobotsCache } from '../robots.js';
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

describe('hostile robots.txt (no regex from remote text)', () => {
  it('stays fast on pathological wildcard patterns', () => {
    const pattern = `/${'*a'.repeat(200)}b`;
    const t0 = performance.now();
    expect(robotsPatternMatches(pattern, `/${'a'.repeat(2048)}`)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('stays fast on lines made of separators and spaces', () => {
    const t0 = performance.now();
    const r = parseRobots(`-:${' '.repeat(200_000)}\nUser-agent: *\nDisallow: /x\n`, 'Bot');
    expect(r.isAllowed('/x')).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('matches wildcards and anchors like the RFC examples', () => {
    expect(robotsPatternMatches('/fish*.php', '/fish.php')).toBe(true);
    expect(robotsPatternMatches('/fish*.php', '/fishheads/catfish.php?parameters')).toBe(true);
    expect(robotsPatternMatches('/fish*.php', '/Fish.PHP')).toBe(false);
    expect(robotsPatternMatches('/*.php$', '/filename.php')).toBe(true);
    expect(robotsPatternMatches('/*.php$', '/filename.php?parameters')).toBe(false);
    expect(robotsPatternMatches('/fish', '/fish/salmon.html')).toBe(true);
  });

  it('tolerates spaces around the colon', () => {
    expect(parseRobots('User-agent : *\nDisallow :  /x\n', 'Bot').isAllowed('/x/1')).toBe(false);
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

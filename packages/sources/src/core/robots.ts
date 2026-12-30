/**
 * robots.txt for crawls (RFC 9309; T-301, TM-DSC-04).
 *
 * Board APIs (Greenhouse, Lever, Ashby JSON endpoints) are documented public
 * APIs and are not crawled; connectors in `crawl` mode go through robots first.
 * Per RFC 9309: 4xx means no restrictions, 5xx or unreachable means disallow
 * everything, files are read up to 500 KiB, and results are cached (24 h here).
 */
import type { Fetcher } from './fetcher.js';
import { HostBudgetExhausted, HostBudgetUnavailable } from './host-budget.js';
import type { Clock, WaitOptions } from './politeness.js';
import { systemClock } from './politeness.js';

interface Rule {
  readonly allow: boolean;
  readonly pattern: string;
}

export interface Robots {
  isAllowed(pathAndQuery: string): boolean;
  /** T-714: the group's Crawl-delay in ms, when it gives one. Applied only when it is stricter. */
  readonly crawlDelayMs?: number;
}

export const ROBOTS_MAX_BYTES = 500 * 1024;
export const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;

const ALLOW_ALL: Robots = { isAllowed: () => true };
const DISALLOW_ALL: Robots = { isAllowed: () => false };

const MAX_PATTERN = 512;
const MAX_PATH = 2048;

/**
 * Matches a robots path pattern (`*` wildcard, trailing `$` anchor) against a path
 * prefix-wise. Iterative wildcard matching with single backtrack point: O(n·m) worst
 * case on bounded inputs, no regular expressions built from remote text.
 */
export function robotsPatternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const pat = anchored ? pattern.slice(0, -1) : pattern;
  const text = path.slice(0, MAX_PATH);
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pat.length && pat[p] !== '*' && pat[p] === text[t]) {
      p += 1;
      t += 1;
    } else if (p < pat.length && pat[p] === '*') {
      star = p;
      mark = t;
      p += 1;
    } else if (p === pat.length && !anchored) {
      return true; // pattern consumed: prefix match
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else {
      return false;
    }
  }
  while (p < pat.length && pat[p] === '*') p += 1;
  return p === pat.length;
}

/** Parses robots.txt and returns the rules for `productToken` (falls back to `*`). */
export function parseRobots(text: string, productToken: string): Robots {
  const token = productToken.toLowerCase();
  type Group = { agents: string[]; rules: Rule[]; crawlDelayMs?: number };
  const groups: Group[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current && key === 'crawl-delay') {
      // Seconds, possibly fractional. Anything else is ignored; the largest value in a group wins.
      if (/^\d{1,6}(\.\d{1,3})?$/.test(value)) {
        const ms = Math.round(Number(value) * 1000);
        current.crawlDelayMs = Math.max(current.crawlDelayMs ?? 0, ms);
      }
      continue;
    }
    if (!current || (key !== 'allow' && key !== 'disallow')) continue;
    if (value === '' || value.length > MAX_PATTERN) continue; // empty Disallow allows everything
    current.rules.push({ allow: key === 'allow', pattern: value });
  }
  const mine = groups.filter((g) => g.agents.includes(token));
  const chosen = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.crawlDelayMs ?? 0);
  const crawlDelayMs = delays.length > 0 ? Math.max(...delays) : 0;
  const delay = crawlDelayMs > 0 ? { crawlDelayMs } : {};
  if (rules.length === 0) return crawlDelayMs > 0 ? { ...ALLOW_ALL, ...delay } : ALLOW_ALL;
  return {
    ...delay,
    isAllowed(pathAndQuery) {
      let best: Rule | undefined;
      for (const r of rules) {
        if (!robotsPatternMatches(r.pattern, pathAndQuery)) continue;
        if (
          !best ||
          r.pattern.length > best.pattern.length ||
          (r.pattern.length === best.pattern.length && r.allow)
        ) {
          best = r;
        }
      }
      return best ? best.allow : true;
    },
  };
}

/** Fetches and caches robots.txt per origin. */
export class RobotsCache {
  private readonly cache = new Map<string, { robots: Robots; expires: number }>();

  constructor(
    private readonly fetcher: Fetcher,
    private readonly productToken: string,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * T-823: `opts` is the calling refresh's abort signal and deadline. The robots.txt request waits
   * for the host like any other, so it leaves the line the same way.
   */
  async forUrl(url: URL, opts: WaitOptions = {}): Promise<Robots> {
    const origin = url.origin;
    const hit = this.cache.get(origin);
    if (hit && hit.expires > this.clock.now()) return hit.robots;
    const robots = await this.load(origin, opts);
    this.cache.set(origin, { robots, expires: this.clock.now() + ROBOTS_TTL_MS });
    return robots;
  }

  /**
   * T-714: the Crawl-delay robots.txt asked of us for this host, if its file is cached. Read
   * synchronously by the shared budget; never fetches.
   */
  crawlDelayMsFor(host: string): number | undefined {
    const hit = this.cache.get(`https://${host}`);
    if (!hit || hit.expires <= this.clock.now()) return undefined;
    return hit.robots.crawlDelayMs;
  }

  async isAllowed(url: URL, opts: WaitOptions = {}): Promise<boolean> {
    return (await this.forUrl(url, opts)).isAllowed(`${url.pathname}${url.search}`);
  }

  private async load(origin: string, opts: WaitOptions): Promise<Robots> {
    try {
      const res = await this.fetcher(
        { url: `${origin}/robots.txt`, accept: 'text/plain', deadlineAtMs: opts.deadlineAtMs },
        opts.signal,
      );
      if (res.status >= 200 && res.status < 300) {
        return parseRobots(
          res.body.subarray(0, ROBOTS_MAX_BYTES).toString('utf8'),
          this.productToken,
        );
      }
      if (res.status >= 400 && res.status < 500) return ALLOW_ALL;
      return DISALLOW_ALL;
    } catch (err) {
      // T-714: a budget refusal is not an answer from the host; nothing is cached, the board defers.
      if (err instanceof HostBudgetExhausted || err instanceof HostBudgetUnavailable) throw err;
      // T-823: the caller gave up, the host did not answer. Nothing is cached, so the next refresh
      // asks again instead of finding the host closed for a day.
      if (opts.signal?.aborted === true) throw err;
      return DISALLOW_ALL;
    }
  }
}

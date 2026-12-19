/**
 * robots.txt for crawls (RFC 9309; T-301, TM-DSC-04).
 *
 * Board APIs (Greenhouse, Lever, Ashby JSON endpoints) are documented public
 * APIs and are not crawled; connectors in `crawl` mode go through robots first.
 * Per RFC 9309: 4xx means no restrictions, 5xx or unreachable means disallow
 * everything, files are read up to 500 KiB, and results are cached (24 h here).
 */
import type { Fetcher } from './fetcher.js';
import type { Clock } from './politeness.js';
import { systemClock } from './politeness.js';

interface Rule {
  readonly allow: boolean;
  readonly pattern: string;
  readonly regex: RegExp;
}

export interface Robots {
  isAllowed(pathAndQuery: string): boolean;
}

export const ROBOTS_MAX_BYTES = 500 * 1024;
export const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;

const ALLOW_ALL: Robots = { isAllowed: () => true };
const DISALLOW_ALL: Robots = { isAllowed: () => false };

function compile(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Parses robots.txt and returns the rules for `productToken` (falls back to `*`). */
export function parseRobots(text: string, productToken: string): Robots {
  const token = productToken.toLowerCase();
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] ?? '').toLowerCase();
    const value = (m[2] ?? '').trim();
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
    if (!current || (key !== 'allow' && key !== 'disallow')) continue;
    if (value === '') continue; // empty Disallow allows everything
    current.rules.push({ allow: key === 'allow', pattern: value, regex: compile(value) });
  }
  const mine = groups.filter((g) => g.agents.includes(token));
  const chosen = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  if (rules.length === 0) return ALLOW_ALL;
  return {
    isAllowed(pathAndQuery) {
      let best: Rule | undefined;
      for (const r of rules) {
        if (!r.regex.test(pathAndQuery)) continue;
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

  async forUrl(url: URL): Promise<Robots> {
    const origin = url.origin;
    const hit = this.cache.get(origin);
    if (hit && hit.expires > this.clock.now()) return hit.robots;
    const robots = await this.load(origin);
    this.cache.set(origin, { robots, expires: this.clock.now() + ROBOTS_TTL_MS });
    return robots;
  }

  async isAllowed(url: URL): Promise<boolean> {
    return (await this.forUrl(url)).isAllowed(`${url.pathname}${url.search}`);
  }

  private async load(origin: string): Promise<Robots> {
    try {
      const res = await this.fetcher({ url: `${origin}/robots.txt`, accept: 'text/plain' });
      if (res.status >= 200 && res.status < 300) {
        return parseRobots(
          res.body.subarray(0, ROBOTS_MAX_BYTES).toString('utf8'),
          this.productToken,
        );
      }
      if (res.status >= 400 && res.status < 500) return ALLOW_ALL;
      return DISALLOW_ALL;
    } catch {
      return DISALLOW_ALL;
    }
  }
}

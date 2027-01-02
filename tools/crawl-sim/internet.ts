/**
 * T-832: the fake internet. It is the crawler's transport, the one place the real code opens a
 * socket, so everything above it is the product: the safe fetcher, robots, the host limiter, the
 * shared budget and the six real connectors. Each answer takes a drawn latency on the simulated
 * clock. The internet also misbehaves the way real sites do, by plan (an outage, a throttled
 * hour, a bot check) and at random (a server error, a connection that hangs).
 *
 * It keeps its own log of what arrived, per host and per second and hour. The budget check reads
 * that log, never the limiter's counters.
 */
import { Readable } from 'node:stream';
import {
  FetchPolicyError,
  type Resolver,
  type Transport,
  type TransportResponse,
} from '../../packages/sources/src/index.js';
import { ask, detailBody, listBody, teamtailorFeed, type Asked } from './content.js';
import { HOUR_MS, unit, type SimBoard, type World } from './world.js';

export interface Outage {
  /** The host, or a suffix such as `.recruitee.com`. */
  readonly host: string;
  readonly fromMs: number;
  readonly toMs: number;
  /** `down` answers 503, `throttled` 429 with Retry-After, `bot_check` a challenge page. */
  readonly kind: 'down' | 'throttled' | 'bot_check';
}

export interface InternetOptions {
  readonly world: World;
  readonly seed: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** The length of a host's budget window, for the busiest-window count. */
  readonly windowMsOf: (host: string) => number;
  readonly outages?: readonly Outage[];
  /** Share of requests answered with a 500. */
  readonly errorRate?: number;
  /** Share of requests whose connection hangs and is reset after `hangMs`. */
  readonly hangRate?: number;
  readonly hangMs?: number;
  /** Hiring systems whose lists carry an ETag and answer 304 to a matching one. */
  readonly etagFor?: readonly string[];
}

/** Latency in ms: log-normal with the given median and 95th percentile. */
function latency(median: number, p95: number, ...key: readonly number[]): number {
  const sigma = Math.log(p95 / median) / 1.645;
  const u = Math.max(unit(...key, 1), 1e-12);
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * unit(...key, 2));
  return Math.round(median * Math.exp(sigma * z));
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  text: JSON.stringify(body),
});
type Answer = ReturnType<typeof json>;
/** Systems where every employer has a host of its own. */
const OWN_HOST_SYSTEMS = ['recruitee', 'teamtailor'] as const;
const text = (status: number, body: string, headers: Record<string, string> = {}): Answer => ({
  status,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  text: body,
});

export interface HostCount {
  readonly host: string;
  readonly requests: number;
  /** The most in any one second-window and any one clock hour. */
  readonly peakWindow: number;
  readonly peakHour: number;
}

interface Counter {
  requests: number;
  window: number;
  inWindow: number;
  hour: number;
  inHour: number;
  peakWindow: number;
  peakHour: number;
}

export class Internet {
  private readonly o: InternetOptions;
  private serial = 0;
  private readonly hosts = new Map<string, Counter>();
  /** Requests by what they asked for. */
  readonly asked = { robots: 0, list: 0, detail: 0, other: 0 };
  /** Answers that were a planned or random fault. */
  readonly faults = { down: 0, throttled: 0, bot_check: 0, error: 0, hang: 0, not_found: 0 };

  constructor(options: InternetOptions) {
    this.o = options;
  }

  /** Recruitee and Teamtailor have one host per employer; a dead one no longer resolves. */
  readonly resolve: Resolver = (hostname) => {
    const host = hostname.toLowerCase();
    for (const ats of OWN_HOST_SYSTEMS) {
      if (!host.endsWith(`.${ats}.com`)) continue;
      const board = this.o.world.board(ats, host.slice(0, -`.${ats}.com`.length));
      if (board === undefined || board.dead)
        return Promise.reject(new FetchPolicyError('dns_no_answer', 'no such host'));
    }
    return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
  };

  readonly transport: Transport = async (req) => {
    const host = req.url.hostname.toLowerCase();
    const at = this.o.now();
    this.serial += 1;
    this.count(host, at);
    const api = !OWN_HOST_SYSTEMS.some((ats) => host.endsWith(`.${ats}.com`));
    const wait = api
      ? latency(400, 1_500, this.o.seed, this.serial)
      : latency(1_200, 4_000, this.o.seed, this.serial);
    if (unit(this.o.seed, this.serial, 3) < (this.o.hangRate ?? 0)) {
      this.faults.hang += 1;
      await this.o.sleep(this.o.hangMs ?? 15_000);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    await this.o.sleep(wait);
    return respond(this.answer(req.url, req.headers, host, at));
  };

  /** Arrivals come in time order, so a running count per host finds the busiest window and hour. */
  private count(host: string, at: number): void {
    const window = Math.floor(at / this.o.windowMsOf(host));
    const hour = Math.floor(at / HOUR_MS);
    const c = this.hosts.get(host) ?? {
      requests: 0,
      window,
      inWindow: 0,
      hour,
      inHour: 0,
      peakWindow: 0,
      peakHour: 0,
    };
    if (c.window !== window) Object.assign(c, { window, inWindow: 0 });
    if (c.hour !== hour) Object.assign(c, { hour, inHour: 0 });
    c.requests += 1;
    c.inWindow += 1;
    c.inHour += 1;
    c.peakWindow = Math.max(c.peakWindow, c.inWindow);
    c.peakHour = Math.max(c.peakHour, c.inHour);
    this.hosts.set(host, c);
  }

  /** True when a bot check ever stands in front of this board: the crawler must stay away. */
  barred(board: SimBoard): boolean {
    if (board.ats !== 'recruitee') return false;
    const host = `${board.slug}.recruitee.com`;
    return (this.o.outages ?? []).some((x) => x.kind === 'bot_check' && host.endsWith(x.host));
  }

  private answer(
    url: URL,
    headers: Readonly<Record<string, string>>,
    host: string,
    at: number,
  ): Answer {
    const outage = (this.o.outages ?? []).find(
      (x) => at >= x.fromMs && at < x.toMs && (host === x.host || host.endsWith(x.host)),
    );
    if (outage !== undefined) return this.planned(outage);
    const asked = ask(this.o.world, url);
    this.asked[asked.kind === 'unknown_board' ? 'other' : asked.kind] += 1;
    if (asked.kind === 'robots') return text(404, 'Not found');
    if (unit(this.o.seed, this.serial, 4) < (this.o.errorRate ?? 0)) {
      this.faults.error += 1;
      return text(500, 'Internal error');
    }
    if (asked.kind === 'list') return this.list(asked.board, asked, headers, at);
    if (asked.kind === 'detail') return this.detail(asked.board, asked.id, at);
    this.faults.not_found += 1;
    return text(404, 'Not found');
  }

  private planned(outage: Outage): Answer {
    this.faults[outage.kind] += 1;
    if (outage.kind === 'down') return text(503, 'Service unavailable');
    if (outage.kind === 'throttled') return text(429, 'Slow down', { 'retry-after': '120' });
    return text(403, '<html><body>Checking your browser</body></html>', {
      'cf-mitigated': 'challenge',
    });
  }

  private list(
    board: SimBoard,
    asked: Extract<Asked, { kind: 'list' }>,
    headers: Readonly<Record<string, string>>,
    at: number,
  ): Answer {
    const { world } = this.o;
    if (board.dead) {
      this.faults.not_found += 1;
      // SmartRecruiters answers an unknown company with an empty list, the others with a 404.
      return board.ats === 'smartrecruiters'
        ? json(200, { offset: 0, totalFound: 0, content: [] })
        : text(404, 'Not found');
    }
    world.advance(board, at);
    const etag = `"${board.slug}-${String(board.version)}"`;
    const sends = (this.o.etagFor ?? []).includes(board.ats);
    const last = asked.offset + asked.limit >= board.postings.length;
    if (last) board.lastServedMs = at;
    if (sends && headers['if-none-match'] === etag) return json(304, '', { etag });
    const end = Math.min(board.postings.length, asked.offset + asked.limit);
    for (let i = asked.offset; i < end; i += 1) {
      const p = board.postings[i];
      if (p !== undefined) p.servedMs ??= at;
    }
    if (board.ats === 'teamtailor') {
      return text(200, teamtailorFeed(world, board, asked.offset, asked.limit), {
        'content-type': 'application/rss+xml; charset=utf-8',
      });
    }
    return json(200, listBody(world, board, asked.offset, asked.limit), sends ? { etag } : {});
  }

  private detail(board: SimBoard, id: string, at: number): Answer {
    this.o.world.advance(board, at);
    const body = board.dead ? null : detailBody(this.o.world, board, id);
    if (body !== null) return json(200, body);
    this.faults.not_found += 1;
    return text(404, 'Not found');
  }

  /** Requests per host, with the busiest window and clock hour of each. */
  counts(): HostCount[] {
    return [...this.hosts].map(([host, c]) => ({
      host,
      requests: c.requests,
      peakWindow: c.peakWindow,
      peakHour: c.peakHour,
    }));
  }

  get requests(): number {
    return this.serial;
  }
}

/**
 * One chunk, never compressed. A real hiring system compresses a large answer, but unzipping runs
 * off the main thread, and the simulated clock moves on whenever nothing it can see is at work:
 * it would jump past a refresh's deadline in the middle of a large list. So the rehearsal's
 * fetcher is given a wire limit as large as the decoded limit instead (rehearsal.ts).
 */
function respond(a: Answer): TransportResponse {
  return {
    status: a.status,
    headers: a.headers,
    body: Readable.from(a.status === 304 ? [] : [Buffer.from(a.text)]),
  };
}

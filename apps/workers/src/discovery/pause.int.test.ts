/**
 * T-950 AC 4 end to end on real Postgres: a host that answers a bot check, and one whose robots.txt
 * refuses the crawl, each pause their board with the reason and the date. Over many simulated
 * loops the board is not claimed again before that date; at the date it is claimed once; a clean
 * answer resumes it and another refusal doubles the pause. No request ever changes its user agent
 * or headers, and nothing is retried.
 */
import { Readable } from 'node:stream';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { type DataAccess } from '@autopilot/db';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  type ListResult,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { originIt } from '@autopilot/observability/testing';
import { runDiscovery, type PauseEvent } from './tick.js';

const it = originIt(vitestIt);
const T0 = new Date('2027-01-05T10:00:00.000Z');
const DAY = 86_400_000;
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

const CLOUDFLARE_PAGE = `<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>
<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;

type Entry = { id: string; title: string };
const JOBS: Entry[] = [
  { id: '1', title: 'Engineer 1' },
  { id: '2', title: 'Engineer 2' },
];

interface Request {
  readonly host: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** What each fake host says. A test flips a host to `fine` to simulate the review passing. */
type Mode = 'fine' | 'cloudflare' | 'robots_refuses';

function connector(): SourceConnector {
  return {
    ats: 'careers',
    mode: 'crawl',
    source: {
      key: 'careers_site',
      name: 'Careers sites',
      licenceNote: 'Synthetic test source.',
      terms: {
        v: 1,
        source: 'careers_site',
        access: 'public_api',
        automatedApply: 'allowed',
        attributionRequired: false,
        rawRetentionDays: 90,
        reviewedAt: '2026-12-19',
      },
    },
    async list(board, client, signal): Promise<ListResult> {
      const res = await client.fetch({ url: board.url ?? '' }, signal);
      const entries = (JSON.parse(res.body.toString('utf8')) as { jobs: Entry[] }).jobs;
      return {
        notModified: false,
        postings: entries.map((e) => ({
          externalId: e.id,
          url: `https://${new URL(board.url ?? '').host}/jobs/${e.id}`,
          payload: e,
        })),
      };
    },
    normalize(p) {
      const e = p.payload as Entry;
      return { externalId: e.id, canonicalUrl: p.url, title: e.title };
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-950 board pauses (worker tick)', () => {
  let tdb: TestDatabase;
  let data: DataAccess & { close(): Promise<void> };
  let clock = T0;
  let requests: Request[] = [];
  let modes: Record<string, Mode> = {};
  let events: PauseEvent[] = [];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('UPDATE company_boards SET retired_at = now()');
    await tdb.pool.query('DELETE FROM crawl_host_holds');
    clock = T0;
    requests = [];
    events = [];
    modes = {
      'careers.cf.test': 'cloudflare',
      'careers.robots.test': 'robots_refuses',
      'careers.fine.test': 'fine',
    };
  });

  const runtime = () =>
    createDiscoveryRuntime({
      userAgent: UA,
      transport: (req) => {
        const host = req.url.hostname;
        requests.push({ host, path: req.url.pathname, headers: req.headers });
        const text = (status: number, type: string, body: string, extra = {}) =>
          Promise.resolve({
            status,
            headers: { 'content-type': type, ...extra },
            body: Readable.from([Buffer.from(body)]),
          });
        const mode = modes[host] ?? 'fine';
        if (req.url.pathname === '/robots.txt') {
          return mode === 'robots_refuses'
            ? text(200, 'text/plain', 'User-agent: *\nDisallow: /\n')
            : text(404, 'text/plain', 'not found');
        }
        if (mode === 'cloudflare') {
          return text(403, 'text/html', CLOUDFLARE_PAGE, { 'cf-mitigated': 'challenge' });
        }
        return text(200, 'application/json', JSON.stringify({ jobs: JOBS }));
      },
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });

  const tick = (worker = 'w1') =>
    runDiscovery(data, new ConnectorRegistry([connector()]), runtime(), 50, {
      worker,
      now: () => clock,
      onPauseEvent: (e) => events.push(e),
    });
  const addBoard = async (host: string, slug: string): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, url) VALUES ('careers', $1, $2) RETURNING id`,
        [`${slug}-${Math.random().toString(36).slice(2)}`, `https://${host}/jobs`],
      )
    ).rows[0]?.id as string;
  const state = async (id: string) =>
    (
      await tdb.pool.query<{
        paused_until: Date | null;
        paused_reason: string | null;
        pause_count: number;
        failure_count: number;
        health: string | null;
      }>(
        'SELECT paused_until, paused_reason, pause_count, failure_count, health FROM company_boards WHERE id = $1',
        [id],
      )
    ).rows[0];
  const hostRequests = (host: string) =>
    requests.filter((r) => r.host === host && r.path !== '/robots.txt').length;

  it('T-950 AC 4 pauses a board behind a bot check, and does not claim it again before the date', async () => {
    const cf = await addBoard('careers.cf.test', 'cf');
    const fine = await addBoard('careers.fine.test', 'fine');
    const first = await tick();
    expect(first).toMatchObject({ boards: 2, paused: 1, ok: 1, failed: 0 });
    const s = await state(cf);
    expect(s?.paused_reason).toBe('bot_check');
    expect(s?.pause_count).toBe(1);
    expect(s?.paused_until).toEqual(new Date(T0.getTime() + 7 * DAY));
    expect(s?.failure_count).toBe(0);
    expect(events).toEqual([
      { kind: 'paused', lane: 'company_site', reason: 'bot_check', hostWide: true },
    ]);
    expect((await state(fine))?.health).toBe('ok');
    const cfRequests = hostRequests('careers.cf.test');
    expect(cfRequests).toBe(1);
    // Many loops over the next six days and 23 hours: the paused board is never touched.
    for (let h = 3; h < 7 * 24; h += 3) {
      clock = hours(h);
      await tdb.pool.query('UPDATE company_boards SET due_at = NULL WHERE id = $1', [fine]);
      await tick();
    }
    expect(hostRequests('careers.cf.test')).toBe(cfRequests);
    expect((await state(cf))?.pause_count).toBe(1);
  });

  it('T-950 AC 4 claims the paused board once at the review, and a clean answer resumes it', async () => {
    const cf = await addBoard('careers.cf.test', 'cf');
    await tick();
    modes['careers.cf.test'] = 'fine';
    clock = new Date(T0.getTime() + 7 * DAY);
    const before = hostRequests('careers.cf.test');
    const review = await tick();
    expect(review).toMatchObject({ boards: 1, ok: 1, paused: 0 });
    expect(hostRequests('careers.cf.test')).toBe(before + 1);
    const s = await state(cf);
    expect([s?.paused_until, s?.paused_reason, s?.pause_count]).toEqual([null, null, 0]);
    expect(events.map((e) => e.kind)).toEqual(['paused', 'resumed']);
    const log = await tdb.pool.query<{ kind: string }>(
      'SELECT kind FROM crawl_board_events WHERE board_id = $1 ORDER BY created_at, id',
      [cf],
    );
    expect(log.rows.map((r) => r.kind)).toEqual(['paused', 'resumed']);
  });

  it('T-950 AC 4 pauses on a robots.txt refusal, and doubles the pause when the review is refused again', async () => {
    const robots = await addBoard('careers.robots.test', 'robots');
    await tick();
    let s = await state(robots);
    expect([s?.paused_reason, s?.pause_count]).toEqual(['robots_disallowed', 1]);
    expect(s?.paused_until).toEqual(new Date(T0.getTime() + 7 * DAY));
    // The refused page was never fetched: only robots.txt was.
    expect(requests.filter((r) => r.host === 'careers.robots.test').map((r) => r.path)).toEqual([
      '/robots.txt',
    ]);
    // Loops before the date touch nothing.
    for (const h of [6, 48, 100, 167]) {
      clock = hours(h);
      expect(await tick()).toMatchObject({ boards: 0 });
    }
    // The review at the date: refused again, so the pause doubles.
    clock = new Date(T0.getTime() + 7 * DAY);
    expect(await tick()).toMatchObject({ boards: 1, paused: 1 });
    s = await state(robots);
    expect(s?.pause_count).toBe(2);
    expect(s?.paused_until).toEqual(new Date(clock.getTime() + 14 * DAY));
    expect(events.map((e) => e.kind)).toEqual(['paused', 'paused']);
  });

  it('T-950 AC 4 holds the whole host behind a bot check, so its other boards wait too', async () => {
    const one = await addBoard('careers.cf.test', 'one');
    await tick();
    const two = await addBoard('careers.cf.test', 'two');
    clock = hours(24);
    expect(await tick()).toMatchObject({ boards: 0 });
    expect((await state(two))?.paused_reason).toBeNull();
    expect(hostRequests('careers.cf.test')).toBe(1);
    const hold = await tdb.pool.query<{ host_key: string; reason: string }>(
      'SELECT host_key, reason FROM crawl_host_holds',
    );
    expect(hold.rows).toEqual([{ host_key: 'careers.cf.test', reason: 'bot_check' }]);
    // Once the hold ends the host is tried again, one board at the review and the other fresh.
    modes['careers.cf.test'] = 'fine';
    clock = new Date(T0.getTime() + 7 * DAY);
    expect(await tick()).toMatchObject({ boards: 2, ok: 2 });
    expect((await state(one))?.pause_count).toBe(0);
  });

  it('T-950 AC 4 never retries, and never changes the user agent or any header', async () => {
    await addBoard('careers.cf.test', 'cf');
    await addBoard('careers.robots.test', 'robots');
    await addBoard('careers.fine.test', 'fine');
    await tick();
    for (const h of [1, 30, 100]) {
      clock = hours(h);
      await tick();
    }
    // Every request to the same place carries the same headers: nothing varies to get past a check.
    const byTarget = new Map<string, Set<string>>();
    for (const r of requests) {
      const key = `${r.host}${r.path}`;
      byTarget.set(key, (byTarget.get(key) ?? new Set()).add(JSON.stringify(r.headers)));
    }
    expect([...byTarget.values()].every((sets) => sets.size === 1)).toBe(true);
    expect(new Set(requests.map((r) => r.headers['user-agent'])).size).toBe(1);
    expect(requests.every((r) => r.headers['user-agent'] === UA)).toBe(true);
    // One page request to the challenged host, one robots.txt and no page for the refusing one.
    expect(hostRequests('careers.cf.test')).toBe(1);
    expect(hostRequests('careers.robots.test')).toBe(0);
  });
});

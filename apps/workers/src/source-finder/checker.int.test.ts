/**
 * T-971 part 3 on real Postgres, through the crawl's own fetch stack with a fake transport.
 * AC 2: a candidate that fails a check gets its reason and never becomes a board or a job; a good
 * one found by a finder becomes a board that is due now, and the next crawl tick reads it.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import {
  boardConnectors,
  ConnectorRegistry,
  createDiscoveryRuntime,
  type SourceConnector,
  type Transport,
  type TransportRequest,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from '../discovery/tick.js';
import { runSourceChecker } from './checker.js';
import { runHomepageFinder } from './index.js';
import { FLAGS } from './__fixtures__/index.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const TITLES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((x) => `Engineer ${x}`);

const ghJob = (slug: string, id: number, title: string) => ({
  id,
  title,
  absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${String(id)}`,
  updated_at: '2026-12-01T00:00:00Z',
  location: { name: 'Berlin' },
});
const ghList = (slug: string, titles: readonly string[]) =>
  JSON.stringify({ jobs: titles.map((t, i) => ghJob(slug, i + 1, t)) });

interface Answer {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
}

/** What each made-up board answers. Anything not named here is a 404. */
function respond(req: TransportRequest): Answer {
  const { hostname, pathname } = req.url;
  if (hostname === 'boards-api.greenhouse.io') {
    const slug = /^\/v1\/boards\/([^/]+)\/jobs/u.exec(pathname)?.[1] ?? '';
    const json = (titles: readonly string[]): Answer => ({
      type: 'application/json',
      body: ghList(slug, titles),
    });
    if (slug === 'good-co' || slug === 'raced-co') return json(['Engineer', 'Designer']);
    if (slug === 'empty-co') return json([]);
    if (slug === 'dup-co-new') return json([...TITLES.slice(0, 9), 'Something Else']);
    if (slug === 'moved-co-new') return json(TITLES);
    if (slug === 'other-co') return json(TITLES.slice(0, 2));
    if (slug === 'flaky-co') return { status: 503, body: 'try later' };
    if (slug === 'guarded-co') {
      return {
        status: 403,
        type: 'text/html',
        body: '<html><title>Just a moment...</title><div id="cf-challenge-running"></div></html>',
      };
    }
    return { status: 404, type: 'application/json', body: '{}' };
  }
  if (hostname === 'api.lever.co') {
    if (pathname === '/robots.txt') {
      return { type: 'text/plain', body: 'User-agent: *\nDisallow: /v0/postings/closed-co\n' };
    }
    return { type: 'application/json', body: '[]' };
  }
  if (hostname === 'good-co.example') {
    if (pathname === '/robots.txt') return { status: 404 };
    return { type: 'text/html', body: '<a href="https://boards.greenhouse.io/good-co">Jobs</a>' };
  }
  return { status: 404 };
}

describe.skipIf(DATABASE_URL === undefined)('the source checker (T-971, real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const requested: string[] = [];
  const transport: Transport = (req) => {
    requested.push(`${req.url.hostname}${req.url.pathname}`);
    const a = respond(req);
    return Promise.resolve({
      status: a.status ?? 200,
      headers: { 'content-type': a.type ?? 'text/plain' },
      body: Readable.from([Buffer.from(a.body ?? '')]),
    });
  };
  const runtime = () =>
    createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
  // Lever read as pages, so its robots.txt is asked; the other five as on main.
  const lever = boardConnectors().forAts('lever');
  if (lever === undefined) throw new Error('no lever reader');
  const crawled: SourceConnector = { ...lever, mode: 'crawl' };
  const registry = new ConnectorRegistry([
    ...['greenhouse', 'ashby', 'smartrecruiters', 'recruitee', 'workable'].flatMap(
      (ats) => boardConnectors().forAts(ats) ?? [],
    ),
    crawled,
  ]);

  const propose = (key: string, url: string, hint: string | null = null, finder = 'common_crawl') =>
    tdb.pool.query(
      `INSERT INTO source_candidates (source_key, url, finder, company_hint) VALUES ($1, $2, $3, $4)`,
      [key, url, finder, hint],
    );
  const gh = (slug: string, hint: string | null = null) =>
    propose(`ats:greenhouse:${slug}`, `https://job-boards.greenhouse.io/${slug}`, hint);
  const candidate = async (key: string) =>
    (
      await tdb.pool.query<{
        status: string;
        reason: string | null;
        attempts: number;
        board_id: string | null;
        moved: string | null;
        days: number | null;
      }>(
        `SELECT status, reason, attempts, board_id, moved_from_board_id AS moved,
                round(extract(epoch FROM next_check_at - now()) / 86400)::int AS days
           FROM source_candidates WHERE source_key = $1`,
        [key],
      )
    ).rows[0];
  const count = async (table: string) =>
    Number(
      (await tdb.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n ?? -1,
    );
  /** A confirmed board of a known company, with open jobs. */
  const known = async (slug: string, domain: string, titles: readonly string[]) => {
    const r = await tdb.pool.query<{ id: string; company_id: string }>(
      `WITH c AS (INSERT INTO companies (name, normalized_name, domain) VALUES ($1, $1, $2) RETURNING id)
       INSERT INTO company_boards (company_id, ats, slug, confirmed_via, last_checked_at, due_at)
       SELECT id, 'ashby', $1, 'import', now(), now() + interval '1 day' FROM c
       RETURNING id, company_id`,
      [slug, domain],
    );
    const board = r.rows[0];
    for (const [n, title] of titles.entries()) {
      await tdb.pool.query(
        `INSERT INTO jobs (title, location, company_id, board_id, external_id, terms_flags, last_seen_at)
         VALUES ($1, 'Berlin', $2, $3, $4, $5::jsonb, now())`,
        [title, board?.company_id, board?.id, `k${String(n)}`, FLAGS],
      );
    }
    return board?.id ?? '';
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    requested.length = 0;
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM source_finder_runs');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it('T-971 AC 2: every candidate that fails a check ends in its reason, with no board and no job', async () => {
    const dupOf = await known('dup-co', 'dup-co.example', TITLES);
    await gh('empty-co');
    await gh('gone-co');
    await gh('guarded-co');
    await gh('dup-co-new', 'dup-co.example');
    await propose('ats:lever:closed-co', 'https://jobs.lever.co/closed-co');
    await propose('site:themuse.com', 'https://www.themuse.com/');
    await propose('site:linkedin.com', 'https://www.linkedin.com/');
    await propose('site:own-site.example', 'https://own-site.example/');
    const boards = await count('company_boards');
    const jobs = await count('jobs');

    const summary = await runSourceChecker({ data, fetcher: runtime().fetcher, registry });
    expect(summary).toEqual({
      checked: 8,
      accepted: 0,
      confirmed: 0,
      rejected: 7,
      duplicate: 1,
      retried: 0,
      released: 0,
    });
    const reason = async (key: string) => {
      const c = await candidate(key);
      return [c?.status, c?.reason, c?.board_id];
    };
    expect(await reason('ats:greenhouse:empty-co')).toEqual(['rejected', 'no_jobs', null]);
    expect(await reason('ats:greenhouse:gone-co')).toEqual(['rejected', 'not_live', null]);
    expect(await reason('ats:greenhouse:guarded-co')).toEqual(['rejected', 'bot_check', null]);
    expect(await reason('ats:lever:closed-co')).toEqual(['rejected', 'robots_disallowed', null]);
    expect(await reason('site:themuse.com')).toEqual(['rejected', 'forbidden_host', null]);
    expect(await reason('site:linkedin.com')).toEqual(['rejected', 'terms', null]);
    expect(await reason('site:own-site.example')).toEqual(['rejected', 'unsupported', null]);
    expect(await reason('ats:greenhouse:dup-co-new')).toEqual([
      'duplicate',
      `same_jobs_as:${dupOf}`,
      null,
    ]);
    expect(await count('company_boards')).toBe(boards);
    expect(await count('jobs')).toBe(jobs);
    // Refused by policy means never asked: no request went to those hosts.
    expect(requested.join(' ')).not.toMatch(/themuse|linkedin|own-site/u);
    // The bot check was met once and left alone.
    expect(requested.filter((r) => r.includes('guarded-co'))).toHaveLength(1);
    // A second run finds nothing to do and asks nothing.
    const asked = requested.length;
    expect((await runSourceChecker({ data, fetcher: runtime().fetcher, registry })).checked).toBe(
      0,
    );
    expect(requested).toHaveLength(asked);
  });

  it('T-971 AC 2: a good source goes from a homepage to its first crawl, hidden until it is confirmed', async () => {
    await tdb.pool.query(
      "INSERT INTO companies (name, domain) VALUES ('Good Co', 'good-co.example')",
    );
    const rt = runtime();
    const found = await runHomepageFinder({ data, fetcher: rt.fetcher });
    expect(found).toMatchObject({ stop: 'done', proposed: 1 });
    expect(await count('company_boards')).toBe(0);

    const checked = await runSourceChecker({ data, fetcher: rt.fetcher, registry });
    expect(checked).toMatchObject({ checked: 1, accepted: 1 });
    // The checker read the listing and stored none of it.
    expect(await count('jobs')).toBe(0);
    const board = await tdb.pool.query<{
      id: string;
      ats: string;
      slug: string;
      key: string;
      via: string;
      confirmed: string | null;
      lane: string;
      due: boolean;
      company: string;
      domain: string | null;
      companies: number;
    }>(
      `SELECT b.id, b.ats, b.slug, b.source_key AS key, b.discovered_via AS via,
              b.confirmed_via AS confirmed, b.crawl_lane AS lane, b.due_at <= now() AS due,
              c.name AS company, c.domain, (SELECT count(*)::int FROM companies) AS companies
         FROM company_boards b JOIN companies c ON c.id = b.company_id`,
    );
    expect(board.rows).toEqual([
      {
        id: expect.any(String) as string,
        ats: 'greenhouse',
        slug: 'good-co',
        key: 'ats:greenhouse:good-co',
        via: 'homepage',
        // T-894 section 7: nobody confirmed it, and it has a company of its own, not the one
        // whose homepage named it.
        confirmed: null,
        lane: 'ats_feed',
        due: true,
        company: 'good-co',
        domain: null,
        companies: 2,
      },
    ]);
    expect(await candidate('ats:greenhouse:good-co')).toMatchObject({
      status: 'accepted',
      reason: null,
      board_id: board.rows[0]?.id,
    });

    const tick = await runDiscovery(data, boardConnectors(), rt);
    expect(tick).toMatchObject({ boards: 1, ok: 1, jobs: 2 });
    const jobs = await tdb.pool.query<{ title: string }>(
      'SELECT title FROM jobs WHERE board_id = $1 ORDER BY title COLLATE "C"',
      [board.rows[0]?.id],
    );
    expect(jobs.rows.map((j) => j.title)).toEqual(['Designer', 'Engineer']);
  });

  it('a board with the jobs of a retired board is accepted as where that employer moved', async () => {
    const old = await known('moved-co', 'moved-co.example', TITLES);
    await tdb.pool.query(
      "UPDATE company_boards SET retired_at = now(), health = 'gone' WHERE id = $1",
      [old],
    );
    await tdb.pool.query('UPDATE jobs SET closed_at = now() WHERE board_id = $1', [old]);
    await gh('moved-co-new', 'moved-co.example');
    // A company with the same hint but other jobs is no match at all.
    await known('other-co-old', 'other-co.example', ['Nurse', 'Driver', 'Cook']);
    await gh('other-co', 'other-co.example');
    const summary = await runSourceChecker({ data, fetcher: runtime().fetcher, registry });
    expect(summary).toMatchObject({ accepted: 2, duplicate: 0 });
    expect(await candidate('ats:greenhouse:moved-co-new')).toMatchObject({
      status: 'accepted',
      moved: old,
    });
    expect(await candidate('ats:greenhouse:other-co')).toMatchObject({
      status: 'accepted',
      moved: null,
    });
  });

  it('a company a person added is never matched, whatever its name or jobs (condition 5)', async () => {
    const mine = await known('dup-co', 'dup-co.example', TITLES);
    const user = await tdb.pool.query<{ id: string }>(
      "INSERT INTO users (workos_user_id, email) VALUES ('wos-checker', 'checker@example.test') RETURNING id",
    );
    await tdb.pool.query(
      'UPDATE companies SET added_by_user_id = $1 WHERE id = (SELECT company_id FROM company_boards WHERE id = $2)',
      [user.rows[0]?.id, mine],
    );
    await gh('dup-co-new', 'dup-co.example');
    const summary = await runSourceChecker({ data, fetcher: runtime().fetcher, registry });
    expect(summary).toMatchObject({ accepted: 1, duplicate: 0 });
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [user.rows[0]?.id]);
  });

  it('a failure that may pass is tried again after 1, 3 and 7 days, then turned down for good (D5)', async () => {
    await gh('flaky-co');
    const key = 'ats:greenhouse:flaky-co';
    const day = 86_400_000;
    // A second ahead: the row's `next_check_at` is now() in microseconds, this clock is in milliseconds.
    let at = Date.now() + 1000;
    const run = () =>
      runSourceChecker({ data, fetcher: runtime().fetcher, registry, now: () => new Date(at) });
    const seen: unknown[] = [];
    for (const wait of [1, 3, 7]) {
      expect(await run()).toMatchObject({ checked: 1, retried: 1 });
      const c = await candidate(key);
      seen.push([c?.status, c?.reason, c?.attempts]);
      // Not due a day early.
      at += (wait - 1) * day;
      expect((await run()).checked).toBe(0);
      at += day + 1000;
    }
    expect(seen).toEqual([
      ['proposed', 'not_live', 1],
      ['proposed', 'not_live', 2],
      ['proposed', 'not_live', 3],
    ]);
    expect(await run()).toMatchObject({ checked: 1, rejected: 1 });
    expect(await candidate(key)).toMatchObject({ status: 'rejected', reason: 'not_live' });
    expect(await count('company_boards')).toBe(0);
  });

  it('a board somebody stored first under the same key makes the candidate a duplicate, never a second board (condition 2)', async () => {
    await gh('raced-co');
    // While the checker is reading the listing, another writer adds the board.
    const racing: Transport = async (req) => {
      if (req.url.pathname.includes('raced-co')) {
        await tdb.pool.query(
          "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'Raced-Co')",
        );
      }
      return transport(req);
    };
    const rt = createDiscoveryRuntime({
      userAgent: UA,
      transport: racing,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    const summary = await runSourceChecker({ data, fetcher: rt.fetcher, registry });
    expect(summary).toMatchObject({ checked: 1, accepted: 0, duplicate: 1 });
    const boards = await tdb.pool.query<{ id: string }>('SELECT id FROM company_boards');
    expect(boards.rows).toHaveLength(1);
    expect(await candidate('ats:greenhouse:raced-co')).toMatchObject({
      status: 'duplicate',
      reason: `same_jobs_as:${boards.rows[0]?.id ?? ''}`,
    });
    // The company made for the board that was not stored is gone again.
    expect(await count('companies')).toBe(0);
  });

  it('a run that breaks while deciding gives its unfinished candidates back at once', async () => {
    await gh('good-co');
    await gh('nope-co');
    let broke = false;
    const breaking: DataAccess = {
      ...data,
      withSystemTx: (ctx, fn) => {
        if (!broke && /^(accept|reject) a source candidate/u.test(ctx.reason)) {
          broke = true;
          return Promise.reject(new Error('the database went away'));
        }
        return data.withSystemTx(ctx, fn);
      },
    };
    await expect(
      runSourceChecker({ data: breaking, fetcher: runtime().fetcher, registry }),
    ).rejects.toThrow('the database went away');
    const waiting = await tdb.pool.query(
      `SELECT 1 FROM source_candidates WHERE status = 'proposed' AND next_check_at <= now()`,
    );
    expect(waiting.rows).toHaveLength(2);
    // The next run finishes both.
    const again = await runSourceChecker({ data, fetcher: runtime().fetcher, registry });
    expect(again).toMatchObject({ checked: 2, accepted: 1, rejected: 1 });
  });

  it('two checkers never decide one candidate twice, and a lost claim writes nothing', async () => {
    await gh('good-co');
    const rt = runtime();
    const [a, b] = await Promise.all([
      runSourceChecker({ data, fetcher: rt.fetcher, registry }),
      runSourceChecker({ data, fetcher: rt.fetcher, registry }),
    ]);
    expect(a.accepted + b.accepted).toBe(1);
    expect(a.checked + b.checked).toBe(1);
    expect(await count('company_boards')).toBe(1);
  });
});

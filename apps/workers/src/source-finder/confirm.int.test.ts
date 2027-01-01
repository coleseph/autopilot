/**
 * T-971 part 3 with T-894 D2 on real Postgres: a board the checker accepts gets a company only when
 * that company's own front page links to it. The jobs of a retired board, a matching slug and a
 * matching name give it nothing (the reviewer's condition for accepting a moved employer).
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
  createDiscoveryRuntime,
  type Transport,
  type TransportRequest,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from '../discovery/tick.js';
import { runSourceChecker } from './checker.js';
import { FLAGS } from './__fixtures__/index.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const TITLES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((x) => `Engineer ${x}`);
const LINK = '<a href="https://boards.greenhouse.io/acme">Jobs</a>';

interface Answer {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
}

describe.skipIf(DATABASE_URL === undefined)('confirming a board the checker accepted', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  /** What acme.example answers: its front page and its robots.txt. */
  let site: { front: string; robots: string };
  const requested: string[] = [];

  function respond(req: TransportRequest): Answer {
    const { hostname, pathname } = req.url;
    if (hostname === 'boards-api.greenhouse.io') {
      const slug = /^\/v1\/boards\/([^/]+)\/jobs/u.exec(pathname)?.[1] ?? '';
      const jobs = TITLES.map((title, i) => ({
        id: i + 1,
        title,
        absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${String(i + 1)}`,
        updated_at: '2026-12-01T00:00:00Z',
        location: { name: 'Berlin' },
      }));
      return { type: 'application/json', body: JSON.stringify({ jobs }) };
    }
    if (hostname === 'acme.example') {
      if (pathname === '/robots.txt') return { type: 'text/plain', body: site.robots };
      return { type: 'text/html', body: site.front };
    }
    return { status: 404 };
  }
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

  /** Acme: a registry company whose confirmed Ashby board `acme` was retired as gone. */
  async function acme(addedBy: string | null = null) {
    const r = await tdb.pool.query<{ id: string; company_id: string }>(
      `WITH c AS (INSERT INTO companies (name, normalized_name, domain, added_by_user_id)
                  VALUES ('Acme', 'acme', 'acme.example', $1) RETURNING id)
       INSERT INTO company_boards (company_id, ats, slug, confirmed_via, last_checked_at,
                                   retired_at, health)
       SELECT id, 'ashby', 'acme', 'import', now(), now(), 'gone' FROM c
       RETURNING id, company_id`,
      [addedBy],
    );
    const board = r.rows[0];
    if (board === undefined) throw new Error('no board');
    for (const [n, title] of TITLES.entries()) {
      await tdb.pool.query(
        `INSERT INTO jobs (title, location, company_id, board_id, external_id, terms_flags,
                           last_seen_at, closed_at)
         VALUES ($1, 'Berlin', $2, $3, $4, $5::jsonb, now(), now())`,
        [title, board.company_id, board.id, `k${String(n)}`, FLAGS],
      );
    }
    return { boardId: board.id, companyId: board.company_id };
  }
  const check = async () => {
    await tdb.pool.query(
      `INSERT INTO source_candidates (source_key, url, finder, company_hint)
       VALUES ('ats:greenhouse:acme', 'https://job-boards.greenhouse.io/acme', 'common_crawl',
               'acme.example')`,
    );
    const rt = runtime();
    const summary = await runSourceChecker({
      data,
      fetcher: rt.fetcher,
      registry: boardConnectors(),
    });
    const tick = await runDiscovery(data, boardConnectors(), rt);
    return { summary, tick };
  };
  const newBoard = async () =>
    (
      await tdb.pool.query<{ company_id: string; confirmed: string | null; moved: string | null }>(
        `SELECT b.company_id, b.confirmed_via AS confirmed, s.moved_from_board_id AS moved
           FROM company_boards b JOIN source_candidates s ON s.board_id = b.id
          WHERE b.ats = 'greenhouse' AND b.slug = 'acme'`,
      )
    ).rows[0];
  const jobsOf = async (companyId: string) =>
    (
      await tdb.pool.query<{ board_id: string; title: string }>(
        'SELECT board_id, title FROM jobs WHERE company_id = $1 ORDER BY board_id, title COLLATE "C"',
        [companyId],
      )
    ).rows;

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
    site = { front: '<p>Welcome</p>', robots: '' };
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it("a squatted slug with the retired board's jobs enters unconfirmed and leaves the company's jobs unchanged", async () => {
    const old = await acme();
    const before = await jobsOf(old.companyId);
    const { summary, tick } = await check();
    expect(summary).toMatchObject({ accepted: 1, confirmed: 0 });
    expect(tick).toMatchObject({ boards: 1, ok: 1, jobs: TITLES.length });
    const board = await newBoard();
    // Recorded as where the employer may have moved, and nothing more: no company, nobody sees it.
    expect(board).toMatchObject({ confirmed: null, moved: old.boardId });
    expect(board?.company_id).not.toBe(old.companyId);
    expect(await jobsOf(old.companyId)).toEqual(before);
    expect(requested).toContain('acme.example/');
  });

  it("the company's own front page links to the board: it becomes that company's, by domain_link", async () => {
    const old = await acme();
    site.front = LINK;
    const { summary, tick } = await check();
    expect(summary).toMatchObject({ accepted: 1, confirmed: 1 });
    expect(await newBoard()).toEqual({
      company_id: old.companyId,
      confirmed: 'domain_link',
      moved: old.boardId,
    });
    expect(tick).toMatchObject({ jobs: TITLES.length });
    expect((await jobsOf(old.companyId)).length).toBe(2 * TITLES.length);
  });

  it('robots.txt closes the front page: the board stays unconfirmed and the page is not read', async () => {
    const old = await acme();
    site = { front: LINK, robots: 'User-agent: *\nDisallow: /\n' };
    const { summary } = await check();
    expect(summary).toMatchObject({ accepted: 1, confirmed: 0 });
    expect((await newBoard())?.company_id).not.toBe(old.companyId);
    expect(requested).not.toContain('acme.example/');
  });

  it('a company a person added is never asked, even when its page links to the board', async () => {
    const user = await tdb.pool.query<{ id: string }>(
      "INSERT INTO users (workos_user_id, email) VALUES ('wos-confirm', 'confirm@example.test') RETURNING id",
    );
    const old = await acme(user.rows[0]?.id ?? null);
    site.front = LINK;
    const { summary } = await check();
    expect(summary).toMatchObject({ accepted: 1, confirmed: 0 });
    expect((await newBoard())?.company_id).not.toBe(old.companyId);
    expect(requested.filter((r) => r.startsWith('acme.example'))).toEqual([]);
  });
});

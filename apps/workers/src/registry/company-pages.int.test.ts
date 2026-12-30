/**
 * T-951 on real Postgres: users' careers pages are checked by a worker on the safe fetch stack.
 * AC 3: a page that resolves to a private address, or names a forbidden site, is refused and never
 * requested. AC 4: a board with no jobs is reported and does not join the crawl; one with a job does.
 */
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  discoveryConnectors,
  createDiscoveryRuntime,
  type Transport,
  type TransportRequest,
} from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runCompanyPages } from './index.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const LD = '<script type="application/ld+json">{"@type":"JobPosting","title":"x"}</script>';

const JOB = {
  id: 1,
  title: 'Engineer',
  absolute_url: 'https://boards.greenhouse.io/busy-co/jobs/1',
  updated_at: '2026-12-01T00:00:00Z',
};

function respond(req: TransportRequest): { status: number; type: string; body: string } {
  const { hostname, pathname } = req.url;
  if (pathname === '/robots.txt') {
    return hostname === 'closed.example'
      ? { status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /' }
      : { status: 404, type: 'text/plain', body: '' };
  }
  if (hostname === 'boards-api.greenhouse.io') {
    const jobs = /\/(busy|linked|twice|marker)-co\//u.test(pathname) ? [JOB] : [];
    return { status: 200, type: 'application/json', body: JSON.stringify({ jobs }) };
  }
  // A company's own page that links its board, and one that only carries JobPosting markup.
  const linked: Record<string, string> = {
    'self.example': 'linked-co',
    'twice.example': 'twice-co',
  };
  const slug = linked[hostname];
  const body = slug ? `<a href="https://boards.greenhouse.io/${slug}">Jobs</a>` : LD;
  return { status: 200, type: 'text/html', body: `<html>${body}</html>` };
}

describe.skipIf(DATABASE_URL === undefined)('company pages checked by a worker (T-951)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const requested: string[] = [];

  const transport: Transport = (req) => {
    requested.push(`${req.url.hostname}${req.url.pathname}`);
    const r = respond(req);
    return Promise.resolve({
      status: r.status,
      headers: { 'content-type': r.type },
      body: Readable.from([Buffer.from(r.body)]),
    });
  };
  const runtime = () =>
    createDiscoveryRuntime({
      userAgent: UA,
      transport,
      resolve: (host) =>
        Promise.resolve([
          { address: host === 'internal.example' ? '10.0.0.5' : '93.184.216.34', family: 4 },
        ]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
  const ask = async (company: string, url: string) => {
    const r = await tdb.pool.query<{ id: string }>(
      'INSERT INTO company_page_requests (user_id, company, url) VALUES ($1, $2, $3) RETURNING id',
      [user, company, url],
    );
    return r.rows[0]?.id ?? '';
  };
  const outcome = async (id: string) =>
    (
      await tdb.pool.query<{ state: string; reason: string | null }>(
        'SELECT state, reason FROM company_page_requests WHERE id = $1',
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos-pages',
      'pages@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-951 AC 4: a board with no jobs is reported and not stored; one with a job joins the crawl', async () => {
    const empty = await ask('Empty Co', 'https://boards.greenhouse.io/empty-co');
    const busy = await ask('Busy Co', 'https://boards.greenhouse.io/busy-co');
    const page = await ask('Self Hosted', 'https://self.example/careers');
    const summary = await runCompanyPages(data, discoveryConnectors(), runtime());
    expect(summary).toMatchObject({ checked: 3, added: 2, rejected: 1 });
    expect(await outcome(empty)).toEqual({ state: 'rejected', reason: 'no_jobs' });
    expect(await outcome(busy)).toEqual({ state: 'added', reason: null });
    expect(await outcome(page)).toEqual({ state: 'added', reason: null });
    const boards = await tdb.pool.query<{ ats: string; slug: string; via: string }>(
      "SELECT ats, slug, discovered_via AS via FROM company_boards WHERE discovered_via = 'user' ORDER BY slug",
    );
    expect(boards.rows).toEqual([
      { ats: 'greenhouse', slug: 'busy-co', via: 'user' },
      { ats: 'greenhouse', slug: 'linked-co', via: 'user' },
    ]);
  });

  it('T-951 AC 3: a private address and a forbidden site are refused, and never requested', async () => {
    requested.length = 0;
    const internal = await ask('Internal', 'https://internal.example/careers');
    const linkedin = await ask('LinkedIn', 'https://www.linkedin.com/company/acme/jobs');
    const closed = await ask('Closed', 'https://closed.example/careers');
    await runCompanyPages(data, discoveryConnectors(), runtime());
    // The robots.txt fetch to a private address is refused by the safe fetcher, so the page counts as closed to us.
    expect(await outcome(internal)).toMatchObject({ state: 'rejected' });
    expect(await outcome(linkedin)).toEqual({ state: 'rejected', reason: 'aggregator' });
    expect(await outcome(closed)).toEqual({ state: 'rejected', reason: 'robots' });
    expect(requested.filter((r) => r.startsWith('internal.example'))).toEqual([]);
    expect(requested.filter((r) => r.includes('linkedin'))).toEqual([]);
    expect(requested.filter((r) => r.startsWith('closed.example'))).toEqual([
      'closed.example/robots.txt',
    ]);
    const boards = await tdb.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM company_boards WHERE discovered_via = 'user'",
    );
    expect(boards.rows[0]?.n).toBe('2');
  });

  it('T-951 AC 4: a page with only JobPosting markup is refused while no reader can read it', async () => {
    const id = await ask('Markup Only', 'https://markup.example/careers');
    await runCompanyPages(data, discoveryConnectors(), runtime());
    expect(await outcome(id)).toEqual({ state: 'rejected', reason: 'unsupported' });
  });

  it('T-894 AC 1: the name a user types reaches no table but their own request row', async () => {
    const marker = 'zzmarker-typed-name-4711';
    const id = await ask(`Stripe ${marker}`, 'https://boards.greenhouse.io/marker-co');
    await runCompanyPages(data, discoveryConnectors(), runtime());
    expect(await outcome(id)).toEqual({ state: 'added', reason: null });
    const cols = await tdb.pool.query<{ t: string; c: string }>(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'ARRAY')
         AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE')`,
    );
    const holding: string[] = [];
    for (const { t, c } of cols.rows) {
      const r = await tdb.pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM "${t}" WHERE "${c}"::text ILIKE $1`,
        [`%${marker}%`],
      );
      if (r.rows[0]?.n !== '0') holding.push(`${t}.${c}`);
    }
    expect(holding).toEqual(['company_page_requests.company']);
    const name = await tdb.pool.query<{ name: string }>(
      "SELECT c.name FROM company_boards b JOIN companies c ON c.id = b.company_id WHERE b.slug = 'marker-co'",
    );
    expect(name.rows).toEqual([{ name: 'marker-co' }]);
  });

  it('writes each outcome once: a second run finds nothing pending', async () => {
    const summary = await runCompanyPages(data, discoveryConnectors(), runtime());
    expect(summary.checked).toBe(0);
  });

  it('two tasks running at once fetch a page once: the second finds it claimed', async () => {
    requested.length = 0;
    const id = await ask('Twice', 'https://twice.example/careers');
    const [a, b] = await Promise.all([
      runCompanyPages(data, discoveryConnectors(), runtime()),
      runCompanyPages(data, discoveryConnectors(), runtime()),
    ]);
    expect(a.checked + b.checked).toBe(1);
    expect(await outcome(id)).toEqual({ state: 'added', reason: null });
    expect(requested.filter((r) => r === 'twice.example/careers')).toHaveLength(1);
  });
});

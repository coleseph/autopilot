/**
 * T-971 part 2 on real Postgres: the three finders write candidates and nothing else.
 * AC 1: a board seen by all three finders, under several address forms, is one candidate.
 * AC 3: a run stops at its request, byte or time limit, the next run goes on from the next unread
 * page, and a run whose lease another worker took writes nothing more.
 * The index is a recorded page served by a fake fetcher; no test makes a live request.
 */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { boardConnectors } from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runCommonCrawlFinder, runHomepageFinder, runPostingLinkFinder } from './index.js';
import { sourceFinderJobs } from './jobs.js';
import { budget, fake, FLAGS, index, pagesAsked, record, RECORDED } from './__fixtures__/index.js';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('the source finders (T-971, real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();

  const candidates = async () =>
    (
      await tdb.pool.query<{
        key: string;
        url: string;
        finder: string;
        evidence: string | null;
        hint: string | null;
        by_user: boolean;
        seen: number;
        status: string;
      }>(
        `SELECT source_key AS key, url, finder, evidence_url AS evidence, company_hint AS hint,
                found_by_user AS by_user, seen_count AS seen, status
           FROM source_candidates ORDER BY source_key COLLATE "C"`,
      )
    ).rows;
  const runs = async (finder: string) =>
    (
      await tdb.pool.query<{ reason: string | null; requests: number; cursor: unknown }>(
        `SELECT stop_reason AS reason, requests, cursor FROM source_finder_runs
          WHERE finder = $1 ORDER BY started_at, id`,
        [finder],
      )
    ).rows;
  const company = async (name: string, domain: string, addedBy: string | null = null) =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO companies (name, domain, added_by_user_id) VALUES ($1, $2, $3) RETURNING id',
        [name, domain, addedBy],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos-finder',
      'finder@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM source_finder_runs');
    await tdb.pool.query('DELETE FROM company_page_requests');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it('T-971 AC 1: a board all three finders see, in several forms, is one candidate', async () => {
    // The index: the recorded page (four Greenhouse forms of one board, two Ashby boards that
    // differ in case, two LinkedIn addresses).
    const idx = index(1, () => RECORDED);
    const first = await runCommonCrawlFinder({ data, fetcher: idx.fetcher });
    expect(first).toMatchObject({ stop: 'done', proposed: 3, seenAgain: 0, known: 0 });

    // A homepage that links the same board in a fifth form, and a board the registry has already.
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('lever', 'known-co')");
    await company('Acme', 'acme.example');
    const site = fake((url) =>
      url.pathname === '/robots.txt'
        ? { status: 404 }
        : {
            body: `<a href="https://boards.greenhouse.io/embed/job_board?for=ACME">Open roles</a>
                   <a href="https://jobs.lever.co/Known-Co/">More</a>`,
          },
    );
    const second = await runHomepageFinder({ data, fetcher: site.fetcher });
    expect(second).toMatchObject({ stop: 'done', proposed: 0, seenAgain: 1, known: 1 });
    expect(site.log).toEqual(['https://acme.example/robots.txt', 'https://acme.example/']);

    // A feed posting whose address is on that board, and one on a job board that is no source.
    const feed = await tdb.pool.query<{ id: string; company_id: string }>(
      `WITH c AS (INSERT INTO companies (name) VALUES ('Feed') RETURNING id)
       INSERT INTO company_boards (company_id, ats, slug, discovered_via)
       SELECT id, 'remotive', 'all', 'feed' FROM c RETURNING id, company_id`,
    );
    for (const [n, url] of [
      'https://job-boards.greenhouse.io/acme/jobs/777?gh_jid=777',
      'https://www.themuse.com/jobs/acme/engineer',
      'https://www.linkedin.com/jobs/view/1',
    ].entries()) {
      await tdb.pool.query(
        `INSERT INTO jobs (title, company_id, board_id, external_id, canonical_url, terms_flags)
         VALUES ('Engineer', $1, $2, $3, $4, $5::jsonb)`,
        [feed.rows[0]?.company_id, feed.rows[0]?.id, `x${String(n)}`, url, FLAGS],
      );
    }
    const none = fake(() => undefined);
    const third = await runPostingLinkFinder({ data, fetcher: none.fetcher });
    expect(third).toMatchObject({ stop: 'done', proposed: 0, seenAgain: 1, requests: 0 });
    expect(none.log).toEqual([]);

    const rows = await candidates();
    expect(rows.map((r) => [r.key, r.seen, r.finder, r.status])).toEqual([
      ['ats:ashby:Orbit', 1, 'common_crawl', 'proposed'],
      ['ats:ashby:orbit', 1, 'common_crawl', 'proposed'],
      ['ats:greenhouse:acme', 6, 'common_crawl', 'proposed'],
    ]);
    expect(rows[2]?.url).toBe('https://job-boards.greenhouse.io/acme');
    expect(JSON.stringify(rows)).not.toMatch(/linkedin|themuse|known-co/i);
    // Finders write candidates only: no board and no job appeared.
    const boards = await tdb.pool.query('SELECT 1 FROM company_boards');
    expect(boards.rowCount).toBe(2);
  });

  it('T-971 AC 3: a request limit of 10 stops the run after exactly 10 requests, and the next run goes on from the next unread page', async () => {
    const idx = index(30, (n) => record(`co-${String(n)}`));
    const limits = { common_crawl: budget({ requests: 10 }) };
    const first = await runCommonCrawlFinder({ data, fetcher: idx.fetcher, budgets: limits });
    expect(first).toMatchObject({ stop: 'requests', requests: 10 });
    expect(idx.log).toHaveLength(10);
    // The list of crawls and the page count are requests too, so the run read pages 0 to 7.
    expect(pagesAsked(idx.log)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(first.proposed).toBe(8);

    const before = idx.log.length;
    const second = await runCommonCrawlFinder({ data, fetcher: idx.fetcher, budgets: limits });
    expect(second).toMatchObject({ stop: 'requests', requests: 10 });
    // The second run asks for the list of crawls, then goes straight on at page 8.
    expect(pagesAsked(idx.log.slice(before))).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect((await candidates()).map((r) => r.seen)).toEqual(Array.from({ length: 17 }, () => 1));
    expect((await runs('common_crawl')).map((r) => [r.reason, r.requests])).toEqual([
      ['requests', 10],
      ['requests', 10],
    ]);
  });

  it('T-971 AC 3: the byte limit and the time limit each stop a run, with what it read kept', async () => {
    const big = index(30, (n) => record(`big-${String(n)}`) + ' '.repeat(600));
    const bytes = await runCommonCrawlFinder({
      data,
      fetcher: big.fetcher,
      budgets: { common_crawl: budget({ megabytes: 0.002 }) },
    });
    expect(bytes.stop).toBe('bytes');
    expect(bytes.bytes).toBeGreaterThanOrEqual(2000);
    expect(bytes.bytes).toBeLessThan(2000 + 700);
    expect(pagesAsked(big.log)).toEqual([0, 1, 2, 3]);

    // A clock that moves two minutes at every request: a five-minute run makes three.
    let clock = 0;
    const slow = index(
      30,
      (n) => record(`slow-${String(n)}`),
      () => {
        clock += 120_000;
        return Promise.resolve();
      },
    );
    const time = await runCommonCrawlFinder({
      data,
      fetcher: slow.fetcher,
      clockMs: () => clock,
      budgets: { common_crawl: budget({ minutes: 5 }) },
    });
    expect(time.stop).toBe('time');
    expect(pagesAsked(slow.log)).toEqual([4, 5, 6]);
    expect((await candidates()).map((r) => r.key)).toEqual([
      'ats:greenhouse:big-0',
      'ats:greenhouse:big-1',
      'ats:greenhouse:big-2',
      'ats:greenhouse:big-3',
      'ats:greenhouse:slow-4',
      'ats:greenhouse:slow-5',
      'ats:greenhouse:slow-6',
    ]);
  });

  it('T-971 AC 3: a run whose lease another worker took writes nothing more; a second run waits', async () => {
    let busy: unknown;
    const idx = index(
      30,
      (n) => record(`mine-${String(n)}`),
      async (n) => {
        if (n !== 2) return;
        // While page 2 is being read: a second run finds the finder held and makes no request...
        const other = fake(() => undefined);
        busy = await runCommonCrawlFinder({ data, fetcher: other.fetcher, worker: 'w2' });
        expect(other.log).toEqual([]);
        // ...then the lease runs out and another worker takes the finder over.
        await tdb.pool.query(
          "UPDATE source_finder_runs SET leased_by = 'w3' WHERE stopped_at IS NULL",
        );
      },
    );
    const lost = await runCommonCrawlFinder({ data, fetcher: idx.fetcher, worker: 'w1' });
    expect(busy).toMatchObject({ stop: 'busy', requests: 0 });
    expect(lost.stop).toBe('lease_lost');
    expect(pagesAsked(idx.log)).toEqual([0, 1, 2]);
    // Page 2 was read after the takeover: neither its board nor its place in the index was saved.
    expect((await candidates()).map((r) => r.key)).toEqual([
      'ats:greenhouse:mine-0',
      'ats:greenhouse:mine-1',
    ]);
    const open = await runs('common_crawl');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ reason: null, cursor: { page: 2 } });

    // A run whose lease ran out is closed by the next start, which resumes at its saved page.
    await tdb.pool.query(
      "UPDATE source_finder_runs SET lease_until = now() - interval '1 second' WHERE stopped_at IS NULL",
    );
    const next = index(30, (n) => record(`mine-${String(n)}`));
    const done = await runCommonCrawlFinder({ data, fetcher: next.fetcher, worker: 'w4' });
    expect(done.stop).toBe('done');
    expect(pagesAsked(next.log)).toEqual(Array.from({ length: 28 }, (_, i) => i + 2));
    expect((await runs('common_crawl')).map((r) => r.reason)).toEqual(['lease_lost', 'done']);
  });

  it('the index finder rests for a week after reading a crawl to its end, then looks for a newer one', async () => {
    const idx = index(1, () => record('once'));
    expect((await runCommonCrawlFinder({ data, fetcher: idx.fetcher })).stop).toBe('done');
    const asked = idx.log.length;
    const rest = await runCommonCrawlFinder({ data, fetcher: idx.fetcher });
    expect(rest).toMatchObject({ stop: 'idle', requests: 0 });
    expect(idx.log).toHaveLength(asked);
    const later = () => new Date(Date.now() + 8 * 86_400_000);
    const again = await runCommonCrawlFinder({ data, fetcher: idx.fetcher, now: later });
    // The same crawl is still the newest: one request to learn that, and nothing is read twice.
    expect(again).toMatchObject({ stop: 'done', requests: 1, proposed: 0, seenAgain: 0 });
  });

  it('an index that answers with an error ends the run without losing its place', async () => {
    const down = fake(() => ({ status: 503, body: 'SlowDown' }));
    const r = await runCommonCrawlFinder({ data, fetcher: down.fetcher });
    expect(r).toMatchObject({ stop: 'error', requests: 1 });
    expect(await runs('common_crawl')).toEqual([{ reason: 'error', requests: 1, cursor: null }]);
  });

  it('the homepage finder visits each company once a pass, stops at its company limit, and never visits a company a person added (condition 5)', async () => {
    for (const n of [1, 2, 3, 4]) await company(`Co ${String(n)}`, `co${String(n)}.example`);
    await company('Typed by a person', 'typed.example', user);
    await company('No domain', '');
    const withBoard = await company('Has a board', 'has-board.example');
    await tdb.pool.query(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'lever', 'has-board')",
      [withBoard],
    );
    const site = fake((url) =>
      url.pathname === '/robots.txt'
        ? { status: 404 }
        : { body: `<a href="https://jobs.lever.co/${url.hostname.split('.')[0] ?? ''}">Jobs</a>` },
    );
    const limits = { homepage: budget({ items: 3 }) };
    const first = await runHomepageFinder({ data, fetcher: site.fetcher, budgets: limits });
    expect(first).toMatchObject({ stop: 'done', requests: 6, proposed: 3 });
    const second = await runHomepageFinder({ data, fetcher: site.fetcher, budgets: limits });
    expect(second).toMatchObject({ stop: 'done', requests: 2, proposed: 1 });
    const hosts = new Set(site.log.map((u) => new URL(u).hostname));
    expect([...hosts].sort()).toEqual(['co1.example', 'co2.example', 'co3.example', 'co4.example']);
    expect(site.log).toHaveLength(8);
    const rows = await candidates();
    expect(rows.map((r) => r.key).sort()).toEqual([
      'ats:lever:co1',
      'ats:lever:co2',
      'ats:lever:co3',
      'ats:lever:co4',
    ]);
    for (const r of rows) expect(r).toMatchObject({ finder: 'homepage', by_user: false });
  });

  it('a company the request limit cannot cover whole is not started, so none is half read and passed over', async () => {
    await company('One', 'one.example');
    await company('Two', 'two.example');
    const site = fake((url) =>
      url.pathname === '/robots.txt' ? { status: 404 } : { body: '<a href="/careers">Careers</a>' },
    );
    const limits = { homepage: budget({ requests: 4 }) };
    const first = await runHomepageFinder({ data, fetcher: site.fetcher, budgets: limits });
    expect(first).toMatchObject({ stop: 'requests', requests: 3 });
    const second = await runHomepageFinder({ data, fetcher: site.fetcher, budgets: limits });
    expect(second).toMatchObject({ stop: 'requests', requests: 3 });
    expect(site.log.map((u) => new URL(u).hostname).sort()).toEqual([
      ...Array.from({ length: 3 }, () => 'one.example'),
      ...Array.from({ length: 3 }, () => 'two.example'),
    ]);
  });

  it('an address a person submitted is kept as its key only: no query, token or name of who sent it (condition 1)', async () => {
    const ask = (url: string, state: string, reason: string | null) =>
      tdb.pool.query(
        `INSERT INTO company_page_requests (user_id, company, url, state, reason, decided_at)
         VALUES ($1, 'Typed Name Ltd', $2, $3, $4, now() - interval '2 minutes')`,
        [user, url, state, reason],
      );
    await ask(
      'https://www.declined.example/careers/open?token=SECRET-123#me',
      'rejected',
      'not_a_board',
    );
    await ask(
      'https://jobs.lever.co/Declined-Co/abc?lever-source=SECRET-456',
      'rejected',
      'not_a_board',
    );
    await ask('https://www.glassdoor.com/Jobs/x?token=SECRET-789', 'rejected', 'not_a_board');
    await ask('https://robots-said-no.example/jobs', 'rejected', 'robots');
    await ask('https://added.example/jobs', 'added', null);
    const none = fake(() => undefined);
    const r = await runPostingLinkFinder({ data, fetcher: none.fetcher });
    expect(r).toMatchObject({ stop: 'done', proposed: 2, requests: 0 });
    const rows = await candidates();
    expect(rows).toEqual([
      {
        key: 'ats:lever:declined-co',
        url: 'https://jobs.lever.co/declined-co',
        finder: 'user',
        evidence: 'https://jobs.lever.co/declined-co',
        hint: null,
        by_user: true,
        seen: 1,
        status: 'proposed',
      },
      {
        key: 'site:declined.example',
        url: 'https://declined.example/',
        finder: 'user',
        evidence: 'https://declined.example/',
        hint: null,
        by_user: true,
        seen: 1,
        status: 'proposed',
      },
    ]);
    const all = await tdb.pool.query<{ row: string }>(
      'SELECT row_to_json(c)::text AS row FROM source_candidates c',
    );
    const text = all.rows.map((x) => x.row).join('\n');
    expect(text).not.toMatch(/SECRET|token|careers\/open|Typed Name|glassdoor/);
    expect(text).not.toContain(user);
    expect(JSON.stringify((await runs('posting_link'))[0]?.cursor)).not.toMatch(/SECRET/);
  });

  it('each scheduled job runs its finder and logs one line with no address in it', async () => {
    await company('Logged', 'logged.example');
    const site = fake((url) =>
      url.pathname === '/robots.txt'
        ? { status: 404 }
        : { body: '<a href="https://jobs.lever.co/logged">Jobs</a>' },
    );
    const lines: unknown[][] = [];
    const jobs = sourceFinderJobs({
      data,
      fetcher: site.fetcher,
      registry: boardConnectors(),
      log: { info: (...args: unknown[]) => void lines.push(args), warn: () => undefined },
    });
    const never = new AbortController().signal;
    await jobs['source_finder.homepage']?.run(never);
    await jobs['source_finder.posting_link']?.run(never);
    expect(lines).toEqual([
      [
        'source finder run',
        { event: 'source_finder.run', component: 'homepage', outcome: 'done', count: 1 },
      ],
      [
        'source finder run',
        { event: 'source_finder.run', component: 'posting_link', outcome: 'done', count: 0 },
      ],
    ]);
    expect((await candidates()).map((r) => r.key)).toEqual(['ats:lever:logged']);
  });
});

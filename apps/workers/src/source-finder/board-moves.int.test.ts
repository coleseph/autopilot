/**
 * T-971 part 3 with T-829 part 2 on real Postgres: a proposed moved board is checked like any other
 * candidate, its outcome is written back on the proposal, and accepting it never gives the new
 * board the retired board's company.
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
import { boardConnectors, createDiscoveryRuntime, type Transport } from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runSourceChecker } from './checker.js';
import { FLAGS } from './__fixtures__/index.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const TITLES = ['A', 'B', 'C'].map((x) => `Engineer ${x}`);

describe.skipIf(DATABASE_URL === undefined)('proposed moved boards go through the checker', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const transport: Transport = (req) => {
    const slug = /^\/v1\/boards\/([^/]+)\/jobs/u.exec(req.url.pathname)?.[1] ?? '';
    const live = req.url.hostname === 'boards-api.greenhouse.io' && slug === 'acme';
    const jobs = TITLES.map((title, i) => ({
      id: i + 1,
      title,
      absolute_url: `https://boards.greenhouse.io/${slug}/jobs/${String(i + 1)}`,
      updated_at: '2026-12-01T00:00:00Z',
      location: { name: 'Berlin' },
    }));
    return Promise.resolve({
      status: live ? 200 : 404,
      headers: { 'content-type': live ? 'application/json' : 'text/plain' },
      body: Readable.from([Buffer.from(live ? JSON.stringify({ jobs }) : '')]),
    });
  };
  const check = () =>
    runSourceChecker({
      data,
      fetcher: createDiscoveryRuntime({
        userAgent: UA,
        transport,
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
      }).fetcher,
      registry: boardConnectors(),
    });
  /** Acme's confirmed Ashby board, retired as gone, with its closed jobs. */
  async function retired() {
    const r = await tdb.pool.query<{ id: string; company_id: string }>(
      `WITH c AS (INSERT INTO companies (name, normalized_name, domain)
                  VALUES ('Acme', 'acme', 'acme.example') RETURNING id)
       INSERT INTO company_boards (company_id, ats, slug, confirmed_via, last_checked_at,
                                   retired_at, health)
       SELECT id, 'ashby', 'acme', 'import', now(), now(), 'gone' FROM c
       RETURNING id, company_id`,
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
  const propose = (old: { boardId: string; companyId: string }, ats: string, slug: string) =>
    tdb.pool.query(
      `INSERT INTO board_proposals (retired_board_id, company_id, ats, slug, evidence)
       VALUES ($1, $2, $3, $4, 'same_slug')`,
      [old.boardId, old.companyId, ats, slug],
    );
  const proposals = async () =>
    (
      await tdb.pool.query<{ ats: string; slug: string; status: string }>(
        'SELECT ats, slug, status FROM board_proposals ORDER BY ats COLLATE "C", slug COLLATE "C"',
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
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM board_proposals');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it('a live proposed board is accepted, unconfirmed and apart from the retired board, and a dead one is dismissed', async () => {
    const old = await retired();
    await propose(old, 'greenhouse', 'acme');
    await propose(old, 'greenhouse', 'acme-gone');
    await propose(old, 'workday', 'acme');
    const summary = await check();
    expect(summary).toMatchObject({ checked: 2, accepted: 1, confirmed: 0, rejected: 1 });
    expect(await proposals()).toEqual([
      { ats: 'greenhouse', slug: 'acme', status: 'accepted' },
      { ats: 'greenhouse', slug: 'acme-gone', status: 'dismissed' },
      // Not a system we read: closed without a request.
      { ats: 'workday', slug: 'acme', status: 'dismissed' },
    ]);
    const board = await tdb.pool.query<{
      company_id: string;
      confirmed: string | null;
      via: string;
    }>(
      `SELECT company_id, confirmed_via AS confirmed, discovered_via AS via
         FROM company_boards WHERE ats = 'greenhouse'`,
    );
    expect(board.rows).toEqual([
      { company_id: expect.any(String) as string, confirmed: null, via: 'board_move' },
    ]);
    expect(board.rows[0]?.company_id).not.toBe(old.companyId);
    const jobs = await tdb.pool.query<{ board_id: string }>(
      'SELECT DISTINCT board_id FROM jobs WHERE company_id = $1',
      [old.companyId],
    );
    expect(jobs.rows).toEqual([{ board_id: old.boardId }]);
  });

  it('a second run proposes nothing again and changes no decided proposal', async () => {
    const old = await retired();
    await propose(old, 'greenhouse', 'acme');
    await check();
    const again = await check();
    expect(again).toMatchObject({ checked: 0, accepted: 0 });
    expect(await proposals()).toEqual([{ ats: 'greenhouse', slug: 'acme', status: 'accepted' }]);
  });
});

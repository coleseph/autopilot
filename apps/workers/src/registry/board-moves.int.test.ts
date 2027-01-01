/** T-829 AC 3, real Postgres and a fake network: an employer that left one hiring system is found on another. */
import { Readable } from 'node:stream';
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  type SourceConnector,
} from '@autopilot/sources';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { searchMovedBoards } from './board-moves.js';

const it = originIt(vitestIt);
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';
const TERMS = {
  v: 1,
  source: 'x',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;

/** A connector that lists `jobs[slug]` postings, so a board is empty or not by its name. */
const connector = (ats: string, jobs: Record<string, number>): SourceConnector => ({
  ats,
  mode: 'api',
  source: {
    key: `${ats}_fixture`,
    name: ats,
    licenceNote: 'Synthetic.',
    terms: { ...TERMS, source: `${ats}_fixture` },
  },
  list: (board) =>
    Promise.resolve({
      notModified: false,
      postings: Array.from({ length: jobs[board.slug] ?? 0 }, (_, i) => ({
        externalId: String(i),
        url: `https://example.test/${board.slug}/${String(i)}`,
        payload: {},
      })),
    }),
  normalize: () => {
    throw new Error('never normalised');
  },
});

const CAREERS =
  '<html><body><a href="https://boards.greenhouse.io/acme-careers">Jobs</a></body></html>';

describe.skipIf(DATABASE_URL === undefined)(
  'T-829 an employer that moved is found and proposed',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    // Which probe addresses answer 200 (everything else is 404).
    let alive: string[] = [];
    const registry = new ConnectorRegistry([
      connector('ashby', { acme: 3 }),
      connector('workable', { acme: 0 }),
      connector('greenhouse', { 'acme-careers': 2 }),
    ]);
    const run = () => {
      const runtime = createDiscoveryRuntime({
        userAgent: UA,
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        transport: (req) => {
          const url = req.url.href;
          if (url.endsWith('/careers'))
            return Promise.resolve({
              status: 200,
              headers: { 'content-type': 'text/html' },
              body: Readable.from([Buffer.from(CAREERS)]),
            });
          const ok = alive.some((a) => url.includes(a));
          return Promise.resolve({
            status: ok ? 200 : 404,
            headers: {},
            body: Readable.from([Buffer.from('{}')]),
          });
        },
      });
      return searchMovedBoards(data, registry, runtime);
    };
    const one = async (sql: string, args: unknown[] = []) =>
      (await tdb.pool.query<{ id: string }>(sql, args)).rows[0]?.id as string;
    const retired = async (confirmed: boolean, domain: string | null) => {
      const company = await one(
        "INSERT INTO companies (name, normalized_name, domain) VALUES ('Acme', 'acme', $1) RETURNING id",
        [domain],
      );
      return one(
        `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, retired_at, retired_reason)
       VALUES ($1, 'lever', 'acme', $2, now(), 'gone') RETURNING id`,
        [company, confirmed ? 'import' : null],
      );
    };
    const proposals = async () =>
      (
        await tdb.pool.query<{
          ats: string;
          slug: string;
          evidence: string;
          detail: string | null;
        }>('SELECT ats, slug, evidence, detail FROM board_proposals ORDER BY ats, slug')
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
      await tdb.pool.query('DELETE FROM board_proposals');
      await tdb.pool.query('DELETE FROM company_boards');
      await tdb.pool.query('DELETE FROM companies');
      alive = [];
    });

    it('T-829 AC 3: an employer that moved from Lever to Ashby is found by its board name and proposed with the evidence', async () => {
      alive = ['api.ashbyhq.com/posting-api/job-board/acme'];
      await retired(true, null);
      expect(await run()).toEqual({ searched: 1, proposed: 1 });
      expect(await proposals()).toEqual([
        { ats: 'ashby', slug: 'acme', evidence: 'same_slug', detail: null },
      ]);
      // Each retired board is searched once.
      expect(await run()).toEqual({ searched: 0, proposed: 0 });
    });

    it('T-829 AC 3: an empty board of the same name is not a move, and a link on the careers page is', async () => {
      alive = ['apply.workable.com/api/v1/widget/accounts/acme'];
      await retired(true, 'acme.example');
      await run();
      expect(await proposals()).toEqual([
        {
          ats: 'greenhouse',
          slug: 'acme-careers',
          evidence: 'careers_link',
          detail: 'acme.example/careers',
        },
      ]);
    });

    it('T-829 AC 3: a board nobody confirmed is not searched, and a board the registry already has live is not proposed again', async () => {
      alive = ['api.ashbyhq.com/posting-api/job-board/acme'];
      await retired(false, null);
      expect(await run()).toEqual({ searched: 0, proposed: 0 });
      await tdb.pool.query('UPDATE company_boards SET confirmed_via = $1', ['import']);
      await tdb.pool.query(
        "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('ashby', 'acme', 'import')",
      );
      expect(await run()).toEqual({ searched: 1, proposed: 0 });
      expect(await proposals()).toEqual([]);
    });
  },
);

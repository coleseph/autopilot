/**
 * T-971 part 1 on real Postgres 16: the source key of a board (docs/design/T-971.md D1), the two
 * write paths that must never make two boards for one source, the backfill's collision stop, and
 * the two tables of the source finder.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addUserBoardRow } from './board-confirmation.js';
import { type Database } from './client.js';
import { upsertBoards, type BoardUpsert } from './registry.js';
import { withSystemTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url));

/** The statements of the T-971 migration, found by suffix so a renumbering needs no edit here. */
function migrationStatements(): string[] {
  const name = readdirSync(MIGRATIONS).find((f) => f.endsWith('_t971_source_identity.sql'));
  if (name === undefined) throw new Error('the T-971 migration is missing');
  return readFileSync(`${MIGRATIONS}${name}`, 'utf8').split('--> statement-breakpoint');
}

/** The SQLSTATE a statement fails with, or null when it runs. */
async function stateOf(tdb: TestDatabase, text: string): Promise<string | null> {
  return tdb.pool.query(text).then(
    () => null,
    (e: unknown) => (e as { code?: string }).code ?? 'unknown',
  );
}

const imported = (over: Partial<BoardUpsert>): BoardUpsert => ({
  company: 'Acme',
  normalizedName: 'acme',
  ats: 'greenhouse',
  slug: 'acme',
  discoveredVia: 'directory',
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('T-971 source key of a board', () => {
  let tdb: TestDatabase;
  let db: Database;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const keys = async (): Promise<string[]> =>
    (
      await tdb.pool.query<{ source_key: string }>(
        'SELECT source_key FROM company_boards ORDER BY source_key',
      )
    ).rows.map((r) => r.source_key);
  const count = async (table: string): Promise<number> =>
    (await tdb.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n ??
    -1;
  const newUser = async (n: string): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO users (workos_user_id, email) VALUES ($1, $2) RETURNING id',
        [`wk_t971_${n}`, `t971-${n}@example.com`],
      )
    ).rows[0]?.id as string;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM source_candidates');
    await tdb.pool.query('DELETE FROM user_boards');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  it('is filled by the database on every insert and follows the slug and the address', async () => {
    await tdb.pool.query(
      `INSERT INTO company_boards (ats, slug, url, source_key) VALUES
         ('greenhouse', 'Acme', NULL, 'set-by-hand'),
         ('ashby', 'Acme', NULL, NULL),
         ('jsonld', 'www.acme.com', 'https://WWW.Acme.com/careers?token=1', NULL),
         ('hn_whos_hiring', 'latest', NULL, NULL)`,
    );
    expect(await keys()).toEqual([
      'ats:ashby:Acme',
      'ats:greenhouse:acme',
      'feed:hn_whos_hiring:latest',
      'site:acme.com',
    ]);
    await tdb.pool.query(
      "UPDATE company_boards SET url = 'https://jobs.acme.io/open' WHERE ats = 'jsonld'",
    );
    await tdb.pool.query("UPDATE company_boards SET slug = 'Acme-Labs' WHERE ats = 'greenhouse'");
    // A key cannot be written by hand: the trigger derives it again.
    await tdb.pool.query("UPDATE company_boards SET source_key = 'x' WHERE ats = 'ashby'");
    expect(await keys()).toEqual([
      'ats:ashby:Acme',
      'ats:greenhouse:acme-labs',
      'feed:hn_whos_hiring:latest',
      'site:jobs.acme.io',
    ]);
  });

  it('T-830 AC 4: a Lever board on the EU instance has its own source key and host key', async () => {
    await tdb.pool.query(
      `INSERT INTO company_boards (ats, slug, url) VALUES
         ('lever', 'usco', 'https://jobs.lever.co/usco'),
         ('lever', 'euco', 'https://jobs.eu.lever.co/EUco'),
         ('lever', 'noaddr', NULL)`,
    );
    const rows = (
      await tdb.pool.query<{ slug: string; source_key: string; host_key: string }>(
        'SELECT slug, source_key, host_key FROM company_boards ORDER BY slug',
      )
    ).rows;
    expect(rows).toEqual([
      { slug: 'euco', source_key: 'ats:lever:eu:euco', host_key: 'api.eu.lever.co' },
      { slug: 'noaddr', source_key: 'ats:lever:noaddr', host_key: 'api.lever.co' },
      { slug: 'usco', source_key: 'ats:lever:usco', host_key: 'api.lever.co' },
    ]);
  });

  it('refuses a second row for the same source, whatever (ats, slug) says', async () => {
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('lever', 'acme')");
    expect(
      await stateOf(tdb, "INSERT INTO company_boards (ats, slug) VALUES ('lever', 'ACME')"),
    ).toBe('23505');
  });

  it('an import that names one board in two ways makes one board and one company', async () => {
    const first = await sys((tx) =>
      upsertBoards(tx, [imported({ slug: 'acme' }), imported({ slug: 'Acme' })]),
    );
    expect(first).toEqual({ created: 1, existing: 1 });
    const again = await sys((tx) => upsertBoards(tx, [imported({ slug: 'ACME' })]));
    expect(again).toEqual({ created: 0, existing: 1 });
    expect(await keys()).toEqual(['ats:greenhouse:acme']);
    expect(await count('companies')).toBe(1);
  });

  it('an import confirms a board a person added under another spelling of the same key', async () => {
    const uid = await newUser('import');
    await sys((tx) =>
      addUserBoardRow(tx, {
        userId: uid,
        company: 'acme',
        normalizedName: 'acme',
        ats: 'greenhouse',
        slug: 'Acme',
      }),
    );
    const r = await sys((tx) => upsertBoards(tx, [imported({ slug: 'acme' })]));
    expect(r).toEqual({ created: 0, existing: 1 });
    const rows = await tdb.pool.query('SELECT slug, confirmed_via FROM company_boards');
    expect(rows.rows).toEqual([{ slug: 'Acme', confirmed_via: 'import' }]);
  });

  it('a person who adds a known source under another address joins the existing board', async () => {
    const [a, b] = [await newUser('a'), await newUser('b')];
    const page = (userId: string, slug: string, url: string) => ({
      userId,
      company: 'acme',
      normalizedName: 'acme',
      ats: 'jsonld',
      slug,
      url,
    });
    const first = await sys((tx) =>
      addUserBoardRow(tx, page(a, 'www.acme.com', 'https://www.acme.com/careers')),
    );
    const second = await sys((tx) =>
      addUserBoardRow(tx, page(b, 'acme.com', 'https://acme.com/jobs')),
    );
    expect(first).toEqual({ created: true, confirmed: false });
    expect(second).toEqual({ created: false, confirmed: false });
    expect(await keys()).toEqual(['site:acme.com']);
    expect(await count('companies')).toBe(1);
    expect(await count('user_boards')).toBe(2);
  });

  it('the backfill stops and names the boards when two rows share a key, and passes when none do', async () => {
    const statements = migrationStatements();
    const check = statements.find((s) => s.includes('T-971 collision check'));
    const index = statements.find((s) =>
      s.includes('CREATE UNIQUE INDEX "company_boards_source_key_key"'),
    );
    if (check === undefined || index === undefined) throw new Error('statements not found');
    // The state before the migration: rows that differ only in the case of the slug, no index.
    await tdb.pool.query('DROP INDEX company_boards_source_key_key');
    try {
      await tdb.pool.query(
        "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'acme'), ('greenhouse', 'Acme'), ('lever', 'other')",
      );
      const err = await tdb.pool.query(check).then(
        () => undefined,
        (e: unknown) => e as { code?: string; message: string },
      );
      expect(err?.code).toBe('23505');
      expect(err?.message).toContain('ats:greenhouse:acme (');
      expect(err?.message).not.toContain('ats:lever:other');
      await tdb.pool.query("DELETE FROM company_boards WHERE slug = 'Acme'");
      await tdb.pool.query(check);
    } finally {
      await tdb.pool.query('DELETE FROM company_boards');
      await tdb.pool.query(index);
    }
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-971 source finder tables', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const candidate = (values: string): string =>
    `INSERT INTO source_candidates (source_key, url, finder, status, reason, board_id) VALUES ${values}`;

  it('the worker writes candidates and runs; the app, support and listing roles cannot read them', async () => {
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query(
        candidate(
          "('ats:lever:acme', 'https://jobs.lever.co/acme', 'common_crawl', 'proposed', NULL, NULL)",
        ),
      );
      await c.query("INSERT INTO source_finder_runs (finder) VALUES ('common_crawl')");
    });
    for (const role of ['autopilot_app', 'autopilot_support', 'autopilot_listing'] as const) {
      for (const table of ['source_candidates', 'source_finder_runs']) {
        const state = await asRole(tdb.pool, role, null, (c) =>
          sqlState(c, `SELECT 1 FROM ${table}`),
        );
        expect(state, `${role} ${table}`).toBe('42501');
      }
    }
  });

  it('a key is proposed once, and the checks hold the shape of a row', async () => {
    await tdb.pool.query(
      candidate(
        "('ats:lever:acme', 'https://jobs.lever.co/acme', 'common_crawl', 'proposed', NULL, NULL)",
      ),
    );
    const bad: readonly (readonly [string, string])[] = [
      [
        'a second row for one key',
        "('ats:lever:acme', 'https://jobs.lever.co/acme', 'homepage', 'proposed', NULL, NULL)",
      ],
      [
        'a key that is not a source key',
        "('feed:the_muse:all', 'https://x.example/', 'homepage', 'proposed', NULL, NULL)",
      ],
      [
        'an unknown finder',
        "('ats:lever:b', 'https://jobs.lever.co/b', 'linkedin', 'proposed', NULL, NULL)",
      ],
      [
        'an unknown status',
        "('ats:lever:c', 'https://jobs.lever.co/c', 'homepage', 'crawling', NULL, NULL)",
      ],
      [
        'an unknown reason',
        "('ats:lever:d', 'https://jobs.lever.co/d', 'homepage', 'rejected', 'because', NULL)",
      ],
      [
        'accepted with no board',
        "('ats:lever:e', 'https://jobs.lever.co/e', 'homepage', 'accepted', NULL, NULL)",
      ],
    ];
    for (const [what, values] of bad) {
      expect(await stateOf(tdb, candidate(values)), what).toMatch(/^23(505|514)$/);
    }
    expect(
      await stateOf(
        tdb,
        candidate(
          "('ats:lever:f', 'https://jobs.lever.co/f', 'homepage', 'duplicate', 'same_jobs_as:0193b2c4-0000-7000-8000-000000000001', NULL)",
        ),
      ),
    ).toBeNull();
    expect(
      await stateOf(
        tdb,
        "INSERT INTO source_finder_runs (finder, stopped_at) VALUES ('homepage', now())",
      ),
      'a stopped run needs its reason',
    ).toBe('23514');
  });
});

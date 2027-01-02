/**
 * T-894 part 1, real Postgres: a board a user adds gets a company of its own and counts as
 * unconfirmed; the import and the staff decision confirm; the rows written before are corrected.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { backfillUserBoards } from './board-backfill.js';
import { type Database } from './client.js';
import {
  addUserBoardRow,
  countUnconfirmedBoardsOf,
  setBoardConfirmation,
} from './board-confirmation.js';
import { upsertBoards, type BoardUpsert } from './registry.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
  loginDataAccess,
  TEST_TERMS_FLAGS,
} from './__tests__/db.js';

const board = (n: number, over: Partial<BoardUpsert> = {}): BoardUpsert => ({
  company: `Company ${String(n)}`,
  normalizedName: `company ${String(n)}`,
  ats: n % 2 === 0 ? 'greenhouse' : 'lever',
  slug: `company-${String(n)}`,
  discoveredVia: 'directory',
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('T-894 board confirmation', () => {
  let tdb: TestDatabase;
  let db: Database;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM contacts');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM user_boards');
    await tdb.pool.query('DELETE FROM company_boards');
    await tdb.pool.query('DELETE FROM companies');
  });

  const newUser = async (n: string): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO users (workos_user_id, email) VALUES ($1, $2) RETURNING id',
        [`wk_t894_${n}`, `t894-${n}@example.com`],
      )
    ).rows[0]?.id as string;
  const userBoard = (uid: string, slug: string, name = slug) => ({
    userId: uid,
    company: name,
    normalizedName: name.toLowerCase(),
    ats: 'greenhouse',
    slug,
  });

  it('T-894 AC 2: a user board under an existing company name gets its own company and counts as unconfirmed', async () => {
    const uid = await newUser('a');
    await sys((tx) => upsertBoards(tx, [board(1, { company: 'Acme', normalizedName: 'acme' })]));
    const r = await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'acme')));
    expect(r).toEqual({ created: true, confirmed: false });
    const rows = await tdb.pool.query<{ id: string; confirmed_via: string | null }>(
      "SELECT c.id, b.confirmed_via, b.discovered_via FROM company_boards b JOIN companies c ON c.id = b.company_id WHERE b.slug IN ('acme', 'company-1') ORDER BY b.slug",
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0]?.id).not.toBe(rows.rows[1]?.id);
    expect(rows.rows.map((x) => x.confirmed_via)).toEqual([null, 'import']);
    expect(await sys((tx) => countUnconfirmedBoardsOf(tx, uid))).toBe(1);
  });

  it('T-828 D7: a person adding a board the operator retired gets no row, and the board stays retired', async () => {
    const uid = await newUser('r');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'retired-co')));
    await tdb.pool.query(
      "UPDATE company_boards SET retired_at = now(), retired_reason = 'gone', retired_by = 'operator' WHERE slug = 'retired-co'",
    );
    await tdb.pool.query('DELETE FROM user_boards');
    const r = await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'retired-co')));
    expect(r).toEqual({ created: false, confirmed: false, retired: true });
    expect((await tdb.pool.query('SELECT count(*)::int AS n FROM user_boards')).rows[0]).toEqual({
      n: 0,
    });
    const b = await tdb.pool.query(
      "SELECT retired_by FROM company_boards WHERE slug = 'retired-co'",
    );
    expect(b.rows[0]).toEqual({ retired_by: 'operator' });
  });

  it('T-894 AC 1: the company row never holds a typed name, and no added_by_user_id is written', async () => {
    const uid = await newUser('b');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'acme-robotics')));
    const c = await tdb.pool.query('SELECT name, added_by_user_id FROM companies');
    expect(c.rows).toEqual([{ name: 'acme-robotics', added_by_user_id: null }]);
  });

  it('T-894 D6: a second person gets their own row; the request ends as added while unconfirmed', async () => {
    const [a, b] = [await newUser('c'), await newUser('d')];
    await sys((tx) => addUserBoardRow(tx, userBoard(a, 'shared')));
    const second = await sys((tx) => addUserBoardRow(tx, userBoard(b, 'shared')));
    expect(second).toEqual({ created: false, confirmed: false });
    const ub = await tdb.pool.query('SELECT count(*)::int AS n FROM user_boards');
    expect(ub.rows[0]).toEqual({ n: 2 });
    expect(await sys((tx) => countUnconfirmedBoardsOf(tx, b))).toBe(1);
  });

  it('T-894 order of import: a board added first is confirmed when the import lists it, and the reverse', async () => {
    const uid = await newUser('e');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'early')));
    const imp = board(2, {
      slug: 'early',
      ats: 'greenhouse',
      company: 'Early Inc',
      normalizedName: 'early',
      domain: 'early.example',
    });
    await sys((tx) => upsertBoards(tx, [imp]));
    const first = await tdb.pool.query(
      "SELECT b.confirmed_via, c.name, c.domain FROM company_boards b JOIN companies c ON c.id = b.company_id WHERE b.slug = 'early'",
    );
    expect(first.rows).toEqual([
      { confirmed_via: 'import', name: 'Early Inc', domain: 'early.example' },
    ]);
    expect(await sys((tx) => countUnconfirmedBoardsOf(tx, uid))).toBe(0);
    // run again: the same result
    await sys((tx) => upsertBoards(tx, [imp]));
    const again = await tdb.pool.query(
      "SELECT confirmed_via FROM company_boards WHERE slug = 'early'",
    );
    expect(again.rows).toEqual([{ confirmed_via: 'import' }]);
    // the reverse: the import came first, so the user's add reports a confirmed board
    await sys((tx) => upsertBoards(tx, [board(4, { slug: 'late', ats: 'greenhouse' })]));
    const late = await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'late')));
    expect(late).toEqual({ created: false, confirmed: true });
  });

  it('T-894 D2: an import attaches to an existing company only when the domain matches', async () => {
    await sys((tx) =>
      upsertBoards(tx, [
        board(1, { company: 'Acme', normalizedName: 'acme', domain: 'acme.example' }),
      ]),
    );
    await sys((tx) =>
      upsertBoards(tx, [
        board(2, {
          company: 'Acme Inc',
          normalizedName: 'acme inc',
          domain: 'acme.example',
          slug: 'acme-two',
        }),
        board(3, {
          company: 'Acme',
          normalizedName: 'acme',
          domain: 'other.example',
          slug: 'acme-three',
        }),
        board(5, { company: 'Acme', normalizedName: 'acme', slug: 'acme-four' }),
      ]),
    );
    const c = await tdb.pool.query('SELECT count(*)::int AS n FROM companies');
    expect(c.rows[0]).toEqual({ n: 3 });
  });

  it('T-894 D7: a staff withdrawal lasts, so an import or a domain link cannot confirm the board again', async () => {
    const uid = await newUser('f');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'held')));
    const id = (
      await tdb.pool.query<{ id: string }>("SELECT id FROM company_boards WHERE slug = 'held'")
    ).rows[0]?.id as string;
    await tdb.pool.query('UPDATE company_boards SET confirm_blocked_at = now() WHERE id = $1', [
      id,
    ]);
    expect(await sys((tx) => setBoardConfirmation(tx, id, 'domain_link', null))).toBe('blocked');
    await sys((tx) => upsertBoards(tx, [board(4, { slug: 'held', ats: 'greenhouse' })]));
    const row = await tdb.pool.query('SELECT confirmed_via FROM company_boards WHERE id = $1', [
      id,
    ]);
    expect(row.rows).toEqual([{ confirmed_via: null }]);
    expect(await sys((tx) => setBoardConfirmation(tx, id, 'staff', null))).toBe('confirmed');
  });

  it('T-894 D3: a person reads only their own user_boards rows, and the app cannot write them (RLS)', async () => {
    const [a, b] = [await newUser('g'), await newUser('h')];
    await sys((tx) => addUserBoardRow(tx, userBoard(a, 'mine')));
    await sys((tx) => addUserBoardRow(tx, userBoard(a, 'both')));
    await sys((tx) => addUserBoardRow(tx, userBoard(b, 'both')));
    await sys((tx) => addUserBoardRow(tx, userBoard(b, 'theirs')));
    const app = await loginDataAccess(tdb, 'app');
    const seen = (uid: string) =>
      app.withUserTx(uid, async (tx) => {
        const r = await tx.execute<{ slug: string }>(
          sql`SELECT b.slug FROM user_boards u JOIN company_boards b ON b.id = u.board_id ORDER BY b.slug`,
        );
        return r.rows.map((x) => x.slug);
      });
    expect(await seen(a)).toEqual(['both', 'mine']);
    expect(await seen(b)).toEqual(['both', 'theirs']);
    expect(await seen(randomUUID())).toEqual([]);
    const board = (
      await tdb.pool.query<{ id: string }>("SELECT id FROM company_boards WHERE slug = 'mine'")
    ).rows[0]?.id;
    await expect(
      app.withUserTx(a, (tx) =>
        tx.execute(
          sql`INSERT INTO user_boards (user_id, board_id) VALUES (${a}, ${board ?? null})`,
        ),
      ),
    ).rejects.toThrow();
  });

  it('T-894 D2: an import with no domain that confirms a board a user added first makes no empty company', async () => {
    const uid = await newUser('k');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'early2')));
    await sys((tx) =>
      upsertBoards(tx, [
        board(2, {
          slug: 'early2',
          ats: 'greenhouse',
          company: 'Early Inc',
          normalizedName: 'early',
        }),
      ]),
    );
    const c = await tdb.pool.query<{ name: string; boards: number }>(
      'SELECT c.name, (SELECT count(*)::int FROM company_boards b WHERE b.company_id = c.id) AS boards FROM companies c',
    );
    expect(c.rows).toEqual([{ name: 'Early Inc', boards: 1 }]);
  });

  it('T-894 D7: confirming clears the copy fingerprints even when the company stays the same', async () => {
    const uid = await newUser('l');
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'keep')));
    const id = (
      await tdb.pool.query<{ id: string }>("SELECT id FROM company_boards WHERE slug = 'keep'")
    ).rows[0]?.id as string;
    const src = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO job_sources (key, name, terms_flags) VALUES ('t894', 't894', $1) RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      "INSERT INTO jobs (source_id, board_id, external_id, canonical_url, title, dedupe_fingerprint, company_id, terms_flags) SELECT $1, $2, 'x', 'https://x.example/1', 'Engineer', 'fp', company_id, $3 FROM company_boards WHERE id = $2",
      [src, id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    await sys((tx) => setBoardConfirmation(tx, id, 'staff', null));
    const j = await tdb.pool.query<{ dedupe_fingerprint: string | null }>(
      'SELECT dedupe_fingerprint FROM jobs WHERE board_id = $1',
      [id],
    );
    expect(j.rows).toEqual([{ dedupe_fingerprint: null }]);
  });

  it('T-894 D2: only a directory import confirms; a board found by a crawler stays unconfirmed', async () => {
    await sys((tx) =>
      upsertBoards(tx, [board(2, { slug: 'found', ats: 'greenhouse', discoveredVia: 'crawler' })]),
    );
    const r = await tdb.pool.query("SELECT confirmed_via FROM company_boards WHERE slug = 'found'");
    expect(r.rows).toEqual([{ confirmed_via: null }]);
  });

  it('T-894 D8: rows written by the old upsertBoards are corrected, and running it again changes nothing', async () => {
    const uid = await newUser('i');
    const other = await newUser('j');
    // the old way: a user board attached to a real company by name, and one with a company the user made
    await sys((tx) =>
      upsertBoards(tx, [
        board(1, { company: 'Stripe', normalizedName: 'stripe', slug: 'stripe', ats: 'lever' }),
      ]),
    );
    const real = (
      await tdb.pool.query<{ id: string }>(
        "SELECT company_id AS id FROM company_boards WHERE slug = 'stripe'",
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      "INSERT INTO company_boards (company_id, ats, slug, url, discovered_via) VALUES ($1, 'greenhouse', 'fakestripe', 'https://boards.greenhouse.io/fakestripe', 'user')",
      [real],
    );
    const mine = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO companies (name, normalized_name, added_by_user_id) VALUES ('Acme Typed', 'acme typed', $1) RETURNING id",
        [uid],
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      "INSERT INTO company_boards (company_id, ats, slug, url, discovered_via) VALUES ($1, 'greenhouse', 'acme-typed-board', 'https://boards.greenhouse.io/acme-typed-board', 'user')",
      [mine],
    );
    await tdb.pool.query(
      "INSERT INTO company_page_requests (user_id, company, url, state, decided_at) VALUES ($1, 'Stripe', 'https://boards.greenhouse.io/fakestripe', 'added', now())",
      [other],
    );
    const names = {
      nameOf: (b: { ats: string; slug: string }) => ({ name: b.slug, normalized: b.slug }),
      boardOfUrl: (url: string) => {
        const m = /greenhouse\.io\/([a-z-]+)/u.exec(url);
        return m?.[1] === undefined ? null : { ats: 'greenhouse', slug: m[1] };
      },
    };
    const first = await sys((tx) => backfillUserBoards(tx, names));
    expect(first).toEqual({ fixed: 2, remaining: 0 });
    const state = async () =>
      (
        await tdb.pool.query<{ slug: string; name: string; added_by_user_id: string | null }>(
          "SELECT b.slug, c.name, c.added_by_user_id FROM company_boards b JOIN companies c ON c.id = b.company_id WHERE b.discovered_via = 'user' ORDER BY b.slug",
        )
      ).rows;
    expect(await state()).toEqual([
      { slug: 'acme-typed-board', name: 'acme-typed-board', added_by_user_id: null },
      { slug: 'fakestripe', name: 'fakestripe', added_by_user_id: null },
    ]);
    const ub = await tdb.pool.query<{ user_id: string; slug: string }>(
      'SELECT user_id, b.slug FROM user_boards u JOIN company_boards b ON b.id = u.board_id ORDER BY b.slug, u.user_id',
    );
    expect(ub.rows.map((r) => [r.slug, r.user_id === uid ? 'uid' : 'other'])).toEqual([
      ['acme-typed-board', 'uid'],
      ['fakestripe', 'other'],
    ]);
    // the company the user typed is kept (answers and exclusions point at its id) and renamed
    const typed = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM companies WHERE name = 'Acme Typed'",
    );
    expect(typed.rows[0]).toEqual({ n: 0 });
    const kept = await tdb.pool.query<{ id: string }>(
      "SELECT company_id AS id FROM company_boards WHERE slug = 'acme-typed-board'",
    );
    expect(kept.rows[0]?.id).toBe(mine);
    const stripe = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM companies WHERE name = 'Stripe'",
    );
    expect(stripe.rows[0]).toEqual({ n: 1 });
    const second = await sys((tx) => backfillUserBoards(tx, names));
    expect(second).toEqual({ fixed: 0, remaining: 0 });
    expect(await state()).toHaveLength(2);
  });
});

/**
 * T-894 part 1, real Postgres: what is left of a company after an import attached its board elsewhere,
 * and a backfill of two boards on one typed company.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { backfillUserBoards } from './board-backfill.js';
import { type Database } from './client.js';
import { addUserBoardRow } from './board-confirmation.js';
import { upsertBoards, type BoardUpsert } from './registry.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const board = (n: number, over: Partial<BoardUpsert> = {}): BoardUpsert => ({
  company: `Company ${String(n)}`,
  normalizedName: `company ${String(n)}`,
  ats: n % 2 === 0 ? 'greenhouse' : 'lever',
  slug: `company-${String(n)}`,
  discoveredVia: 'directory',
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('T-894 board confirmation cleanup', () => {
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
        [`wk_t894c_${n}`, `t894c-${n}@example.com`],
      )
    ).rows[0]?.id as string;
  const userBoard = (uid: string, slug: string, name = slug) => ({
    userId: uid,
    company: name,
    normalizedName: name.toLowerCase(),
    ats: 'greenhouse',
    slug,
  });

  it("T-894 D2: attaching by domain removes the board's own company when nothing refers to it, and keeps it otherwise", async () => {
    const uid = await newUser('zz1');
    await sys((tx) =>
      upsertBoards(tx, [
        board(1, { company: 'Acme', normalizedName: 'acme', domain: 'acme.example' }),
      ]),
    );
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'acme-jobs')));
    await sys((tx) => addUserBoardRow(tx, userBoard(uid, 'acme-kept')));
    const kept = await tdb.pool.query<{ company_id: string }>(
      "SELECT company_id FROM company_boards WHERE slug = 'acme-kept'",
    );
    await tdb.pool.query(
      "INSERT INTO contacts (user_id, company_id, name) VALUES ($1, $2, 'Pat')",
      [uid, kept.rows[0]?.company_id],
    );
    const imports = ['acme-jobs', 'acme-kept'].map((slug) =>
      board(2, { slug, company: 'Acme', normalizedName: 'acme', domain: 'acme.example' }),
    );
    await sys((tx) => upsertBoards(tx, imports));
    // Acme itself, and the company a contact still points at; the unused one is gone
    const left = await tdb.pool.query<{ id: string }>('SELECT id FROM companies');
    expect(left.rows).toHaveLength(2);
    expect(left.rows.map((r) => r.id)).toContain(kept.rows[0]?.company_id);
  });

  it("T-894 D2: an import without a domain renames the board's company only when the board is alone on it", async () => {
    await tdb.pool.query(
      "INSERT INTO companies (name, normalized_name) VALUES ('Stripe', 'stripe')",
    );
    const stripe = (
      await tdb.pool.query<{ id: string }>("SELECT id FROM companies WHERE name = 'Stripe'")
    ).rows[0]?.id;
    await tdb.pool.query(
      "INSERT INTO company_boards (company_id, ats, slug, url, discovered_via) VALUES ($1, 'greenhouse', 'stripe', 'https://boards.greenhouse.io/stripe', 'crawler'), ($1, 'greenhouse', 'stripe-eu', 'https://boards.greenhouse.io/stripe-eu', 'user')",
      [stripe],
    );
    await sys((tx) =>
      upsertBoards(tx, [
        board(2, {
          slug: 'stripe-eu',
          ats: 'greenhouse',
          company: 'Typed Name',
          normalizedName: 'typed name',
        }),
      ]),
    );
    const names = await tdb.pool.query("SELECT name FROM companies WHERE name = 'Typed Name'");
    expect(names.rows).toEqual([]);
    const still = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM companies WHERE name = 'Stripe'",
    );
    expect(still.rows[0]).toEqual({ n: 1 });
  });

  it('T-894 D8: two user boards on one typed company leave no company with the typed name', async () => {
    const uid = await newUser('zz2');
    const typed = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO companies (name, normalized_name, added_by_user_id) VALUES ('Typed Co', 'typed co', $1) RETURNING id",
        [uid],
      )
    ).rows[0]?.id as string;
    await tdb.pool.query(
      "INSERT INTO company_boards (company_id, ats, slug, url, discovered_via) VALUES ($1, 'greenhouse', 'one', 'https://boards.greenhouse.io/one', 'user'), ($1, 'greenhouse', 'two', 'https://boards.greenhouse.io/two', 'user')",
      [typed],
    );
    const names = {
      nameOf: (b: { ats: string; slug: string }) => ({ name: b.slug, normalized: b.slug }),
      boardOfUrl: () => null,
    };
    await sys((tx) => backfillUserBoards(tx, names));
    const holders = await tdb.pool.query(
      "SELECT count(*)::int AS n FROM companies WHERE name = 'Typed Co'",
    );
    expect(holders.rows[0]).toEqual({ n: 0 });
    const boards = await tdb.pool.query<{ c: number }>(
      'SELECT count(DISTINCT company_id)::int AS c FROM company_boards',
    );
    expect(boards.rows[0]).toEqual({ c: 2 });
  });
});

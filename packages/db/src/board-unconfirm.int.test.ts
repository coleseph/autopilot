/** T-894 D7 (a loss), real Postgres: what happens when a board stops being confirmed. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { withdrawBoardConfirmation } from './board-unconfirm.js';
import { type Database } from './client.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-894 a board loses its confirmation', () => {
  let tdb: TestDatabase;
  let db: Database;
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const one = async (sql: string, args: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(sql, args)).rows[0]?.id as string;
  const fp = async (id: string) =>
    (
      await tdb.pool.query<{ f: string | null }>(
        'SELECT dedupe_fingerprint AS f FROM jobs WHERE id = $1',
        [id],
      )
    ).rows[0]?.f;

  let real = '';
  let boardId = '';
  const ids = { original: '', typed: '', sibling: '', other: '' };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
    real = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
    const realBoard = await one(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'greenhouse', 'acme', 'import') RETURNING id",
      [real],
    );
    boardId = await one(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'lever', 'acme-typed', 'domain_link') RETURNING id",
      [real],
    );
    const job = (board: string, fpr: string | null, dup: string | null = null) =>
      one(
        `INSERT INTO jobs (title, company_id, board_id, terms_flags, dedupe_fingerprint, duplicate_of, description_text)
         VALUES ('E', $1, $2, $3::jsonb, $4, $5, 'text') RETURNING id`,
        [real, board, JSON.stringify(TEST_TERMS_FLAGS), fpr, dup],
      );
    ids.original = await job(realBoard, 'a'.repeat(16) + '1');
    ids.typed = await job(boardId, 'a'.repeat(16) + '2', ids.original);
    ids.sibling = await job(realBoard, 'a'.repeat(16) + '3', ids.original);
    ids.other = await job(realBoard, 'b'.repeat(16) + '4');
    await tdb.pool.query(
      "INSERT INTO job_embeddings (job_id, model, vector, content_hash) VALUES ($1, 'm', array_fill(0, ARRAY[1024])::vector, 'h')",
      [ids.typed],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-894 AC 3: gives the board its own company, blocks it for staff, and clears the whole copy group but nothing else', async () => {
    const r = await sys((tx) =>
      withdrawBoardConfirmation(tx, boardId, {
        company: 'Acme Typed',
        normalizedName: 'acme typed',
        blockedByStaff: true,
      }),
    );
    expect(r).toBe('withdrawn');
    const b = (
      await tdb.pool.query<{ company_id: string; confirmed_via: string | null; blocked: boolean }>(
        'SELECT company_id, confirmed_via, confirm_blocked_at IS NOT NULL AS blocked FROM company_boards WHERE id = $1',
        [boardId],
      )
    ).rows[0];
    expect(b).toMatchObject({ confirmed_via: null, blocked: true });
    expect(b?.company_id).not.toBe(real);
    const jobCompany = await one('SELECT company_id AS id FROM jobs WHERE id = $1', [ids.typed]);
    expect(jobCompany).toBe(b?.company_id);
    // the board's job, the original it pointed to and the other copy lose their fingerprint
    expect([await fp(ids.typed), await fp(ids.original), await fp(ids.sibling)]).toEqual([
      null,
      null,
      null,
    ]);
    expect(await fp(ids.other)).toBe('b'.repeat(16) + '4');
    // W2 (#971): no copy keeps pointing at a job of the hidden board (someone could be told they
    // already applied); the next dedupe pass sets the links again.
    const links = await tdb.pool.query<{ id: string; d: string | null }>(
      'SELECT id, duplicate_of AS d FROM jobs WHERE id = ANY($1)',
      [[ids.typed, ids.original, ids.sibling]],
    );
    expect(links.rows.map((x) => x.d)).toEqual([null, null, null]);
    const vectors = await tdb.pool.query('SELECT 1 FROM job_embeddings WHERE job_id = $1', [
      ids.typed,
    ]);
    expect(vectors.rowCount).toBe(0);
  });

  it('T-894 AC 3: answers missing for a board that is gone, and leaves a non-staff withdrawal unblocked', async () => {
    expect(
      await sys((tx) =>
        withdrawBoardConfirmation(tx, '0190f000-0000-7000-8000-0000000000ff', {
          company: 'X',
          normalizedName: 'x',
          blockedByStaff: false,
        }),
      ),
    ).toBe('missing');
    const other = await one(
      "INSERT INTO company_boards (company_id, ats, slug, confirmed_via) VALUES ($1, 'lever', 'again', 'import') RETURNING id",
      [real],
    );
    await sys((tx) =>
      withdrawBoardConfirmation(tx, other, {
        company: 'Again',
        normalizedName: 'again',
        blockedByStaff: false,
      }),
    );
    const row = await tdb.pool.query<{ blocked: boolean }>(
      'SELECT confirm_blocked_at IS NOT NULL AS blocked FROM company_boards WHERE id = $1',
      [other],
    );
    expect(row.rows[0]?.blocked).toBe(false);
  });
});

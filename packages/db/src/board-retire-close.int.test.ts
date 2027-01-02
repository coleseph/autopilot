/**
 * T-828 D7 step 2, real Postgres: what an operator-retired board still owns is closed once the
 * sibling boards that may list the same postings have read since the retirement, or after 24 hours;
 * a posting a sibling took over stays open; a restore before the close closes nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { closeRetiredBoardJobs } from './board-retire-close.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';
import type { Database } from './client.js';

describe.skipIf(DATABASE_URL === undefined)('T-828 jobs of an operator-retired board', () => {
  let tdb: TestDatabase;
  let db: Database;
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const close = () =>
    withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, (tx) =>
      closeRetiredBoardJobs(tx),
    );
  const open = async (id: string) =>
    Number(
      (
        await q<{ n: string }>(
          'SELECT count(*)::text AS n FROM jobs WHERE board_id = $1 AND closed_at IS NULL',
          [id],
        )
      )[0]?.n,
    );

  async function pair(slug: string, jobs: number) {
    const c = (
      await q<{ id: string }>(
        `INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id`,
        [slug],
      )
    )[0]?.id;
    const mk = async (s: string) =>
      (
        await q<{ id: string }>(
          `INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'greenhouse', $2) RETURNING id`,
          [c, s],
        )
      )[0]?.id ?? '';
    const retired = await mk(slug);
    const sibling = await mk(`${slug}-2`);
    for (let i = 0; i < jobs; i += 1)
      await q(
        `INSERT INTO jobs (title, company_id, board_id, terms_flags, external_id) VALUES ('E', $1, $2, $3::jsonb, $4)`,
        [c, retired, JSON.stringify(TEST_TERMS_FLAGS), `${slug}-${randomUUID()}`],
      );
    await q(
      `UPDATE company_boards SET retired_at = now() - interval '1 hour', retired_by = 'operator' WHERE id = $1`,
      [retired],
    );
    return { retired, sibling, c };
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-828 AC 4: nothing closes while a sibling board has not read since the retirement', async () => {
    const { retired } = await pair('wait-a', 3);
    expect(await close()).toEqual({ boards: 0, closed: 0 });
    expect(await open(retired)).toBe(3);
  });

  it('T-828 AC 4: once the sibling has read, what the retired board still owns closes, in batches, and a taken posting stays open', async () => {
    const { retired, sibling, c } = await pair('go-a', 3);
    // The sibling read after the retirement and took one posting over (D8).
    await q(`UPDATE company_boards SET read_ok_at = now() WHERE id = $1`, [sibling]);
    await q(
      `UPDATE jobs SET board_id = $1 WHERE id = (SELECT id FROM jobs WHERE board_id = $2 LIMIT 1)`,
      [sibling, retired],
    );
    expect(c).toBeTruthy();
    const r = await close();
    expect(r.closed).toBe(2);
    expect(await open(retired)).toBe(0);
    expect(await open(sibling)).toBe(1);
    expect(await close()).toEqual({ boards: 0, closed: 0 });
    const reason = await q<{ closed_reason: string }>(
      `SELECT DISTINCT closed_reason FROM jobs WHERE board_id = $1`,
      [retired],
    );
    expect(reason).toEqual([{ closed_reason: 'board_retired' }]);
  });

  it('T-828 AC 4: a sibling that cannot be read is waited for 24 hours, then the jobs close', async () => {
    const { retired } = await pair('late-a', 2);
    await q(`UPDATE company_boards SET retired_at = now() - interval '25 hours' WHERE id = $1`, [
      retired,
    ]);
    expect((await close()).closed).toBe(2);
  });

  it('T-828 AC 4: a restored board loses nothing', async () => {
    const { retired, sibling } = await pair('rest-a', 2);
    await q(`UPDATE company_boards SET read_ok_at = now() WHERE id = $1`, [sibling]);
    await q(`UPDATE company_boards SET retired_at = NULL, retired_by = NULL WHERE id = $1`, [
      retired,
    ]);
    await close();
    expect(await open(retired)).toBe(2);
  });

  it('T-828 AC 4: a posting whose copy a live confirmed board lists is handed to the copy, not lost', async () => {
    const { retired, sibling, c } = await pair('hand-a', 1);
    await q(
      `UPDATE company_boards SET read_ok_at = now(), confirmed_via = 'import' WHERE id = $1`,
      [sibling],
    );
    const original = (
      await q<{ id: string }>(`SELECT id FROM jobs WHERE board_id = $1`, [retired])
    )[0]?.id;
    const copy = (
      await q<{ id: string }>(
        `INSERT INTO jobs (title, company_id, board_id, terms_flags, external_id, duplicate_of)
         VALUES ('E', $1, $2, $3::jsonb, $4, $5) RETURNING id`,
        [c, sibling, JSON.stringify(TEST_TERMS_FLAGS), `copy-${randomUUID()}`, original],
      )
    )[0]?.id;
    await close();
    const rows = await q<{ id: string; closed: boolean; dup: string | null }>(
      `SELECT id, closed_at IS NOT NULL AS closed, duplicate_of AS dup FROM jobs WHERE id = ANY($1::uuid[])`,
      [[original, copy]],
    );
    expect(rows.find((r) => r.id === original)?.closed).toBe(true);
    expect(rows.find((r) => r.id === copy)).toMatchObject({ closed: false, dup: null });
  });

  it('T-828 AC 4: a board without a company waits for the boards that list postings stored elsewhere', async () => {
    const mk = async (slug: string) =>
      (
        await q<{ id: string }>(
          `INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id`,
          [slug],
        )
      )[0]?.id ?? '';
    const retired = await mk('nocompany-a');
    const other = await mk('nocompany-b');
    await q(`UPDATE company_boards SET elsewhere_count = 4 WHERE id = $1`, [other]);
    await q(
      `INSERT INTO jobs (title, board_id, terms_flags, external_id) VALUES ('E', $1, $2::jsonb, $3)`,
      [retired, JSON.stringify(TEST_TERMS_FLAGS), `nc-${randomUUID()}`],
    );
    await q(
      `UPDATE company_boards SET retired_at = now() - interval '1 hour', retired_by = 'operator' WHERE id = $1`,
      [retired],
    );
    expect(await close()).toEqual({ boards: 0, closed: 0 });
    await q(`UPDATE company_boards SET read_ok_at = now() WHERE id = $1`, [other]);
    expect((await close()).closed).toBe(1);
  });
});

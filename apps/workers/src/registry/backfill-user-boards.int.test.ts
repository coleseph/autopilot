/**
 * T-894 D8 (`pnpm ops:backfill-user-boards`), real Postgres: a board a person added before the
 * change gets a company named from the board and a record of who added it; running it again
 * changes nothing; without a connection string it refuses.
 */
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { backfillUserBoardsCommand } from './index.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-894 user board backfill command', () => {
  let tdb: TestDatabase;
  let userId = '';
  let boardId = '';
  let secondUser = '';
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    userId = await one(
      "INSERT INTO users (workos_user_id, email) VALUES ('w_bf', 'bf@x.test') RETURNING id",
    );
    const company = await one(
      "INSERT INTO companies (name, added_by_user_id) VALUES ('Stripe Typed By Me', $1) RETURNING id",
      [userId],
    );
    const second = await one(
      "INSERT INTO users (workos_user_id, email) VALUES ('w_bf2', 'bf2@x.test') RETURNING id",
    );
    secondUser = second;
    await tdb.pool.query(
      "INSERT INTO company_page_requests (user_id, company, url, state, decided_at) VALUES ($1, 'Typed', 'https://boards.greenhouse.io/mine-co', 'added', now())",
      [second],
    );
    boardId = await one(
      "INSERT INTO company_boards (company_id, ats, slug, discovered_via) VALUES ($1, 'greenhouse', 'mine-co', 'user') RETURNING id",
      [company],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-894 AC 2: names the company from the board, records who added it, and runs again to no change', async () => {
    const url = await tdb.loginUrl('worker');
    const lines: string[] = [];
    expect(await backfillUserBoardsCommand(url, (l) => lines.push(l))).toBe(0);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({ fixed: 1, remaining: 0 });
    const name = (
      await tdb.pool.query<{ name: string }>(
        'SELECT c.name FROM company_boards b JOIN companies c ON c.id = b.company_id WHERE b.id = $1',
        [boardId],
      )
    ).rows[0]?.name;
    expect(name).toBe('mine-co');
    const added = await tdb.pool.query(
      'SELECT 1 FROM user_boards WHERE user_id = $1 AND board_id = $2',
      [userId, boardId],
    );
    expect(added.rowCount).toBe(1);
    // A decided request for the same address gives its person the same board.
    const requested = await tdb.pool.query(
      'SELECT 1 FROM user_boards WHERE user_id = $1 AND board_id = $2',
      [secondUser, boardId],
    );
    expect(requested.rowCount).toBe(1);
    lines.length = 0;
    expect(await backfillUserBoardsCommand(url, (l) => lines.push(l))).toBe(0);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({ fixed: 0, remaining: 0 });
  });

  it('refuses to run without a connection string', async () => {
    const lines: string[] = [];
    expect(await backfillUserBoardsCommand(undefined, (l) => lines.push(l))).toBe(2);
    expect(lines).toEqual(['DATABASE_URL is required']);
  });
});

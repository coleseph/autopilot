/**
 * T-894 (W2's open test, real Postgres): an exclusion that points at the company a board left must
 * still cover that board's jobs after a confirmation moved them to the real company. Names that
 * differ only in punctuation are the case a plain same-name widening misses.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { setBoardConfirmation } from './board-confirmation.js';
import { companyExcludedBy, widenCompanyIds } from './company-exclusions.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)(
  'T-894 an exclusion of the company a board left',
  () => {
    let tdb: TestDatabase;
    let db: Database;
    const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
      withSystemTx(db, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
    const id = async (text: string, values: unknown[]) =>
      (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;

    beforeAll(async () => {
      tdb = await createTestDatabase();
      db = await loginDatabase(tdb, 'worker');
    });
    afterAll(async () => {
      await tdb.drop();
    });

    const scene = async (leftName: string, slug: string, keepsOtherBoard = false) => {
      const real = await id(
        "INSERT INTO companies (name, normalized_name, domain) VALUES ('Acme', 'acme', 'acme.com') RETURNING id",
        [],
      );
      const left = await id(
        'INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id',
        [leftName, leftName.toLowerCase()],
      );
      const board = await id(
        "INSERT INTO company_boards (ats, slug, company_id, discovered_via) VALUES ('greenhouse', $1, $2, 'user') RETURNING id",
        [slug, left],
      );
      if (keepsOtherBoard)
        await tdb.pool.query(
          "INSERT INTO company_boards (ats, slug, company_id, discovered_via) VALUES ('lever', $1, $2, 'user')",
          [`${slug}-2`, left],
        );
      const job = await id(
        "INSERT INTO jobs (title, company_id, board_id, terms_flags) VALUES ('E', $1, $2, $3::jsonb) RETURNING id",
        [left, board, JSON.stringify(TEST_TERMS_FLAGS)],
      );
      return { real, left, board, job };
    };
    const covered = async (companyOfJob: string, excludedId: string) =>
      (
        await sys((tx) =>
          tx.execute<{ x: boolean }>(
            sql`SELECT ${companyExcludedBy(sql`${companyOfJob}::uuid`, sql`ARRAY[${excludedId}::uuid]`)} AS x`,
          ),
        )
      ).rows[0]?.x;

    it('covers the board’s jobs when the left company is named like the real one with other punctuation', async () => {
      const s = await scene('A.c.m.e', 'acme');
      expect(await sys((tx) => setBoardConfirmation(tx, s.board, 'domain_link', s.real))).toBe(
        'confirmed',
      );
      const jobCompany = (
        await tdb.pool.query<{ company_id: string }>('SELECT company_id FROM jobs WHERE id = $1', [
          s.job,
        ])
      ).rows[0]?.company_id as string;
      expect(jobCompany).toBe(s.real);
      // The person excluded the company they saw: the one the board left.
      expect(await covered(jobCompany, s.left)).toBe(true);
      expect(await sys((tx) => widenCompanyIds(tx, [s.left]))).toContain(s.real);
    });

    it('leaves a company that still has other boards as it is', async () => {
      const s = await scene('Other Name', 'acme-x', true);
      await sys((tx) => setBoardConfirmation(tx, s.board, 'domain_link', s.real));
      const name = (
        await tdb.pool.query<{ normalized_name: string }>(
          'SELECT normalized_name FROM companies WHERE id = $1',
          [s.left],
        )
      ).rows[0]?.normalized_name;
      expect(name).toBe('other name');
    });
  },
);

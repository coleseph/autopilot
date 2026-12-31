/**
 * The catalog half of api-system-role.int.test.ts, in a file of its own: it compares every policy
 * of the API's system role with this release's scope list. A newer migration that adds a scope is
 * meant to differ from an older list, so tools/deploy/compat-suite.json leaves this one file out
 * and the older release's tests of what the role may do keep running.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_SCOPES } from './scopes.js';
import { API_SYSTEM_SCOPES } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('policies of autopilot_api_system', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('every policy TO autopilot_api_system names only scopes on the API allow-list', async () => {
    const r = await tdb.pool.query<{ tablename: string; policyname: string; expr: string }>(
      `SELECT tablename, policyname, coalesce(qual,'') || ' ' || coalesce(with_check,'') AS expr
         FROM pg_policies WHERE 'autopilot_api_system' = ANY (roles)`,
    );
    expect(r.rows.length).toBeGreaterThan(0);
    const allScopes = Object.keys(SYSTEM_SCOPES);
    for (const row of r.rows) {
      const named = allScopes.filter((s) => new RegExp(`'${s}'`).test(row.expr));
      for (const s of named)
        expect(
          (API_SYSTEM_SCOPES as readonly string[]).includes(s),
          `${row.tablename}.${row.policyname} names ${s}`,
        ).toBe(true);
      // A policy that checks no scope would apply to every scope the role may set.
      expect(
        named.length > 0 || /app_current_system_scope\(\)\s+IN\b/i.test(row.expr),
        `${row.tablename}.${row.policyname} must name a scope`,
      ).toBe(true);
    }
  });
});

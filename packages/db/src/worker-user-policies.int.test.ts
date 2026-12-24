/**
 * T-702 follow-up: a worker user transaction runs as `autopilot_worker` with `app.user_id` set
 * (the worker logins cannot become `autopilot_app`). So every user-owned table that the worker
 * role can touch needs a worker policy keyed on the user id that is exactly as wide as the app
 * role's: same command, same USING, same WITH CHECK. Otherwise a worker user transaction either
 * sees nothing (a missing policy) or more than the app role would (a wider one).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

interface Policy {
  readonly table: string;
  readonly name: string;
  readonly cmd: string;
  readonly roles: string[];
  readonly qual: string | null;
  readonly withCheck: string | null;
}

describe.skipIf(DATABASE_URL === undefined)('worker user policies match the app role', () => {
  let tdb: TestDatabase;
  let policies: Policy[];
  let workerTables: Set<string>;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const p = await tdb.pool.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT tablename, policyname, cmd, roles::text[] AS roles, qual, with_check
         FROM pg_policies WHERE schemaname = 'public'`,
    );
    policies = p.rows.map((r) => ({
      table: r.tablename,
      name: r.policyname,
      cmd: r.cmd,
      roles: r.roles,
      qual: r.qual,
      withCheck: r.with_check,
    }));
    const t = await tdb.pool.query<{ tablename: string }>(
      `SELECT c.relname AS tablename FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND (has_any_column_privilege('autopilot_worker', c.oid, 'SELECT')
               OR has_any_column_privilege('autopilot_worker', c.oid, 'INSERT')
               OR has_any_column_privilege('autopilot_worker', c.oid, 'UPDATE'))`,
    );
    workerTables = new Set(t.rows.map((r) => r.tablename));
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const covers = (p: Policy, role: string) => p.roles.includes(role) || p.roles.includes('public');
  const userKeyed = (p: Policy) =>
    /app_current_user_id\(\)/.test(`${p.qual ?? ''} ${p.withCheck ?? ''}`);
  const appUserPolicies = () => policies.filter((p) => covers(p, 'autopilot_app') && userKeyed(p));

  it('finds user policies to check', () => {
    expect(appUserPolicies().length).toBeGreaterThan(20);
  });

  it('gives every worker-reachable user-owned table a worker policy as wide as the app policy', () => {
    const gaps: string[] = [];
    for (const app of appUserPolicies()) {
      if (!workerTables.has(app.table)) continue;
      const matching = policies.filter(
        (w) =>
          w.table === app.table &&
          covers(w, 'autopilot_worker') &&
          w.cmd === app.cmd &&
          w.qual === app.qual &&
          w.withCheck === app.withCheck,
      );
      if (matching.length === 0) gaps.push(`${app.table}: ${app.name} (${app.cmd})`);
    }
    expect(gaps).toEqual([]);
  });

  it('gives no worker policy a wider reach than the app policy on the same table and command', () => {
    const wider: string[] = [];
    for (const w of policies) {
      if (!covers(w, 'autopilot_worker') || covers(w, 'autopilot_app')) continue;
      // A policy that also needs a system scope is not reachable from a plain user transaction.
      if (
        !userKeyed(w) ||
        /app_current_system_scope\(\)/.test(`${w.qual ?? ''} ${w.withCheck ?? ''}`)
      )
        continue;
      const app = appUserPolicies().find(
        (a) =>
          a.table === w.table &&
          a.cmd === w.cmd &&
          a.qual === w.qual &&
          a.withCheck === w.withCheck,
      );
      if (app === undefined) wider.push(`${w.table}: ${w.name} (${w.cmd})`);
    }
    expect(wider).toEqual([]);
  });
});

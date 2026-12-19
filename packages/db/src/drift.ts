/**
 * RLS drift detection (T-102). A table with a user_id column (or `users`) must:
 * - have row-level security enabled and forced;
 * - either give `autopilot_app` exactly the user-isolation policy (a read-only user table, where the
 *   app role cannot write, needs only a SELECT policy keyed to the user), or give the app
 *   role no privileges on it at all (system tables such as deletion_requests);
 * - have no policy for app/worker that is not tied to app_current_user_id() or a
 *   system scope (app_current_system_scope());
 * - give analytics SELECT-only policies.
 * CI runs this against a migrated database; any issue fails the build.
 */
import type pg from 'pg';

export interface DriftIssue {
  readonly table: string;
  readonly problem: string;
}

interface TableRow {
  table: string;
  rls: boolean;
  force: boolean;
  app_privileged: boolean;
  app_writes: boolean;
}

interface PolicyRow {
  table: string;
  policy: string;
  roles: string[];
  cmd: string;
  qual: string | null;
  with_check: string | null;
}

const TABLES = `
  SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
         has_table_privilege('autopilot_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS app_privileged,
         has_table_privilege('autopilot_app', c.oid, 'INSERT, UPDATE, DELETE') AS app_writes
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     AND (c.relname = 'users' OR EXISTS (
       SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'user_id' AND NOT a.attisdropped))`;

const POLICIES = `
  SELECT tablename AS table, policyname AS policy, roles::text[] AS roles, cmd, qual, with_check
    FROM pg_policies WHERE schemaname = 'public'`;

const USER_KEY = /app_current_user_id\(\)/;
const SCOPED = /app_current_system_scope\(\)/;

function policyProblems(p: PolicyRow): string[] {
  const out: string[] = [];
  const text = `${p.qual ?? ''} ${p.with_check ?? ''}`;
  const tied = USER_KEY.test(text) || SCOPED.test(text);
  if (p.roles.includes('public')) out.push(`policy ${p.policy} applies to PUBLIC`);
  if ((p.roles.includes('autopilot_app') || p.roles.includes('autopilot_worker')) && !tied) {
    out.push(`policy ${p.policy} is not tied to the user or a system scope`);
  }
  if (p.roles.includes('autopilot_analytics') && p.cmd !== 'SELECT') {
    out.push(`analytics policy ${p.policy} allows ${p.cmd}`);
  }
  return out;
}

function hasAppIsolation(policies: PolicyRow[], appWrites: boolean): boolean {
  return policies.some(
    (p) =>
      p.roles.includes('autopilot_app') &&
      USER_KEY.test(p.qual ?? '') &&
      (appWrites
        ? p.cmd === 'ALL' && USER_KEY.test(p.with_check ?? '')
        : p.cmd === 'ALL' || p.cmd === 'SELECT'),
  );
}

export async function findRlsDrift(client: pg.ClientBase): Promise<DriftIssue[]> {
  const tables = (await client.query<TableRow>(TABLES)).rows;
  const policies = (await client.query<PolicyRow>(POLICIES)).rows;
  const issues: DriftIssue[] = [];
  for (const t of tables) {
    const mine = policies.filter((p) => p.table === t.table);
    if (!t.rls) issues.push({ table: t.table, problem: 'row-level security is not enabled' });
    if (!t.force) issues.push({ table: t.table, problem: 'row-level security is not forced' });
    if (t.app_privileged && !hasAppIsolation(mine, t.app_writes)) {
      issues.push({
        table: t.table,
        problem: 'app role has privileges but no user-isolation policy',
      });
    }
    for (const problem of mine.flatMap(policyProblems)) issues.push({ table: t.table, problem });
  }
  return issues.sort(
    (a, b) => a.table.localeCompare(b.table) || a.problem.localeCompare(b.problem),
  );
}

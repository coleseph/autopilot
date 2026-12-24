/**
 * T-702 guard: integration suites that drive the database through the data facade must connect
 * through a deployed-shaped login (`loginDataAccess` / `tdb.loginUrl`), not the superuser in
 * DATABASE_URL. The superuser may SET ROLE to anything and bypasses RLS, which hid a launch
 * blocker (worker user transactions could not become autopilot_app on RDS).
 *
 * Suites written before the guard are listed in real-login-grandfather.json. The list only ever
 * shrinks: a listed file that no longer needs listing must be removed (this test fails until it
 * is), and the list can never grow past GRANDFATHER_MAX. Converting a suite means switching it to
 * the login helpers and deleting its line; that is the whole of the work in each later PR.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Never raise this. Lower it as the list shrinks. */
const GRANDFATHER_MAX = 0;

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const FACADE = /\b(createDataAccess|withUserTx|withSystemTx|withSystemTxIfAny|withGlobalReadTx)\(/;
const REAL_LOGIN = /\b(loginDataAccess|loginDatabase|loginUrl)\(|CREATE ROLE [^;]*NOBYPASSRLS/;

function intSuites(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.next', '.next-e2e-shared', 'coverage'].includes(e.name))
      continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) intSuites(full, out);
    else if (e.name.endsWith('.int.test.ts')) out.push(relative(ROOT, full));
  }
  return out;
}

const grandfathered: string[] = JSON.parse(
  readFileSync(join(import.meta.dirname, 'real-login-grandfather.json'), 'utf8'),
) as string[];

const suites = ['apps', 'packages', 'tools'].flatMap((d) => intSuites(join(ROOT, d)));
const needsLogin = (file: string) => {
  const text = readFileSync(join(ROOT, file), 'utf8');
  return FACADE.test(text) && !REAL_LOGIN.test(text);
};

describe('integration suites connect through deployed-shaped logins', () => {
  const list = grandfathered;

  it('finds the suites', () => {
    expect(suites.length).toBeGreaterThan(100);
  });

  it('lists every suite that still uses the superuser facade, and only those', () => {
    const offenders = suites.filter(needsLogin).sort();
    expect(offenders).toEqual([...list].sort());
  });

  it('never grows the grandfather list', () => {
    expect(list.length).toBeLessThanOrEqual(GRANDFATHER_MAX);
  });
});

/**
 * T-953 (watchdog condition 2): only the admin console writes a confirmation of what a site's terms
 * allow or grants `terms_confirmer`. No migration seed, fixture, script or demo code may do either.
 * The one place a row is written is the staff_terms_confirm function (and the grant, staff_terms_grant)
 * in the part 2a migration, which checks the actor; its tests live in the two files allowed below.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(ts|tsx|mts|mjs|js|sql|py|sh|json|yml|yaml)$/u.test(f))
  .filter((f) => existsSync(new URL(f, root)));

const WRITES = [
  /insert\s+into\s+"?submission_terms_confirmations/iu,
  /update\s+"?submission_terms_confirmations/iu,
  /"?terms_confirmer"?\s*=\s*(true|p_on|\$|'t)/iu,
  /insert\s+into\s+"?staff_users"?[^;]*terms_confirmer/iu,
];

/** The function bodies, and the tests that prove them. */
const ALLOWED = new Set([
  'packages/db/migrations/0108_t953_terms_storage.sql',
  'packages/db/src/terms-confirmations.int.test.ts',
  'tools/ci/terms-grants.test.ts',
  // T-754: the fill confirmation's own function body, which checks the actor the same way, and the
  // test that proves it with two staff members it makes itself.
  'packages/db/migrations/0165_t754_fill_switches.sql',
  'packages/db/src/fill-switches.int.test.ts',
]);

describe('T-953 only the admin console confirms or grants', () => {
  it('finds the repository files', () => {
    expect(files.length).toBeGreaterThan(1000);
  });

  it('T-953 AC 2: no file but the function bodies and their tests writes a confirmation or the grant', () => {
    const offenders = files
      .filter((f) => !ALLOWED.has(f))
      .filter((f) => {
        const text = readFileSync(new URL(f, root), 'utf8');
        return WRITES.some((re) => re.test(text));
      });
    expect(offenders).toEqual([]);
  });

  it('T-953 AC 2: the migration writes only inside staff_terms_confirm, staff_terms_withdraw and staff_terms_grant', () => {
    const sql = readFileSync(
      new URL('packages/db/migrations/0108_t953_terms_storage.sql', root),
      'utf8',
    );
    const bodies = sql.split(/CREATE FUNCTION /u).slice(1);
    const writers = bodies
      .filter(
        (b) =>
          WRITES.some((re) => re.test(b)) || /UPDATE "submission_terms_confirmations"/u.test(b),
      )
      .map((b) => b.slice(0, b.indexOf('(')));
    expect(writers.sort()).toEqual([
      'staff_terms_confirm',
      'staff_terms_grant',
      'staff_terms_withdraw',
    ]);
    // Outside the function bodies (the table statements before them) nothing inserts a row.
    const before = sql.slice(0, sql.indexOf('CREATE FUNCTION '));
    expect(before).not.toMatch(/insert\s+into/iu);
  });
});

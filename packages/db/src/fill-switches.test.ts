/**
 * T-754 D14, D15 (T-953 condition 2 applied to filling): nobody but a staff session opens a fill
 * switch, records an own-account result or confirms the fill terms. No migration, seed, fixture,
 * demo or other code may call the writers. Only the files listed here may name them; a new caller
 * (the admin console) joins the list in review.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  FILL_EARLY_SAVING_DECIDED,
  FILL_TERMS_REGISTER,
  PERSON_SENDS_S3_KEYS,
} from '@autopilot/core';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const MIGRATION = 'packages/db/migrations/0191_t754_fill_switches.sql';

/** The writers that open or feed a switch, by their SQL and TypeScript names. Closing is narrow only. */
const WRITERS =
  /\b(app_set_fill_switch|app_record_fill_pilot|staff_fill_terms_confirm|setFillSwitch|recordFillPilot|confirmFillTerms)\b|\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(fill_switches|fill_pilot_results)\b/i;

const ALLOWED = new Set([
  MIGRATION,
  'packages/db/src/fill-switches.ts',
  'packages/db/src/fill-switches.test.ts',
  'packages/db/src/fill-switches.int.test.ts',
  'packages/db/src/support-terms.ts',
  // Test databases only: opens one switch for the owner through the same functions (part 3).
  'packages/db/src/__tests__/fill.ts',
  // The console's key-touch step that confirms an entry's words. It moves no switch (tested below).
  'apps/admin/src/routes/terms.ts',
  // The privacy register's notes name a writer; it is data for the generator, not code.
  'docs/security/register/tables/23_fill_switches.py',
]);

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.next-e2e-shared',
  'coverage',
  '.git',
  '.turbo',
  'build',
  'android',
  'ios',
]);
const CODE = /\.(ts|tsx|js|mjs|cjs|sql|py|sh|json|ya?ml)$/;

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.drizzle-probe-')) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) files(full, out);
    else if (CODE.test(e.name)) out.push(relative(ROOT, full));
  }
  return out;
}

/** The migration's statements outside function bodies and DO blocks. */
function outsideBodies(text: string): string {
  return text
    .replace(/AS \$\$[\s\S]*?\$\$;/g, 'AS <body>;')
    .replace(/DO \$\$[\s\S]*?\$\$;/g, 'DO <block>;')
    .replace(/^CREATE TRIGGER .*$/gm, '')
    .replace(/^\s*--.*$/gm, '');
}

describe('T-754 D14: only a staff session opens a fill switch', () => {
  it('no file outside the allowed list names a writer', () => {
    const offenders = files(ROOT).filter(
      (f) => !ALLOWED.has(f) && WRITERS.test(readFileSync(join(ROOT, f), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the support console confirms words and reads switches; nothing in it opens one or records a run', () => {
    const opener =
      /\b(app_set_fill_switch|app_record_fill_pilot|setFillSwitch|recordFillPilot|app_close_fill_switch|closeFillSwitch)\b/;
    const offenders = files(join(ROOT, 'apps', 'admin')).filter((f) =>
      opener.test(readFileSync(join(ROOT, f), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the migration seeds every switch at nobody and records nothing else', () => {
    const top = outsideBodies(readFileSync(join(ROOT, MIGRATION), 'utf8'));
    const dml = top.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?\w+"?[^;]*;/gi) ?? [];
    expect(dml).toHaveLength(1);
    expect(dml[0]).toMatch(/^INSERT INTO "fill_switches" \("system"\) SELECT s FROM unnest/);
    // The one statement names no audience, so every row takes the column default.
    expect(dml[0]).not.toMatch(/audience|owner|everyone/);
    expect(top).toMatch(/"audience" text DEFAULT 'nobody' NOT NULL/);
  });

  it("the shipped state opens nothing: the register is empty, and cole's answer on early saving left no sensitive answer to fill", () => {
    // cole, 2027-01-01: "Yes, but not the sensitive answers". The answer lifts one condition only.
    expect(FILL_EARLY_SAVING_DECIDED).toBe(true);
    expect(PERSON_SENDS_S3_KEYS).toEqual([]);
    expect(FILL_TERMS_REGISTER).toEqual([]);
  });

  it('the fill switch code never names a send route', () => {
    const src = readFileSync(join(ROOT, 'packages/db/src/fill-switches.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/send_routes|sendRoute|app_send_route|app_set_send/i);
  });
});

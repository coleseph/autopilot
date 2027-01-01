/** T-887: what makes two pull requests fail together, read from their migrations. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gatesAt, unpinned } from './clash.ts';

const MIGRATIONS = 'packages/db/migrations';
const fn = (name: string, ...pins: string[]): string =>
  `-- SECURITY DEFINER in a comment\nCREATE FUNCTION ${name}(a uuid) RETURNS void\n  LANGUAGE plpgsql SECURITY DEFINER\n${pins
    .map((g) => `  SET ${g} = ''`)
    .join('\n')}\nAS $$ BEGIN PERFORM 1; END $$;`;
const addGate = (gate: string): string =>
  `DO $$ BEGIN FOR r IN SELECT 1 LOOP\n EXECUTE format('ALTER FUNCTION %s SET ${gate} = ''''', r.fn);\n END LOOP; END $$;`;
const both = (...statements: string[]): string => statements.join('\n--> statement-breakpoint\n');

describe('unpinned', () => {
  const gates = ['app.old', 'app.new_one'];
  it('names a function that comes after the gate it does not know, and not one before it', () => {
    const later = fn('later', 'app.old');
    expect(unpinned([addGate('app.new_one'), later], gates)).toEqual(['later: app.new_one']);
    expect(unpinned([later, addGate('app.new_one')], gates)).toEqual([]);
  });
  it('forgets the pins of a function that is replaced, and the one that is no definer any more', () => {
    const first = fn('f', 'app.old', 'app.new_one');
    expect(unpinned([first, fn('f', 'app.old')], gates)).toEqual(['f: app.new_one']);
    const plain =
      'CREATE OR REPLACE FUNCTION f(a uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;';
    expect(unpinned([fn('f'), plain], gates)).toEqual([]);
  });
  it('leaves out the gates that a function sets on purpose', () => {
    const employer = ['user', 'org'].map((who) => `app.employer_${who}_id`);
    expect(unpinned([fn('employer_x')], employer)).toEqual([]);
    expect(unpinned([fn('app_x')], employer)).toHaveLength(2);
  });
  it('agrees with the database test on the migrations of the last half year', () => {
    // Merged migrations never change, so this list does not either.
    const files = readdirSync(MIGRATIONS).filter((f) => f >= '0107' && f < '0157_');
    const sql = files.filter((f) => f.endsWith('.sql')).sort();
    const texts = sql.map((f) => readFileSync(`${MIGRATIONS}/${f}`, 'utf8'));
    const known = gatesAt('HEAD').filter((g) => both(...texts).includes(g));
    expect(known.length).toBeGreaterThan(25);
    expect(unpinned(texts, known)).toEqual([]);
    expect(unpinned(texts, [...known, 'app.nobody_pins']).length).toBeGreaterThan(20);
  });
});

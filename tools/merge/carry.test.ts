/**
 * A review carries to a new head only when that head changes nothing the reviewer read: main's new
 * commits, the migration renumbered, and the files rebuilt from sources (journal, snapshot, the
 * register outputs). Throwaway repositories, as in prep.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isRenumberOnly, reviewedWork } from './carry.ts';

const M = 'packages/db/migrations';
let dir: string;
const sh = (...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const save = (msg = 'x'): string => {
  sh('add', '-A');
  sh('commit', '-qm', msg);
  return sh('rev-parse', 'HEAD').trim();
};
const journal = (...tags: string[]): string =>
  `${JSON.stringify({ version: '7', dialect: 'postgresql', entries: tags.map((tag, idx) => ({ idx, version: '7', when: idx + 1, tag, breakpoints: true })) }, null, 2)}\n`;
const REGISTER = 'docs/security/register/classification.py';
/** The register, with the branch's row near the top and main's near the bottom, as real rows land. */
const reg = (mine?: string, theirs?: string): string =>
  [
    'a',
    ...(mine === undefined ? [] : [mine]),
    'b',
    'c0',
    'd',
    'e',
    'f',
    ...(theirs === undefined ? [] : [theirs]),
    'z',
    '',
  ].join('\n');
const OUTPUT = 'docs/security/data-classification.md';
const THREATS = 'docs/security/threat-model.md';
const threats = (rows: string, prose = 'by hand'): string =>
  `# Threats\n\n${prose}\n\n<!-- BEGIN GENERATED: threats -->\n${rows}\n<!-- END GENERATED: threats -->\n`;
const HASHED = 'packages/llm-gateway/src/register.generated.ts';

/** main and a branch that adds a migration, a column in the register and a code line. */
let old: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'carry-'));
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@example.test');
  sh('config', 'user.name', 't');
  put(`${M}/0000_a.sql`, '-- a\n');
  put(`${M}/meta/_journal.json`, journal('0000_a'));
  put(`${M}/meta/0000_snapshot.json`, '{"id":"m0"}\n');
  put(REGISTER, reg());
  put(OUTPUT, '2 tables, 1 column\n');
  put(HASHED, "export const REGISTER_HASH = 'h0';\n");
  put('src.ts', 'one\n');
  save();
  sh('checkout', '-qb', 'pr');
  put(`${M}/0001_mine.sql`, 'ALTER TABLE t ADD COLUMN c int;\n');
  put(`${M}/meta/_journal.json`, journal('0000_a', '0001_mine'));
  put(`${M}/meta/0000_snapshot.json`, '{"id":"p1","c":1}\n');
  put(REGISTER, reg('c'));
  put(OUTPUT, '2 tables, 2 columns\n');
  put(HASHED, "export const REGISTER_HASH = 'h1';\n");
  put('src.ts', 'one\ntwo\n');
  old = save('mine');
  // main lands another migration and another register column.
  sh('checkout', '-q', 'main');
  put(`${M}/0001_theirs.sql`, '-- theirs\n');
  put(`${M}/meta/_journal.json`, journal('0000_a', '0001_theirs'));
  put(`${M}/meta/0000_snapshot.json`, '{"id":"m1","t":1}\n');
  put(REGISTER, reg(undefined, 't'));
  put(OUTPUT, '2 tables, 2 columns\n');
  put(HASHED, "export const REGISTER_HASH = 'h2';\n");
  save('theirs');
  sh('checkout', '-q', 'pr');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** What merge:prep does: take main, renumber 0001_mine to 0002_mine, rebuild generated files. */
function prepLike(extra: () => void = () => undefined): string {
  try {
    sh('merge', '-q', '--no-edit', 'main');
  } catch {
    // The generated files and the register conflict; resolve them as a person and prep would.
  }
  renameSync(join(dir, `${M}/0001_mine.sql`), join(dir, `${M}/0002_mine.sql`));
  put(`${M}/meta/_journal.json`, journal('0000_a', '0001_theirs', '0002_mine'));
  put(`${M}/meta/0000_snapshot.json`, '{"id":"p2","t":1,"c":1}\n');
  put(REGISTER, reg('c', 't'));
  put(OUTPUT, '2 tables, 3 columns\n');
  put(HASHED, "export const REGISTER_HASH = 'h3';\n");
  extra();
  return save('prep');
}

describe('isRenumberOnly: a review carries across a renumber and nothing else', () => {
  it('a real renumber, with main merged and the generated files rebuilt, carries', () => {
    const head = prepLike();
    expect(isRenumberOnly('main', old, head, dir)).toBe(true);
  });

  it('the same head carries to itself', () => {
    expect(isRenumberOnly('main', old, old, dir)).toBe(true);
  });

  it('any extra changed line does not carry', () => {
    const head = prepLike(() => {
      put('src.ts', 'one\ntwo\nthree\n');
    });
    expect(isRenumberOnly('main', old, head, dir)).toBe(false);
  });

  it('a row added to a list carries when main moves it away from the end of the file (T-887)', () => {
    // Each row begins and ends like its neighbours, so there are several ways to show the added one.
    // Without lines around it, git picks one by the distance to the end of the file.
    const row = (name: string): string => `  {\n    table: '${name}',\n    rule: 'same',\n  },\n`;
    const list = (mine: string, end: number): string =>
      `${row('a')}${mine}${row('b')}// ${'x'.repeat(end)}\n`;
    sh('checkout', '-q', 'main');
    put('list.ts', list('', 965));
    save('list');
    sh('checkout', '-qb', 'rows');
    put('list.ts', list(row('mine'), 965));
    const read = save('mine');
    sh('checkout', '-q', 'main');
    put('list.ts', list('', 1_050));
    save('theirs');
    sh('checkout', '-q', 'rows');
    sh('merge', '-q', '--no-edit', 'main');
    const head = sh('rev-parse', 'HEAD').trim();
    expect(isRenumberOnly('main', read, head, dir)).toBe(true);
    put('list.ts', list(row('other'), 1_050));
    expect(isRenumberOnly('main', read, save('edited'), dir)).toBe(false);
  });

  it('of a file generated in part, the rebuilt part carries and an edit to its prose does not (T-887)', () => {
    sh('checkout', '-q', 'main');
    put(THREATS, threats('2 rows'));
    save('threats');
    sh('checkout', '-q', 'pr');
    sh('merge', '-q', '--no-edit', '-X', 'theirs', 'main');
    put(THREATS, threats('3 rows'));
    const read = save('mine');
    put(THREATS, threats('4 rows'));
    const rebuilt = save('rebuilt');
    expect(isRenumberOnly('main', read, rebuilt, dir)).toBe(true);
    put(THREATS, threats('4 rows', 'by hand, but weaker'));
    expect(isRenumberOnly('main', read, save('edited'), dir)).toBe(false);
  });

  describe('the budget of unused exports (T-887)', { timeout: 30_000 }, () => {
    const budget = 'tools/ci/unused-exports-budget.json';
    const file = (exports: number, types: number): string => JSON.stringify({ exports, types });
    const write = (text: string): string => {
      put(budget, text);
      return save();
    };

    it('carries while it is not above main, and not when a number is', () => {
      sh('checkout', '-q', 'main');
      write(file(9, 9));
      sh('checkout', '-qb', 'other');
      put('src.ts', 'one\nthree\n');
      const read = write(file(7, 9));
      expect(isRenumberOnly('main', read, write(file(9, 9)), dir)).toBe(true);
      expect(isRenumberOnly('main', read, write(file(6, 10)), dir)).toBe(false);
    });

    it('does not carry when main does not have the file, or it cannot be read', () => {
      sh('checkout', '-q', 'pr');
      const read = write(file(9, 9));
      expect(isRenumberOnly('main', read, write(file(8, 9)), dir)).toBe(false);

      sh('checkout', '-q', 'main');
      write(file(9, 9));
      sh('checkout', '-qb', 'other');
      write('{ "exports": ');
      expect(() => reviewedWork('main', 'other', dir)).not.toThrow();
      expect(reviewedWork('main', 'other', dir)).not.toBe(reviewedWork('main', 'main', dir));
    });
  });

  it('an edit to the migration SQL does not carry', () => {
    const head = prepLike(() => {
      put(`${M}/0002_mine.sql`, 'ALTER TABLE t ADD COLUMN c bigint;\n');
    });
    expect(isRenumberOnly('main', old, head, dir)).toBe(false);
  });

  it('a second journal entry does not carry, even with no SQL file', () => {
    const head = prepLike(() => {
      put(`${M}/meta/_journal.json`, journal('0000_a', '0001_theirs', '0002_mine', '0003_more'));
    });
    expect(isRenumberOnly('main', old, head, dir)).toBe(false);
  });

  it('a journal that rewrites one of main entries does not carry', () => {
    const head = prepLike(() => {
      put(`${M}/meta/_journal.json`, journal('0000_a', '0001_other', '0002_mine'));
    });
    expect(isRenumberOnly('main', old, head, dir)).toBe(false);
  });

  it('a change to a register source the reviewer did not read does not carry', () => {
    const head = prepLike(() => {
      put(REGISTER, reg('c\ns3_dob', 't'));
    });
    expect(isRenumberOnly('main', old, head, dir)).toBe(false);
  });

  it('a commit that is gone does not carry', () => {
    expect(isRenumberOnly('main', 'f'.repeat(40), old, dir)).toBe(false);
  });
});

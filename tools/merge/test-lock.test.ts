/** T-809: the test lock holds edits to tests, limits and gates, and lets additions and moves through. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedScripts, covers, heldChanges, lockBetween, loosened } from './test-lock.ts';

let dir: string;
const sh = (...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const save = (): string => {
  sh('add', '-A');
  sh('commit', '-qm', 'x', '--allow-empty');
  return sh('rev-parse', 'HEAD').trim();
};

const TEST = `import { it } from 'vitest';
it('adds', () => {
  expect(add(1, 2)).toBe(3);
  expect(add(2, 2)).toBe(4);
});
`;
let base: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lock-'));
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@example.test');
  sh('config', 'user.name', 't');
  put('apps/a/src/add.test.ts', TEST);
  put('apps/a/src/add.ts', 'export const add = 1;\n');
  put('tools/ci/coverage-floors.json', '{"packages":{"apps/a":{"lines":90}}}\n');
  put('package.json', '{"scripts":{"test":"vitest run"}}\n');
  base = save();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const held = (): string[] => {
  const head = save();
  return lockBetween(base, head, dir).held.map((h) => `${h.path}: ${h.why}`);
};

describe('the test lock', () => {
  it('lets product code and new tests through', () => {
    put('apps/a/src/add.ts', 'export const add = 2;\n');
    put('apps/a/src/add.test.ts', `${TEST}it('more', () => {});\n`);
    put('apps/a/src/new.test.ts', TEST);
    expect(held()).toEqual([]);
  });

  it('holds a weakened assertion, a removed one and a deleted file', () => {
    put('apps/a/src/add.test.ts', TEST.replace('toBe(3)', 'toBeDefined()'));
    expect(held()).toEqual(['apps/a/src/add.test.ts: 1 existing test line(s) removed or edited']);
    put('apps/a/src/add.test.ts', TEST.replace('  expect(add(2, 2)).toBe(4);\n', ''));
    expect(held()).toHaveLength(1);
    rmSync(join(dir, 'apps/a/src/add.test.ts'));
    expect(held()[0]).toContain('deleted');
  });

  it('holds a skip added to an existing test', () => {
    put('apps/a/src/add.test.ts', `${TEST}describe.skip('later', () => {});\n`);
    expect(held()[0]).toContain('skips or narrows');
  });

  it('lets a test move to another file, whole or in parts, and reindent', () => {
    rmSync(join(dir, 'apps/a/src/add.test.ts'));
    put('packages/b/test/sum.test.ts', `describe('x', () => {\n${TEST.replace(/^/gmu, '  ')}});\n`);
    expect(held()).toEqual([]);
  });

  it('holds a move that loses an assertion or leaves the test globs', () => {
    rmSync(join(dir, 'apps/a/src/add.test.ts'));
    put('packages/b/src/sum.test.ts', TEST.replace('  expect(add(2, 2)).toBe(4);\n', ''));
    expect(held()).toHaveLength(1);
    rmSync(join(dir, 'packages/b/src/sum.test.ts'));
    put('packages/b/src/sum.ts', TEST);
    expect(held()).toHaveLength(1);
  });

  it('lets a trace id be added to a title', () => {
    put('apps/a/src/add.test.ts', TEST.replace("'adds'", "'adds (T-709 AC 2)'"));
    expect(held()).toEqual([]);
  });

  it('holds a lowered floor and lets a raised one through', () => {
    put('tools/ci/coverage-floors.json', '{"packages":{"apps/a":{"lines":89}}}\n');
    expect(held()[0]).toContain('/packages/apps/a/lines 90 -> 89');
    put('tools/ci/coverage-floors.json', '{"packages":{"apps/a":{"lines":91}}}\n');
    expect(held()).toEqual([]);
  });

  it('holds a change to the unused-export scope (knip.json), and a raised budget but not a lowered one', () => {
    put('knip.json', '{"ignoreWorkspaces":["apps/a"]}\n');
    expect(held()).toEqual(['knip.json: gate configuration changed']);
    rmSync(join(dir, 'knip.json'));
    put('tools/ci/unused-exports-budget.json', '{"exports":10,"types":4}\n');
    base = save();
    sh('checkout', '-qb', 'budget');
    put('tools/ci/unused-exports-budget.json', '{"exports":9,"types":4}\n');
    expect(held()).toEqual([]);
    put('tools/ci/unused-exports-budget.json', '{"exports":11,"types":4}\n');
    expect(held()[0]).toContain('/exports 10 -> 11');
  });

  it('holds gate configuration and a changed script, not a new script', () => {
    put('.github/workflows/ci.yml', 'on: push\n');
    expect(held()).toEqual(['.github/workflows/ci.yml: gate configuration changed']);
    rmSync(join(dir, '.github'), { recursive: true });
    put('package.json', '{"scripts":{"test":"true"}}\n');
    expect(held()).toEqual(['package.json: existing script(s) changed: test']);
    put('package.json', '{"scripts":{"test":"vitest run","x":"y"}}\n');
    expect(held()).toEqual([]);
  });
});

describe('update pull requests (T-893)', () => {
  it('T-893 AC 2: an action update is held like any workflow edit, a dependency update is not', () => {
    put('.github/workflows/x.yml', '      - uses: a/b@2222 # v2\n');
    expect(held()).toEqual(['.github/workflows/x.yml: gate configuration changed']);
    rmSync(join(dir, '.github/workflows/x.yml'));
    put('package.json', '{"scripts":{"test":"vitest run"},"dependencies":{"left":"2.0.0"}}\n');
    expect(held()).toEqual([]);
  });
});

describe('the approval print', () => {
  it('survives taking main and renumbering a migration, and moves when a held change does', () => {
    put('packages/db/src/__tests__/m.test.ts', 'it("0093_add", () => { a(); });\n');
    base = save();
    sh('checkout', '-qb', 'pr');
    put('packages/db/src/__tests__/m.test.ts', 'it("0094_more", () => { a(); });\n');
    const first = lockBetween('main', save(), dir).print;

    sh('checkout', '-q', 'main');
    put('apps/a/src/other.ts', 'x\n');
    save();
    sh('checkout', '-q', 'pr');
    sh('merge', '-q', 'main');
    put('packages/db/src/__tests__/m.test.ts', 'it("0095_more", () => { a(); });\n');
    expect(lockBetween('main', save(), dir).print).toBe(first);

    put('packages/db/src/__tests__/m.test.ts', 'it("0095_more", () => { b(); });\n');
    expect(lockBetween('main', save(), dir).print).not.toBe(first);
  });

  it('T-887: an approval covers a generated file that was rebuilt for main, and no edited test', () => {
    const SNAP = 'infra/test/__snapshots__/snapshot.test.ts.snap';
    put(SNAP, 'alarm: 1\nhash: a\n');
    base = save();
    sh('checkout', '-qb', 'pr');
    put('apps/a/src/add.test.ts', TEST.replace('toBe(4)', 'toBe(5)'));
    put(SNAP, 'alarm: 2\nhash: b\n');
    const approved = save();

    sh('checkout', '-q', 'main');
    put(SNAP, 'alarm: 1\nhash: c\n');
    save();
    sh('checkout', '-q', 'pr');
    sh('merge', '-q', '-s', 'ours', 'main');
    put(SNAP, 'alarm: 2\nhash: d\n');
    const taken = save();
    expect(lockBetween('main', taken, dir).print).not.toBe(
      lockBetween('main', approved, dir).print,
    );
    expect(covers('main', approved, taken, dir)).toBe(true);

    put('apps/a/src/add.test.ts', TEST.replace('toBe(4)', 'toBe(6)'));
    expect(covers('main', approved, save(), dir)).toBe(false);
  }, 30_000);

  it('T-887: survives a trace reason whose neighbours changed on main, and moves when its own text does', () => {
    const REASONS = 'docs/plan/trace-reasons.json';
    const reasons = (entries: Record<string, string>): void => {
      const all = Object.entries(entries).map(([k, reason]) => [k, { reason }]);
      put(REASONS, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`);
    };
    reasons({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b' });
    base = save();
    sh('checkout', '-qb', 'pr');
    reasons({ 'T-1 AC 1': 'a', 'T-5 AC 1': 'mine' });
    const first = lockBetween('main', save(), dir);
    expect(first.held.map((h) => h.path)).toEqual([REASONS]);

    sh('checkout', '-q', 'main');
    reasons({ 'T-1 AC 1': 'a', 'T-2 AC 1': 'b', 'T-8 AC 1': 'main' });
    save();
    sh('checkout', '-q', 'pr');
    sh('merge', '-q', '-s', 'ours', 'main');
    // As merge:prep leaves it: the branch's entry is no longer the last one.
    reasons({ 'T-1 AC 1': 'a', 'T-5 AC 1': 'mine', 'T-8 AC 1': 'main' });
    expect(lockBetween('main', save(), dir).print).toBe(first.print);

    reasons({ 'T-1 AC 1': 'a', 'T-5 AC 1': 'other', 'T-8 AC 1': 'main' });
    expect(lockBetween('main', save(), dir).print).not.toBe(first.print);
    // Dropping main's own entry is a change of the branch, never a neighbour that moved.
    reasons({ 'T-1 AC 1': 'a', 'T-5 AC 1': 'mine' });
    expect(lockBetween('main', save(), dir).print).not.toBe(first.print);
  });
});

describe('limits', () => {
  it('reads floors and ceilings in their own direction', () => {
    expect(loosened('min', '{"a":5}', '{"a":4}')).toEqual(['/a 5 -> 4']);
    expect(loosened('min', '{"a":5}', '{"a":6,"b":1}')).toEqual([]);
    expect(loosened('min', '{"a":5}', '{}')).toEqual(['/a removed']);
    expect(loosened('max', '{"a":5}', '{"a":6}')).toEqual(['/a 5 -> 6']);
    expect(loosened('max', '{"a":5}', '{"a":4}')).toEqual([]);
    expect(loosened('max', '{"a":5}', '{"a":5,"b":9}')).toEqual(['/b added']);
    expect(loosened('min', '{"x":["a"]}', '{"x":[]}')).toEqual(['/x changed']);
  });
  it('holds a limits file that is removed', () => {
    const c = {
      oldPath: 'tools/mutation/floors.json',
      path: 'tools/mutation/floors.json',
      status: 'deleted' as const,
      removed: ['{}'],
      added: [],
    };
    const read = (side: 'base' | 'head'): string | undefined =>
      side === 'base' ? '{}' : undefined;
    expect(heldChanges([c], read)).toHaveLength(1);
  });
  it('names the scripts that changed', () => {
    expect(changedScripts('{"scripts":{"a":"1","b":"2"}}', '{"scripts":{"a":"1"}}')).toEqual(['b']);
  });
});

import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  KNOWN_GAPS,
  checkFactories,
  factoriesIn,
  findDeadFactories,
  isTestFile,
  loadSources,
} from './dead-factories.ts';

describe('dead-factory check (T-701 AC 4)', () => {
  const sources = new Map([
    ['apps/api/src/a.ts', 'export function createLive() {}\nexport function createDead() {}'],
    ['apps/api/src/b.ts', 'export async function buildInner() {}\nconst x = buildInner();'],
    ['apps/api/src/main.ts', "import { createLive } from './a';"],
    ['apps/api/src/a.test.ts', "import { createDead } from './a';"],
    ['packages/x/src/c.ts', 'export function createElsewhere() {}'],
  ]);

  it('finds exported factories referenced only by tests, in app sources only', () => {
    expect(findDeadFactories(sources)).toEqual([{ name: 'createDead', file: 'apps/api/src/a.ts' }]);
  });

  it('fails on an unlisted dead factory and on a stale known gap', () => {
    const dead = findDeadFactories(sources);
    expect(checkFactories(dead, {})).toEqual([
      'apps/api/src/a.ts: createDead is referenced only by tests (wire it or delete it)',
    ]);
    expect(checkFactories(dead, { createDead: 'T-1', createLive: 'T-2' })).toEqual([
      'createLive is live now: remove it from KNOWN_GAPS in tools/ci/dead-factories.ts',
    ]);
  });

  it('recognises factory names and test files', () => {
    expect(factoriesIn('export function makeX() {}\nexport function helper() {}')).toEqual([
      'makeX',
    ]);
    expect(isTestFile('apps/x/src/y.int.test.ts')).toBe(true);
    expect(isTestFile('apps/x/src/__fixtures__/env.ts')).toBe(true);
    expect(isTestFile('apps/x/src/y.ts')).toBe(false);
  });

  it('passes on this repository, and its own gap list does not count as a reference', () => {
    const repo = loadSources(fileURLToPath(new URL('../../', import.meta.url)));
    expect(repo.has('tools/ci/dead-factories.ts')).toBe(false);
    const dead = findDeadFactories(repo).map((d) => d.name);
    expect(dead).toEqual(expect.arrayContaining(Object.keys(KNOWN_GAPS)));
    expect(checkFactories(findDeadFactories(repo))).toEqual([]);
  });
});

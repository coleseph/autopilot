import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  KNOWN_GAPS,
  KNOWN_UNWIRED_HOOKS,
  checkFactories,
  checkHooks,
  factoriesIn,
  findDeadFactories,
  findUnwiredHooks,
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

describe('unwired optional hooks (T-803 AC 3)', () => {
  const service = `export interface PrivacyServiceOptions {
  data: unknown;
  /** Revokes every web session of the user. */
  revokeSessions?: (userId: string) => Promise<void>;
  readonly onStale?: (count: number) => void;
  now?: () => Date;
}`;
  const planted = new Map([
    ['apps/api/src/privacy/service.ts', service],
    ['apps/api/src/compose.ts', 'createPrivacyService({ data, now });'],
  ]);

  it('finds an optional function hook that no composition root supplies (the F-28 shape)', () => {
    expect(findUnwiredHooks(planted).map((h) => h.key)).toEqual([
      'PrivacyServiceOptions.now',
      'PrivacyServiceOptions.onStale',
      'PrivacyServiceOptions.revokeSessions',
    ]);
    expect(checkHooks(findUnwiredHooks(planted), {})).toEqual([
      expect.stringContaining('PrivacyServiceOptions.now is optional'),
      expect.stringContaining('PrivacyServiceOptions.onStale is optional'),
      expect.stringContaining('PrivacyServiceOptions.revokeSessions is optional'),
    ]);
  });

  it('passes once a root supplies the hook, or the member is required, and ignores test files', () => {
    const wired = new Map(planted);
    wired.set(
      'apps/api/src/compose.ts',
      'createPrivacyService({ data, now, revokeSessions: revoker, onStale, });',
    );
    expect(findUnwiredHooks(wired)).toEqual([]);
    const required = new Map(planted);
    required.set(
      'apps/api/src/privacy/service.ts',
      'export interface PrivacyServiceOptions {\n  revokeSessions: (userId: string) => Promise<void>;\n}',
    );
    expect(findUnwiredHooks(required)).toEqual([]);
    const test = new Map([['apps/api/src/privacy/service.test.ts', service]]);
    expect(findUnwiredHooks(test)).toEqual([]);
  });

  it('fails on a waiver whose hook is wired or gone, so the list only shrinks', () => {
    expect(checkHooks([], { 'PrivacyServiceOptions.revokeSessions': 'T-803' })).toEqual([
      'PrivacyServiceOptions.revokeSessions is wired or gone: remove it from KNOWN_UNWIRED_HOOKS',
    ]);
  });

  it('passes on this repository: every optional hook is supplied or waived with a reason', () => {
    const repo = loadSources(fileURLToPath(new URL('../../', import.meta.url)));
    expect(checkHooks(findUnwiredHooks(repo))).toEqual([]);
    for (const reason of Object.values(KNOWN_UNWIRED_HOOKS))
      expect(reason.length).toBeGreaterThan(10);
  });
});

/** T-893: nothing younger than the waiting period enters the lockfile, so Dependabot can resolve it. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lockedVersions, registryUrl, tooYoung, type Exception } from './lockfile-age';

const read = (p: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8');

const lock = (...keys: string[]): string =>
  `lockfileVersion: '9.0'\n\npackages:\n\n${keys.map((k) => `  ${k}:\n    resolution: {}\n`).join('\n')}\nsnapshots:\n\n  ignored@9.9.9: {}\n`;

const now = new Date('2026-12-30T12:00:00Z');
const published: Record<string, Record<string, string>> = {
  old: { '1.0.0': '2026-01-01T00:00:00Z', '2.0.0': '2026-12-20T00:00:00Z' },
  '@s/new': { '1.0.0': '2026-12-28T12:00:00Z' },
};
const times = (name: string): Promise<Record<string, string>> =>
  Promise.resolve(published[name] ?? {});
const check = (before: string, after: string, exceptions: Exception[] = []): Promise<string[]> =>
  tooYoung(before, after, times, exceptions, now);

describe('the lockfile waiting period', () => {
  it('T-893 AC 1: refuses a newly added version under 7 days old, and an unknown one', async () => {
    const after = lock('old@2.0.0', "'@s/new@1.0.0'", 'ghost@3.0.0');
    expect(await check(lock('old@1.0.0'), after)).toEqual([
      '@s/new@1.0.0: published 2.0 days ago, the wait is 7',
      'ghost@3.0.0: the registry gives no publish date',
    ]);
  });

  it('T-893 AC 1: versions already locked are not asked about, and an exception ends', async () => {
    const after = lock("'@s/new@1.0.0'");
    expect(await check(after, after)).toEqual([]);
    const ex = (until: string): Exception[] => [{ package: '@s/new@1.0.0', reason: 'fix', until }];
    expect(await check(lock(), after, ex('2026-12-30'))).toEqual([]);
    expect(await check(lock(), after, ex('2026-12-29'))).toHaveLength(1);
  });

  it('T-893 AC 1: only a package name becomes part of the registry address', () => {
    expect(registryUrl('@s/new')).toBe('https://registry.npmjs.org/%40s%2fnew');
    for (const bad of ['..', 'a?x=1', 'a#b', '@s/../x'])
      expect(() => registryUrl(bad), bad).toThrow('not a package name');
  });

  it('T-893 AC 1: it reads the real lockfile, CI runs it and Dependabot still waits 7 days', () => {
    expect(lockedVersions(read('pnpm-lock.yaml')).size).toBeGreaterThan(500);
    expect(read('.github/workflows/ci.yml')).toContain('tools/ci/lockfile-age.ts "$BASE"');
    expect(read('.github/dependabot.yml').match(/default-days: 7/gu)).toHaveLength(2);
  });
});

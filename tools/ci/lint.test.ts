import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lintTargets } from './lint.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('split lint targets', () => {
  it('lints each workspace once and everything else in a final run', () => {
    const t = lintTargets(ROOT);
    expect(t).toContainEqual(['apps/api']);
    expect(t).toContainEqual(['packages/core']);
    expect(t.at(-1)).toEqual([
      '.',
      '--ignore-pattern',
      'apps/**',
      '--ignore-pattern',
      'packages/**',
    ]);
    const dirs = t.slice(0, -1).map((x) => x[0]);
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});

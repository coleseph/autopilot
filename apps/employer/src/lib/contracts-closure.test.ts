import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * T-965 D11: the employer app imports only `@autopilot/contracts/employer` (the boundary rule), and
 * that module in turn reaches no candidate contract. This walks its relative imports.
 */
const SRC = fileURLToPath(new URL('../../../../packages/contracts/src/', import.meta.url));

function closure(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
    const spec = (m[1] ?? '').replace(/\.js$/, '');
    closure(`${join(dirname(file), spec)}.ts`, seen);
  }
  return seen;
}

describe('the employer contracts entry (T-965 D11)', () => {
  it('reaches no candidate contract module', () => {
    const files = [...closure(join(SRC, 'employer.ts'))].map((f) => relative(SRC, f)).sort();
    expect(files).toEqual([
      'client-address.ts',
      'client-assertion.ts',
      'common.ts',
      'employer-affiliations.ts',
      'employer-jobs.ts',
      'employer.ts',
      'route.ts',
      'workos.ts',
    ]);
  });
});

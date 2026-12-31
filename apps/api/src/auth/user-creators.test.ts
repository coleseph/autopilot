/**
 * T-991 (plan review): every place that makes a user row is listed here, so a second caller of
 * `insertUser` cannot open a way around the invitation gate without someone saying so.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CREATES = /\binsertUser\(|\.insert\(users\)|INSERT\s+INTO\s+"?users"?\b/i;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory())
      return ['node_modules', 'dist', '__tests__', 'bench', 'testing'].includes(e.name)
        ? []
        : sources(path);
    return /\.tsx?$/.test(e.name) && !/\.(test|fixtures)\.tsx?$/.test(e.name) ? [path] : [];
  });
}

describe('who can create a user (T-991)', () => {
  it('is only the gated identity store', () => {
    const found = ['apps', 'packages']
      .flatMap((top) => readdirSync(join(ROOT, top)).map((pkg) => join(ROOT, top, pkg, 'src')))
      .flatMap((dir) => {
        try {
          return sources(dir);
        } catch {
          return [];
        }
      })
      .filter((file) => CREATES.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
      .sort();
    expect(found).toEqual([
      'apps/api/src/auth/db-stores.ts', // the gate
      'packages/db/src/auth-repo.ts', // insertUser itself
    ]);
  });
});

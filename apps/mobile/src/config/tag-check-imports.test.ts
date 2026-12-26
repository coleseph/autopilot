import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The release-tag check (mobile-build.yml) runs apps/mobile/scripts/release-env.ts before any
 * dependency is installed, so release.ts and variants.ts may import only relative files (T-939).
 */
describe('release tag check imports (T-915)', () => {
  it.each(['release.ts', 'variants.ts'])('%s imports no package', (file) => {
    const text = readFileSync(path.join(__dirname, file), 'utf8');
    const specs = [...text.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gmu)].map((m) => m[1] ?? '');
    expect(specs.filter((s) => !s.startsWith('.') && !s.startsWith('node:'))).toEqual([]);
  });
});

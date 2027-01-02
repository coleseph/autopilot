/** T-887: every integration test runs in exactly one shard, and the long files are kept apart. */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LONG_FILES, spread } from './even-shards.ts';

const root = new URL('../../', import.meta.url);
const long = Object.keys(LONG_FILES);
const paths = [
  ...Array.from({ length: 380 }, (_, i) => `packages/db/src/f${i}.int.test.ts`),
  ...long,
];

it('T-887: runs every file once, whatever order the files are found in', () => {
  const parts = spread(paths, 6);
  expect(parts.flat().sort()).toEqual([...paths].sort());
  expect(spread([...paths].reverse(), 6)).toEqual(parts);
  expect(spread([...paths, ...paths], 6)).toEqual(parts);
});

it('T-887: gives every shard about the same to do', () => {
  const seconds = spread(paths, 6).map((p) => p.reduce((sum, f) => sum + (LONG_FILES[f] ?? 6), 0));
  expect(Math.max(...seconds) - Math.min(...seconds)).toBeLessThanOrEqual(6);
});

it('T-887: names files that exist', () => {
  expect(long.filter((f) => !existsSync(new URL(f, root)))).toEqual([]);
});

it('T-887: runs as many integration shards as it counts on', () => {
  const ci = readFileSync(new URL('.github/workflows/ci.yml', root), 'utf8');
  const job = ci.slice(ci.indexOf('\n  integration:'), ci.indexOf('\n  coverage:'));
  const jobs = /shard: \[([\d, ]+)\]/u.exec(job)?.[1]?.split(',').length;
  expect(job).toContain(`--shard="\${SHARD}/${jobs ?? 0}"`);
});

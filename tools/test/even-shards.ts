/**
 * `--shard` by time instead of by chance (T-887). Vitest sorts the files by a hash of their path and cuts
 * that list into parts of equal length. Nine files take a quarter of the integration run, and where the
 * hash puts two or three of them together that shard ran into the limit of its job while others took half.
 *
 * Here each long file goes to the shard with the least to do, and then the others do. Every shard works
 * this out by itself from the same list of files, so the result may depend on nothing else.
 */
import { createHash } from 'node:crypto';
import { relative, sep } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** Seconds on a runner (measured 2027-01-02). List a file here when it passes 30. */
export const LONG_FILES: Readonly<Record<string, number>> = {
  'apps/workers/src/processing/throughput.int.test.ts': 170,
  'apps/workers/src/discovery/list-first-sim.int.test.ts': 165,
  'tools/crawl-sim/rehearsal.int.test.ts': 106,
  'apps/workers/src/discovery/lanes-sim.int.test.ts': 102,
  'apps/workers/src/discovery/write-changed.int.test.ts': 74,
  'apps/workers/src/discovery/pause.int.test.ts': 71,
  'apps/workers/src/main.int.test.ts': 42,
  'apps/api/src/main.int.test.ts': 41,
  'apps/workers/src/draft/recovery.int.test.ts': 37,
};
/** Any other file, with its imports. */
const SHORT = 6;

const hash = (path: string): string => createHash('sha1').update(path).digest('hex');

/** The paths of each shard. */
export function spread(paths: readonly string[], shards: number): string[][] {
  const parts = Array.from({ length: shards }, () => ({ seconds: 0, paths: [] as string[] }));
  const seconds = (p: string): number => LONG_FILES[p] ?? SHORT;
  // A file that two projects run is one path, and stays in one shard.
  const order = [...new Set(paths)]
    .map((path) => ({ path, key: hash(path) }))
    .sort((a, b) => seconds(b.path) - seconds(a.path) || (a.key < b.key ? -1 : 1));
  for (const { path } of order) {
    const least = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.paths.push(path);
    least.seconds += seconds(path);
  }
  return parts.map((p) => p.paths);
}

export class EvenShards extends BaseSequencer {
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    const pathOf = (f: TestSpecification): string =>
      relative(root, f.moduleId).split(sep).join('/');
    // A run without a long file, such as the unit tests, is split the way Vitest does it.
    if (shard === undefined || !files.some((f) => pathOf(f) in LONG_FILES))
      return super.shard(files);
    const mine = new Set(spread(files.map(pathOf), shard.count)[shard.index - 1]);
    return Promise.resolve(files.filter((f) => mine.has(pathOf(f))));
  }
}

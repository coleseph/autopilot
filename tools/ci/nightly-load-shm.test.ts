/**
 * A parallel index build puts its working memory in shared memory (/dev/shm), which Docker caps at
 * 64 MB. The nightly recall benchmark builds its index with maintenance_work_mem, so the database
 * service it runs against needs a /dev/shm at least that large (nightly-load run 52966583993).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

describe('nightly load database shared memory', () => {
  it("holds the recall benchmark's index build", () => {
    const bench = read('packages/db/src/match-recall.bench.int.test.ts');
    const workflow = read('.github/workflows/nightly-load.yml');
    // The `load` job only: the benchmark runs there, not in the crawl rehearsal.
    const load = workflow.slice(
      workflow.indexOf('\n  load:\n'),
      workflow.indexOf('\n  rehearsal:\n'),
    );
    expect(load).toContain('match-recall.bench.int.test.ts');

    const needed = Number(/maintenance_work_mem = '(\d+)GB'/u.exec(bench)?.[1]);
    const shm = Number(/--shm-size[= ](\d+)g\b/u.exec(load)?.[1] ?? 0);
    expect(needed).toBeGreaterThan(0);
    expect(shm).toBeGreaterThan(needed);
  });
});

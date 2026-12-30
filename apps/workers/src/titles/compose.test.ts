/** T-989: the job the real general composition offers reaches the title import. */
import { LocalKms } from '@autopilot/crypto';
import { describe, expect, it, vi } from 'vitest';
import { stagingEnv } from '../runtime/__fixtures__/env.js';
import { composeWorker } from '../runtime/compose-process.js';
import { workerScheduledJobs } from '../runtime/compose.js';
import { loadWorkerConfig } from '../runtime/config.js';

const imports = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<object>>(() => Promise.resolve({})),
);
vi.mock('../../../../packages/db/src/seed/titles/import.js', () => ({
  importTitleCatalog: imports,
}));

describe('the composed title job', () => {
  it('T-989 AC 3: running the general service job loads the curated list once', async () => {
    const composed = composeWorker(loadWorkerConfig(stagingEnv('general')), {
      s3: { send: () => Promise.reject(new Error('no network in unit tests')) },
      kms: new LocalKms(),
    });
    try {
      await workerScheduledJobs(composed.build('general'))['titles.seed_catalog']?.run(
        new AbortController().signal,
      );
      // No second argument: the curated list only, never an O*NET directory.
      expect(imports.mock.calls.map((c) => c.length)).toEqual([1]);
    } finally {
      await composed.close();
    }
  });
});

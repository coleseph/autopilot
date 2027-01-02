/**
 * T-971: with SOURCE_FINDERS=1 and the crawl store configured, the general role schedules the
 * homepage and posting-link finders and the checker; the index finder needs SOURCE_FINDER_INDEX=1 too. Own file: DBOS registers each workflow name once per process.
 */
import { LocalKms } from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed } from '../workflows/roles.js';
import { devEnv } from './__fixtures__/env.js';
import { workerScheduledJobs } from './compose.js';
import { composeWorker } from './compose-process.js';
import { SOURCE_FINDER_JOBS } from '../source-finder/jobs.js';
import { loadWorkerConfig } from './config.js';
import { roleJobs } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };

const INDEX = 'source_finder.common_crawl';

/** Once per file: DBOS registers each workflow name once per process. */
async function jobsWith(extra: Record<string, string>) {
  const env = {
    ...devEnv('general'),
    CRAWL_KV_URL: 'redis://127.0.0.1:1',
    CRAWL_KV_KEY_SECRET: 'k'.repeat(32),
    WEB_ORIGIN: 'https://app.example.test',
    SOURCE_FINDERS: '1',
    ...extra,
  };
  const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
  restrictWorkflowRegistration((name) => workflowAllowed('general', name));
  try {
    const jobs = Object.keys(roleJobs('general', workerScheduledJobs(composed.build('general'))));
    return { jobs, disabled: [...composed.disabled] };
  } finally {
    restrictWorkflowRegistration(null);
    await composed.close();
  }
}

describe('source finder composition (T-971)', () => {
  it('SOURCE_FINDERS=1 registers the finder jobs on the crawl runtime, and the index finder stays off without its own switch (T-971)', async () => {
    const others = SOURCE_FINDER_JOBS.filter((j) => j !== INDEX);
    const without = await jobsWith({});
    expect(without.jobs).toEqual(expect.arrayContaining(others));
    expect(without.jobs).not.toContain(INDEX);
    expect(without.disabled.filter((j) => j.startsWith('source_finder.'))).toEqual([INDEX]);
  });
});

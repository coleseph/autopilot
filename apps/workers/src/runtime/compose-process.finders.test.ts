/**
 * T-971: with SOURCE_FINDERS=1 and the crawl store configured, the general role schedules the three
 * source finders. Own file: DBOS registers each workflow name once per process.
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

describe('source finder composition (T-971)', () => {
  it('SOURCE_FINDERS=1 registers the three finder jobs on the crawl runtime (T-971)', async () => {
    const env = {
      ...devEnv('general'),
      CRAWL_KV_URL: 'redis://127.0.0.1:1',
      CRAWL_KV_KEY_SECRET: 'k'.repeat(32),
      WEB_ORIGIN: 'https://app.example.test',
      SOURCE_FINDERS: '1',
    };
    const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
    restrictWorkflowRegistration((name) => workflowAllowed('general', name));
    try {
      const jobs = Object.keys(roleJobs('general', workerScheduledJobs(composed.build('general'))));
      expect(jobs).toEqual(expect.arrayContaining([...SOURCE_FINDER_JOBS]));
      for (const job of SOURCE_FINDER_JOBS) expect(composed.disabled).not.toContain(job);
    } finally {
      restrictWorkflowRegistration(null);
      await composed.close();
    }
  });
});

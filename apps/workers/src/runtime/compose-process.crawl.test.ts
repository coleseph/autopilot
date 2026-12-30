/**
 * T-703 part 2b: with the crawl store configured, the general role schedules board crawling and the
 * board health pass on the shared budget. Own file: DBOS registers each workflow name once per
 * process.
 */
import { LocalKms } from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed } from '../workflows/roles.js';
import { devEnv } from './__fixtures__/env.js';
import { workerScheduledJobs } from './compose.js';
import { composeWorker } from './compose-process.js';
import { loadWorkerConfig } from './config.js';
import { roleJobs } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };

describe('crawl store composition (T-703 part 2b)', () => {
  it('a dev worker with a local crawl store schedules board crawling, and closes the store', async () => {
    const env = {
      ...devEnv('general'),
      // Nothing listens on port 1: the store fails closed, and building must not wait on it.
      CRAWL_KV_URL: 'redis://127.0.0.1:1',
      CRAWL_KV_KEY_SECRET: 'k'.repeat(32),
      WEB_ORIGIN: 'https://app.example.test',
    };
    const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
    restrictWorkflowRegistration((name) => workflowAllowed('general', name));
    try {
      const wiring = composed.build('general');
      const jobs = Object.keys(roleJobs('general', workerScheduledJobs(wiring)));
      expect(jobs).toEqual(expect.arrayContaining(['discovery.registry_health']));
      expect(jobs).not.toContain('discovery.crawl');
      expect(composed.disabled).not.toContain('discovery.registry_health');
      expect(composed.fallbacks).toContain('local-crawl-store');
      // The runtime carries the shared budget, so N tasks share one per-host limit.
      expect(wiring.discovery?.runtime.shared).toBeDefined();
    } finally {
      restrictWorkflowRegistration(null);
      await composed.close();
    }
  });
});

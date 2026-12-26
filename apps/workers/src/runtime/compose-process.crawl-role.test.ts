/**
 * T-950 part 3: the crawl role composes the lane loops and nothing else. Own file: DBOS registers
 * each workflow name once per process, and this role registers none.
 */
import { LocalKms } from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed } from '../workflows/roles.js';
import { devEnv } from './__fixtures__/env.js';
import { workerOutboxHandlers, workerScheduledJobs } from './compose.js';
import { composeWorker } from './compose-process.js';
import { loadWorkerConfig } from './config.js';
import { roleHandlers, roleJobs } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };

describe('T-950 crawl role composition', () => {
  it('on the fixture network wires the lane loops, no topic and no scheduled job', async () => {
    const env = { ...devEnv('crawl'), FIXTURE_NETWORK_ORIGIN: 'http://127.0.0.1:4100' };
    const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
    restrictWorkflowRegistration((name) => workflowAllowed('crawl', name));
    try {
      const wiring = composed.build('crawl');
      expect(wiring.crawl).toBeDefined();
      expect(Object.keys(roleHandlers('crawl', workerOutboxHandlers(wiring)))).toEqual([]);
      expect(Object.keys(roleJobs('crawl', workerScheduledJobs(wiring)))).toEqual([]);
      expect(composed.fallbacks).toContain('fixture-discovery');
    } finally {
      restrictWorkflowRegistration(null);
      await composed.close();
    }
  });

  it('in dev without a crawl store or fixture network idles and says what is off', async () => {
    const composed = composeWorker(loadWorkerConfig(devEnv('crawl')), {
      s3: noS3,
      kms: new LocalKms(),
    });
    restrictWorkflowRegistration((name) => workflowAllowed('crawl', name));
    try {
      const wiring = composed.build('crawl');
      expect(wiring.crawl).toBeUndefined();
      expect(composed.disabled).toContain('crawl.lanes');
    } finally {
      restrictWorkflowRegistration(null);
      await composed.close();
    }
  });
});

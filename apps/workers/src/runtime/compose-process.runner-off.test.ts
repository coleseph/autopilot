/**
 * T-759: where the cloud runner's lane is not deployed its launcher settings are unset, and the
 * general worker must leave `workflow.submit` alone by name, not with a missing handler nobody
 * knows about. One build per file: workflows register globally.
 */
import type { OutboxTopic } from '@autopilot/contracts';
import { LocalKms } from '@autopilot/crypto';
import { afterAll, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed } from '../workflows/roles.js';
import { stagingEnv } from './__fixtures__/env.js';
import { workerOutboxHandlers } from './compose.js';
import { composeWorker } from './compose-process.js';
import { loadWorkerConfig, WORKER_GROUPS } from './config.js';
import { roleHandlers } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };
const env = Object.fromEntries(
  Object.entries(stagingEnv('general')).filter(
    ([k]) => !WORKER_GROUPS.autoRunner.some((n) => n === k),
  ),
);
const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
afterAll(() => composed.close());

it('T-759: without the runner launcher, workflow.submit is disabled by name and no row of it is claimed', () => {
  restrictWorkflowRegistration((name) => workflowAllowed('general', name));
  try {
    const handlers = roleHandlers('general', workerOutboxHandlers(composed.build('general')));
    expect(Object.keys(handlers) as OutboxTopic[]).not.toContain('workflow.submit');
    expect(composed.disabled).toContain('workflow.submit');
  } finally {
    restrictWorkflowRegistration(null);
  }
});

/** T-701 part 1b: the dev worker composition names every stand-in it uses (own file: DBOS
 * registers each workflow name once per process). */
import type { OutboxTopic } from '@autopilot/contracts';
import { LocalKms } from '@autopilot/crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed, type WorkerRole } from '../workflows/roles.js';
import { devEnv } from './__fixtures__/env.js';
import { workerOutboxHandlers, workerScheduledJobs } from './compose.js';
import { composeWorker, type ComposedWorker } from './compose-process.js';
import { loadWorkerConfig } from './config.js';
import { roleHandlers, roleJobs } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };
const opened: ComposedWorker[] = [];

function build(env: Record<string, string>, role: WorkerRole) {
  const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
  opened.push(composed);
  restrictWorkflowRegistration((name) => workflowAllowed(role, name));
  try {
    const wiring = composed.build(role);
    return {
      composed,
      topics: Object.keys(roleHandlers(role, workerOutboxHandlers(wiring))) as OutboxTopic[],
      jobs: Object.keys(roleJobs(role, workerScheduledJobs(wiring))),
    };
  } finally {
    restrictWorkflowRegistration(null);
  }
}

afterAll(async () => {
  await Promise.all(opened.map((c) => c.close()));
});

describe('dev worker composition', () => {
  it('names each stand-in it uses', () => {
    const general = build(devEnv('general'), 'general');
    expect(general.composed.fallbacks).toEqual([
      'replay-llm',
      'memory-notify-senders',
      'local-kms',
      'ephemeral-contact-key',
    ]);
    expect(general.topics).toContain('notify.needs_you');
    const privacy = build(devEnv('privacy'), 'privacy');
    expect(privacy.composed.fallbacks).toEqual([
      'local-kms',
      'memory-privacy-stores',
      'no-breakglass-review',
      'no-stripe-hook',
      'no-workos-hook',
    ]);
  });

  it('refuses a build for another role than the config names', () => {
    const composed = composeWorker(loadWorkerConfig(devEnv('general')));
    opened.push(composed);
    expect(() => composed.build('privacy')).toThrow('role does not match the config');
  });
});

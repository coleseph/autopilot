/**
 * T-703 part 2 with T-717: with the notify group unset there is no events queue, so the bounce
 * poller cannot run. The scheduler must hear it is off on purpose (scheduler.disabled), not find
 * an unwired job (scheduler.stale, alarmed). One build per file: workflows register globally.
 */
import { LocalKms } from '@autopilot/crypto';
import { afterAll, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../../workflows/define.js';
import { workflowAllowed } from '../../workflows/roles.js';
import { stagingEnv } from './env.js';
import { workerScheduledJobs } from '../compose.js';
import { composeWorker } from '../compose-process.js';
import { loadWorkerConfig, WORKER_GROUPS } from '../config.js';
import { roleJobs } from '../start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };

/** The staging env with every notify variable removed, then `extra` applied. */
export function notifyOffEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(stagingEnv('general')).filter(
      ([k]) => !WORKER_GROUPS.notify.some((n) => n === k),
    ),
  );
  return { ...env, ...extra };
}

export function notifyOffSuite(label: string, env: Record<string, string>): void {
  const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
  afterAll(() => composed.close());
  it(`${label}: notify.ses_events is disabled by name, not left unwired`, () => {
    restrictWorkflowRegistration((name) => workflowAllowed('general', name));
    try {
      const jobs = Object.keys(roleJobs('general', workerScheduledJobs(composed.build('general'))));
      expect(jobs).not.toContain('notify.ses_events');
      expect(composed.disabled).toContain('notify.ses_events');
    } finally {
      restrictWorkflowRegistration(null);
    }
  });
}

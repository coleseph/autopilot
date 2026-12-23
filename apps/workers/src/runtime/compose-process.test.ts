/**
 * T-701 part 1b: the real worker composition, both roles, every integration configured. Pins AC 2
 * against what production builds (runtime.test.ts pins it against a synthetic wiring), and that
 * staging never gets a dev stand-in.
 */
import { OUTBOX_TOPICS, type OutboxTopic } from '@autopilot/contracts';
import { LocalKms } from '@autopilot/crypto';
import { redactFields } from '@autopilot/observability';
import { afterAll, describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed, type WorkerRole } from '../workflows/roles.js';
import { stagingEnv } from './__fixtures__/env.js';
import { UNCONSUMED_TOPICS, workerOutboxHandlers, workerScheduledJobs } from './compose.js';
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

describe('worker composition (T-701 AC 2)', () => {
  const general = build(stagingEnv('general'), 'general');
  const privacy = build(stagingEnv('privacy'), 'privacy');

  it('every outbox topic has a handler in exactly one role, or an owner item', () => {
    for (const topic of OUTBOX_TOPICS) {
      const roles = [general, privacy].filter((r) => r.topics.includes(topic)).length;
      const unconsumed = UNCONSUMED_TOPICS[topic] !== undefined;
      // Notifications have no production sender until T-717 (logged at boot).
      const later = topic.startsWith('notify.');
      expect(roles, topic).toBe(unconsumed || later ? 0 : 1);
    }
  });

  it('each role runs its scheduled jobs; board crawling waits for the crawl budget store', () => {
    expect([...general.jobs].sort()).toEqual([
      'billing.meter_report',
      'billing.reconcile',
      'discovery.closed_job_sweep',
      'discovery.dedupe',
      'discovery.embed_jobs',
      'discovery.enrich',
      'inbox.gmail_poll',
    ]);
    expect(privacy.jobs.sort()).toEqual([
      'privacy.ai_optout_check',
      'privacy.audio_sweep',
      'privacy.breakglass_review',
      'privacy.deletion_scheduler',
      'privacy.files_sweep',
      'privacy.retention_purge',
    ]);
  });

  it('staging uses no stand-in; resume import and board crawling are left off', () => {
    expect(general.composed.fallbacks).toEqual([]);
    expect(privacy.composed.fallbacks).toEqual([]);
    expect(general.composed.disabled).toEqual([
      'discovery.crawl',
      'discovery.registry_health',
      'notify.*',
      'workflow.resume_import',
    ]);
    expect(privacy.composed.disabled).toEqual([]);
  });

  it('every disabled tag survives the log redactor, so the boot warning names it', () => {
    const tags = [...general.composed.disabled, ...privacy.composed.disabled];
    for (const component of tags) expect(redactFields({ component }).component).toBe(component);
  });
});

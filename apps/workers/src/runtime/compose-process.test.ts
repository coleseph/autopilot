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
import {
  OUTBOX_DEAD_POLICY,
  UNCONSUMED_TOPICS,
  workerOutboxDeadHooks,
  workerOutboxHandlers,
  workerScheduledJobs,
} from './compose.js';
import { composeWorker, type ComposedWorker } from './compose-process.js';
import { loadWorkerConfig, WORKER_GROUPS, workerGroupEnabled } from './config.js';
import { SOURCE_FINDER_JOBS } from '../source-finder/jobs.js';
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
      deadHooks: Object.keys(workerOutboxDeadHooks(wiring)),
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
  const gmail = build(stagingEnv('gmail'), 'gmail');

  it('every outbox topic has a handler in exactly one role, or an owner item', () => {
    for (const topic of OUTBOX_TOPICS) {
      const roles = [general, privacy, gmail].filter((r) => r.topics.includes(topic)).length;
      const unconsumed = UNCONSUMED_TOPICS[topic] !== undefined;
      expect(roles, topic).toBe(unconsumed ? 0 : 1);
    }
  });

  it('every outbox topic chooses what its dead rows do, and each raise_needs_you topic has its hook (T-810)', () => {
    expect(Object.keys(OUTBOX_DEAD_POLICY).sort()).toEqual([...OUTBOX_TOPICS].sort());
    const raising = OUTBOX_TOPICS.filter((t) => OUTBOX_DEAD_POLICY[t] === 'raise_needs_you');
    expect(raising).toEqual(['workflow.draft']);
    // The hook lives in the role that drains the topic, beside its handler.
    expect(general.deadHooks).toEqual(raising);
    for (const t of raising) expect(general.topics).toContain(t);
    expect(privacy.deadHooks).toEqual([]);
    expect(gmail.deadHooks).toEqual([]);
  });

  it('batch enrichment is disabled by name while ENRICH_BATCH is off, never left unwired (T-713)', () => {
    expect(general.composed.disabled).toContain('discovery.enrich_batch');
    expect(general.jobs).not.toContain('discovery.enrich_batch');
  });

  it('T-759: the submit workflow runs where the runner launcher is configured', () => {
    expect(general.topics).toContain('workflow.submit');
    expect(general.composed.disabled).not.toContain('workflow.submit');
  });

  it('the source finders are disabled by name while SOURCE_FINDERS is off, never left unwired (T-971)', () => {
    for (const job of SOURCE_FINDER_JOBS) {
      expect(general.composed.disabled).toContain(job);
      expect(general.jobs).not.toContain(job);
    }
  });

  it('each role runs its scheduled jobs; board crawling waits for the crawl budget store', () => {
    expect([...general.jobs].sort()).toEqual([
      'applications.drafted_recovery',
      'audit.export',
      'audit.export_reconcile',
      'billing.meter_report',
      'billing.reconcile',
      'crawl.measures',
      'discovery.archive_jobs',
      'discovery.closed_job_sweep',
      'discovery.dedupe',
      'discovery.embed_jobs',
      'discovery.enrich',
      'discovery.rules',
      'discovery.scam_score',
      'events.offer_sweep',
      'intents.seed_catalog',
      'job_search.reconcile',
      'match.fanout',
      'notify.ses_events',
      'ops.metrics_snapshot',
      'saved_search.match',
      'saved_search.notify',
      'send.extension_sweep',
      'send.fill_health',
      'send.route_health',
      'terms.watch',
      'titles.seed_catalog',
      'visibility.card_stats',
      'visibility.expire',
    ]);
    expect(privacy.jobs.sort()).toEqual([
      'privacy.ai_optout_check',
      'privacy.audio_sweep',
      'privacy.breakglass_review',
      'privacy.deletion_scheduler',
      'privacy.files_sweep',
      'privacy.guest_sweep',
      'privacy.retention_purge',
      'privacy.shared_copy_sweep',
    ]);
    expect(gmail.jobs).toEqual(['inbox.gmail_poll']);
  });

  it('the gmail role drains only the Gmail topics; the general role drains none of them (CO-18)', () => {
    expect([...gmail.topics].sort()).toEqual(['gmail.disconnect', 'gmail.sync', 'gmail.undo']);
    expect(general.topics.filter((t) => t.startsWith('gmail.'))).toEqual([]);
    expect(gmail.composed.fallbacks).toEqual([]);
    expect(gmail.composed.disabled).toEqual([]);
  });

  it('a gmail role without the Gmail settings refuses to boot rather than idle', () => {
    const gmailKeys: readonly string[] = WORKER_GROUPS.gmail;
    const env = Object.fromEntries(
      Object.entries(stagingEnv('gmail')).filter(([k]) => !gmailKeys.includes(k)),
    );
    const composed = composeWorker(loadWorkerConfig({ ...env, ENV: 'dev', AUTOPILOT_ENV: 'dev' }), {
      kms: new LocalKms(),
    });
    opened.push(composed);
    expect(() => composed.build('gmail')).toThrow(/needs the Gmail settings/);
  });

  it('staging uses no stand-in; the resume import runs, board crawling is left off', () => {
    expect(general.composed.fallbacks).toEqual([]);
    expect(privacy.composed.fallbacks).toEqual([]);
    expect([...general.composed.disabled].sort()).toEqual([
      'discovery.enrich_batch',
      'discovery.registry_health',
      // T-971: the source finders stay off until SOURCE_FINDERS is set.
      'source_finder.check',
      'source_finder.common_crawl',
      'source_finder.homepage',
      'source_finder.posting_link',
      'source_finder.weekly_report',
    ]);
    expect(privacy.composed.disabled).toEqual([]);
  });

  it('every disabled tag survives the log redactor, so the boot warning names it', () => {
    const tags = [
      ...general.composed.disabled,
      ...privacy.composed.disabled,
      ...gmail.composed.disabled,
    ];
    for (const component of tags) expect(redactFields({ component }).component).toBe(component);
  });
});

describe('notifications when the notify group is not configured (T-717)', () => {
  it('the group is off without every variable, so the stand-in is never offered outside dev', () => {
    expect(workerGroupEnabled(loadWorkerConfig(stagingEnv('general')), 'notify')).toBe(true);
    const partial = { ...stagingEnv('general'), NOTIFY_VAPID_SECRET_ID: undefined };
    // A partly set group is refused at load, by name (the all-or-nothing rule).
    expect(() => loadWorkerConfig(partial)).toThrow(/NOTIFY_VAPID_SECRET_ID/);
    const none = Object.fromEntries(
      Object.entries(stagingEnv('general')).filter(
        ([k]) => !WORKER_GROUPS.notify.some((n) => n === k),
      ),
    );
    expect(workerGroupEnabled(loadWorkerConfig(none), 'notify')).toBe(false);
  });
});

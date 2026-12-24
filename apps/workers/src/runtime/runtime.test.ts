import { ConnectorRegistry } from '@autopilot/sources';
import { getEventListeners } from 'node:events';
import { OUTBOX_TOPICS, type OutboxTopic } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import type { GmailWorker } from '@autopilot/inbox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventDeps, NotifyDeps, QueueLike } from '../notify/index.js';
import {
  defineWorkflow,
  restrictWorkflowRegistration,
  WorkflowNotAllowedError,
  type WorkflowDefinition,
} from '../workflows/define.js';
import {
  jobAllowed,
  jobsForRole,
  PRIVACY_TOPICS,
  SCHEDULED_JOB_ROLES,
  workflowAllowed,
  WorkerRole,
  WorkerRoleError,
} from '../workflows/roles.js';
import { SCHEDULED_JOBS } from '@autopilot/contracts';
import type { ScheduledJob } from '../workflows/scheduled.js';
import {
  UNCONSUMED_TOPICS,
  workerOutboxHandlers,
  workerScheduledJobs,
  type WorkerWiring,
} from './compose.js';
import { createWake, roleHandlers, roleJobs, runDrainLoop, startWorker } from './start.js';
import { z } from 'zod';

const def = <I>(name: string): WorkflowDefinition<I> => ({
  name,
  start: () => Promise.resolve(name),
  run: () => Promise.resolve(null),
});
const data = {} as DataAccess;
const full: WorkerWiring = {
  data,
  workflows: {
    resumeImport: def('resume.import'),
    resumeImportPurge: def('resume.import_purge'),
    matchProfile: def('match.profile'),
    draft: def('application.draft'),
    prepareAnswers: def('application.prepare_answers'),
    agentRun: def('agent.run'),
    prepPack: def('coach.prep_pack'),
    ghostTimer: def('application.ghost_timer'),
    readyReminder: def('application.ready_reminder'),
    billingSync: def('billing.sync'),
    dataExport: def('privacy.export'),
    exportDownloadCleanup: def('privacy.export_download_cleanup'),
    practice: def('coach.practice'),
    filesScan: def('files.scan'),
    accountDeletion: def('account.deletion'),
  },
  retentionPurge: true,
  closedJobSweep: true,
  practiceAudio: {
    store: {
      deleteEverywhere: () => Promise.resolve(),
      deleteSttOlderThan: () => Promise.resolve(0),
    },
    organizations: { send: () => Promise.resolve({}) } as never,
  },
  filesSweep: { store: { deleteAllVersions: () => Promise.resolve() } },
  breakglassReview: {
    broker: { dueReviews: () => Promise.resolve([]), markReviewed: () => Promise.resolve() },
    source: { fetch: () => Promise.resolve({ lines: [], coveredUntil: new Date(0) }) },
    page: () => undefined,
  },
  notify: {} as NotifyDeps,
  notifyEvents: { deps: {} as EventDeps, queue: {} as QueueLike },
  gmail: {} as GmailWorker,
  discovery: {
    registry: new ConnectorRegistry([]),
    runtime: {} as NonNullable<WorkerWiring['discovery']>['runtime'],
  },
  enrich: {} as NonNullable<WorkerWiring['enrich']>,
  enrichBatch: {} as NonNullable<WorkerWiring['enrichBatch']>,
  embed: {} as NonNullable<WorkerWiring['embed']>,
  dedupe: true,
  matchFanout: { data, userLimitMicros: 1 },
  opsSnapshot: { data },
  billingJobs: {} as NonNullable<WorkerWiring['billingJobs']>,
};
const WIRED_JOBS = [
  'privacy.ai_optout_check',
  'privacy.audio_sweep',
  'privacy.breakglass_review',
  'privacy.deletion_scheduler',
  'privacy.files_sweep',
  'privacy.retention_purge',
];
const GMAIL_JOBS = ['inbox.gmail_poll'];
const GENERAL_JOBS = [
  'discovery.closed_job_sweep',
  'notify.ses_events',
  'discovery.crawl',
  'discovery.registry_health',
  'discovery.enrich',
  'discovery.enrich_batch',
  'discovery.embed_jobs',
  'discovery.dedupe',
  'match.fanout',
  'ops.metrics_snapshot',
  'billing.reconcile',
  'billing.meter_report',
];

const engine = () => ({
  configure: vi.fn(),
  launch: vi.fn(() => Promise.resolve()),
  shutdown: vi.fn(() => Promise.resolve()),
});
const ENV = { DATABASE_URL: 'postgres://x/y' };

afterEach(() => {
  restrictWorkflowRegistration(null);
});

describe('worker composition (ADR-0026)', () => {
  it('every outbox topic is handled, or listed as unconsumed with its owner', () => {
    const handled = new Set(Object.keys(workerOutboxHandlers(full)));
    for (const topic of OUTBOX_TOPICS) {
      const owner = UNCONSUMED_TOPICS[topic];
      expect(handled.has(topic) !== (owner !== undefined), topic).toBe(true);
    }
  });

  it('workflow.submit is handled only when the Auto attempt workflow is wired (T-409)', () => {
    const withAuto: WorkerWiring = {
      data,
      workflows: { ...full.workflows, autoAttempt: def('auto.attempt') },
    };
    expect(Object.keys(workerOutboxHandlers(withAuto))).toContain('workflow.submit');
    expect(Object.keys(workerOutboxHandlers(full))).not.toContain('workflow.submit');
  });

  it('prepare_answers is registered when its workflow is wired (T-408)', () => {
    expect(Object.keys(workerOutboxHandlers(full))).toContain('workflow.prepare_answers');
    expect(Object.keys(workerOutboxHandlers({ data }))).not.toContain('workflow.prepare_answers');
  });

  it('agent_run is registered when its workflow is wired, on the general role only (T-604)', () => {
    expect(Object.keys(workerOutboxHandlers(full))).toContain('workflow.agent_run');
    expect(Object.keys(workerOutboxHandlers({ data }))).not.toContain('workflow.agent_run');
    const all = workerOutboxHandlers(full);
    expect(Object.keys(roleHandlers('general', all))).toContain('workflow.agent_run');
    expect(Object.keys(roleHandlers('privacy', all))).not.toContain('workflow.agent_run');
  });

  it('each role keeps only its own topics', () => {
    const all = workerOutboxHandlers(full);
    const general = Object.keys(roleHandlers('general', all)) as OutboxTopic[];
    const privacy = Object.keys(roleHandlers('privacy', all)).sort();
    expect(privacy).toEqual([...PRIVACY_TOPICS].sort());
    for (const t of PRIVACY_TOPICS) expect(general).not.toContain(t);
    expect(general).toContain('workflow.prepare_answers');
    expect(general).toContain('workflow.prep_pack');
  });
});

describe('startWorker (ADR-0026)', () => {
  it('needs WORKER_ROLE and a database before building anything', async () => {
    const build = vi.fn(() => full);
    await expect(startWorker({ env: ENV, build, engine: engine() })).rejects.toThrow(
      WorkerRoleError,
    );
    await expect(
      startWorker({ env: { WORKER_ROLE: 'general' }, build, engine: engine() }),
    ).rejects.toThrow(/DATABASE_URL/);
    expect(build).not.toHaveBeenCalled();
  });

  it('general: own executor id, no privacy topics, privacy workflows refused', async () => {
    const e = engine();
    const w = await startWorker({
      env: { ...ENV, WORKER_ROLE: 'general' },
      build: () => full,
      engine: e,
    });
    expect(e.configure).toHaveBeenCalledWith({
      systemDatabaseUrl: 'postgres://x/y',
      executorId: 'autopilot-workers-general',
    });
    expect(w.topics).toContain('workflow.prepare_answers');
    for (const t of PRIVACY_TOPICS) expect(w.topics).not.toContain(t);
    expect(() => defineWorkflow('account.deletion', z.object({}), () => Promise.resolve())).toThrow(
      WorkflowNotAllowedError,
    );
    expect(() => defineWorkflow('privacy.export', z.object({}), () => Promise.resolve())).toThrow(
      WorkflowNotAllowedError,
    );
  });

  it('privacy: only export topics, and general workflows refused at registration', async () => {
    const e = engine();
    await expect(
      startWorker({
        env: { ...ENV, WORKER_ROLE: 'privacy' },
        build: () => {
          defineWorkflow('application.prepare_answers', z.object({}), () => Promise.resolve());
          return full;
        },
        engine: e,
      }),
    ).rejects.toThrow(WorkflowNotAllowedError);
    expect(e.launch).not.toHaveBeenCalled();
    const w = await startWorker({
      env: { ...ENV, WORKER_ROLE: 'privacy' },
      build: () => full,
      engine: e,
    });
    expect([...w.topics].sort()).toEqual([...PRIVACY_TOPICS].sort());
    expect(e.configure).toHaveBeenLastCalledWith({
      systemDatabaseUrl: 'postgres://x/y',
      executorId: 'autopilot-workers-privacy',
    });
  });

  it('in production, defining a workflow before the role guard is set fails closed', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => defineWorkflow('test.unguarded', z.object({}), () => Promise.resolve())).toThrow(
        WorkflowNotAllowedError,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('the drain loop stops on abort and idles between empty passes', async () => {
    const stop = new AbortController();
    let n = 0;
    const drainOnce = vi.fn(() => {
      n += 1;
      if (n === 3) stop.abort();
      return Promise.resolve({ delivered: n === 1 ? 1 : 0, failed: 0 });
    });
    await runDrainLoop({ drainOnce }, stop.signal, 1);
    expect(drainOnce).toHaveBeenCalledTimes(3);
  });

  it('an idle loop holds a constant abort-listener count over 1,000 passes (T-710 AC 3)', async () => {
    const stop = new AbortController();
    let n = 0;
    let peak = 0;
    const drainOnce = vi.fn(() => {
      n += 1;
      peak = Math.max(peak, getEventListeners(stop.signal, 'abort').length);
      if (n === 1000) stop.abort();
      return Promise.resolve({ delivered: 0, failed: 0 });
    });
    await runDrainLoop({ drainOnce }, stop.signal, 0);
    expect(drainOnce).toHaveBeenCalledTimes(1000);
    expect(peak).toBeLessThanOrEqual(1);
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
  });

  it('aborting during an idle pause wakes the loop at once', async () => {
    const stop = new AbortController();
    const drainOnce = vi.fn(() => Promise.resolve({ delivered: 0, failed: 0 }));
    const done = runDrainLoop({ drainOnce }, stop.signal, 60_000);
    await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    await done;
    expect(drainOnce).toHaveBeenCalledTimes(1);
  });

  it('a wake (row enqueued or slot freed) ends the idle pause at once (T-711)', async () => {
    const stop = new AbortController();
    const wake = createWake();
    let n = 0;
    const drainOnce = vi.fn(() => {
      n += 1;
      if (n === 3) stop.abort();
      return Promise.resolve({ delivered: 0, failed: 0 });
    });
    const done = runDrainLoop(
      { drainOnce, waitForWork: (ms, signal) => wake.wait(ms, signal) },
      stop.signal,
      60_000,
    );
    await new Promise((r) => setTimeout(r, 20));
    wake.notify();
    await new Promise((r) => setTimeout(r, 20));
    wake.notify();
    await done;
    expect(drainOnce).toHaveBeenCalledTimes(3);
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
  });

  it('a wake that arrives during a pass is kept: the next pause returns at once', async () => {
    const wake = createWake();
    const never = new AbortController();
    wake.notify();
    const t0 = Date.now();
    await wake.wait(60_000, never.signal);
    expect(Date.now() - t0).toBeLessThan(1000);
    // Consumed: the next wait sleeps its full time.
    const timed = await Promise.race([
      wake.wait(50, never.signal).then(() => 'slept'),
      new Promise((r) => {
        setTimeout(() => {
          r('late');
        }, 1000);
      }),
    ]);
    expect(timed).toBe('slept');
  });
});

describe('scheduled jobs run only in their role (CO-13)', () => {
  const job: ScheduledJob = { run: () => Promise.resolve() };

  const entries = Object.entries(SCHEDULED_JOB_ROLES);

  it('every privacy job is a privacy workflow name; general jobs are not', () => {
    for (const [name, role] of entries.filter(([, r]) => r === 'privacy')) {
      expect(role, name).toBe('privacy');
      expect(workflowAllowed('privacy', name), name).toBe(true);
      expect(workflowAllowed('general', name), name).toBe(false);
    }
    expect(entries.filter(([, r]) => r === 'general').map(([n]) => n)).toEqual(GENERAL_JOBS);
    for (const name of GENERAL_JOBS) expect(workflowAllowed('general', name), name).toBe(true);
    expect(entries.filter(([, r]) => r === 'gmail').map(([n]) => n)).toEqual(GMAIL_JOBS);
    for (const name of GMAIL_JOBS) expect(workflowAllowed('gmail', name), name).toBe(true);
  });

  it('each role refuses the other role’s jobs at boot', () => {
    for (const [name, role] of entries) {
      for (const other of WorkerRole.options.filter((r) => r !== role)) {
        expect(jobAllowed(other, name), name).toBe(false);
        expect(() => jobsForRole(other, { [name]: job })).toThrow(WorkerRoleError);
      }
      expect(jobsForRole(role, { [name]: job })).toEqual({ [name]: job });
    }
    expect(jobsForRole('general', {})).toEqual({});
  });

  it('a job name not in the register is refused by both roles (default deny)', () => {
    for (const role of WorkerRole.options) {
      expect(jobAllowed(role, 'privacy.unlisted')).toBe(false);
      expect(jobAllowed(role, 'toString')).toBe(false);
      expect(() => jobsForRole(role, { 'privacy.unlisted': job })).toThrow(WorkerRoleError);
    }
  });

  it('the abandoned upload sweep runs hourly (T-716)', () => {
    expect(workerScheduledJobs(full)['privacy.files_sweep']).toBeDefined();
    expect(SCHEDULED_JOBS['privacy.files_sweep'].everyMs).toBe(60 * 60_000);
  });

  it('batch enrichment is scheduled every 15 minutes, only when wired (T-713 part 3b)', () => {
    expect(SCHEDULED_JOBS['discovery.enrich_batch'].everyMs).toBe(15 * 60_000);
    expect(Object.keys(workerScheduledJobs({ data }))).not.toContain('discovery.enrich_batch');
    const gateway = {
      run: vi.fn(),
      submitBatch: vi.fn(),
      collectBatch: vi.fn(),
      cancelBatch: vi.fn(),
    };
    const on: WorkerWiring = { data, enrichBatch: { data, gateway } };
    expect(Object.keys(workerScheduledJobs(on))).toContain('discovery.enrich_batch');
  });

  it('the audio sweeper runs every 15 minutes and the opt-out check daily (CO-14)', () => {
    const jobs = workerScheduledJobs(full);
    expect(jobs['privacy.audio_sweep']).toBeDefined();
    expect(SCHEDULED_JOBS['privacy.audio_sweep'].everyMs).toBe(15 * 60_000);
    expect(SCHEDULED_JOBS['privacy.ai_optout_check'].everyMs).toBe(24 * 60 * 60_000);
    const withoutAudio: WorkerWiring = { data, retentionPurge: true };
    expect(Object.keys(workerScheduledJobs(withoutAudio))).toEqual(['privacy.retention_purge']);
  });

  it('scheduled jobs are wired only when their deps are given', () => {
    expect(Object.keys(workerScheduledJobs(full)).sort()).toEqual(
      [...WIRED_JOBS, ...GENERAL_JOBS, ...GMAIL_JOBS].sort(),
    );
    expect(workerScheduledJobs({ data })).toEqual({});
    expect(Object.keys(roleJobs('general', workerScheduledJobs(full)))).toEqual(GENERAL_JOBS);
  });

  it('startWorker: each role runs only its own jobs when the composition offers all', async () => {
    const general = await startWorker({
      env: { ...ENV, WORKER_ROLE: 'general' },
      build: () => full,
      engine: engine(),
    });
    expect([...general.jobs]).toEqual(GENERAL_JOBS);
    const privacy = await startWorker({
      env: { ...ENV, WORKER_ROLE: 'privacy' },
      build: () => full,
      engine: engine(),
    });
    expect([...privacy.jobs].sort()).toEqual(WIRED_JOBS);
    const gmail = await startWorker({
      env: { ...ENV, WORKER_ROLE: 'gmail' },
      build: () => full,
      engine: engine(),
    });
    expect([...gmail.jobs]).toEqual(GMAIL_JOBS);
  });
});

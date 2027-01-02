import { boardConnectors, ConnectorRegistry } from '@autopilot/sources';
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
import type { SlotStore } from './slots.js';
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
    introAnswer: def('coach.intro_answer'),
    ghostTimer: def('application.ghost_timer'),
    readyReminder: def('application.ready_reminder'),
    billingSync: def('billing.sync'),
    dataExport: def('privacy.export'),
    exportDownloadCleanup: def('privacy.export_download_cleanup'),
    practice: def('coach.practice'),
    filesScan: def('files.scan'),
    accountDeletion: def('account.deletion'),
    experienceNoteRead: def('experience.note_read'),
    experienceNotePurge: def('experience.note_purge'),
    inAppDelivery: def('in_app.deliver'),
    autoAttempt: def('auto.attempt'),
  },
  retentionPurge: true,
  closedJobSweep: true,
  draftedRecovery: true,
  cardStats: true,
  savedSearchMatch: true,
  visibilityExpire: true,
  eventOfferSweep: true,
  jobArchive: true,
  intentSeed: true,
  titleSeed: { load: () => Promise.resolve({ families: 0, seniorityLevels: 0, titles: 0 }) },
  termsWatch: {
    fetcher: () => Promise.reject(new Error('unused')),
    log: { info: vi.fn(), warn: vi.fn() },
  },
  practiceAudio: {
    store: {
      deleteEverywhere: () => Promise.resolve(),
      deleteSttOlderThan: () => Promise.resolve(0),
    },
    organizations: { send: () => Promise.resolve({}) } as never,
  },
  sourceFinders: {
    fetcher: () => Promise.reject(new Error('unused')),
    registry: boardConnectors(),
    log: { info: vi.fn(), warn: vi.fn() },
    index: true,
  },
  guestFiles: { erase: () => Promise.resolve(0), eraseAll: () => Promise.resolve(0) },
  sharedFiles: { erase: () => Promise.resolve(0) },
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
  crawlMeasures: { data },
  routeHealth: { data, log: {} as NonNullable<WorkerWiring['routeHealth']>['log'] },
  extensionSweep: { data, log: {} as NonNullable<WorkerWiring['extensionSweep']>['log'] },
  fillHealth: { data, log: {} as NonNullable<WorkerWiring['fillHealth']>['log'] },
  auditExport: {
    data,
    sink: { put: () => Promise.resolve() },
    log: { info: () => undefined, warn: () => undefined },
  },
  billingJobs: {} as NonNullable<WorkerWiring['billingJobs']>,
};
const WIRED_JOBS = [
  'privacy.ai_optout_check',
  'privacy.audio_sweep',
  'privacy.breakglass_review',
  'privacy.deletion_scheduler',
  'privacy.files_sweep',
  'privacy.guest_sweep',
  'privacy.retention_purge',
  'privacy.shared_copy_sweep',
];
const GMAIL_JOBS = ['inbox.gmail_poll'];
const GENERAL_JOBS = [
  'discovery.closed_job_sweep',
  'discovery.archive_jobs',
  'applications.drafted_recovery',
  'notify.ses_events',
  'intents.seed_catalog',
  'titles.seed_catalog',
  'terms.watch',
  'saved_search.match',
  'saved_search.notify',
  'visibility.card_stats',
  'visibility.expire',
  'events.offer_sweep',
  'discovery.registry_health',
  'source_finder.common_crawl',
  'source_finder.homepage',
  'source_finder.posting_link',
  'source_finder.check',
  'source_finder.weekly_report',
  'discovery.rules',
  'discovery.enrich',
  'discovery.enrich_batch',
  'discovery.embed_jobs',
  'discovery.dedupe',
  'discovery.scam_score',
  'job_search.reconcile',
  'match.fanout',
  'crawl.measures',
  'ops.metrics_snapshot',
  'send.route_health',
  'send.extension_sweep',
  'send.fill_health',
  'audit.export',
  'audit.export_reconcile',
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

  it('workflow.submit is handled only when the Auto attempt workflow is wired (T-409, T-759)', () => {
    const rest = { ...full.workflows };
    delete rest.autoAttempt;
    const withoutAuto: WorkerWiring = { data, workflows: rest };
    expect(Object.keys(workerOutboxHandlers(full))).toContain('workflow.submit');
    expect(Object.keys(workerOutboxHandlers(withoutAuto))).not.toContain('workflow.submit');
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
    expect(general).toContain('workflow.intro_answer');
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

  describe('worker slots (T-702)', () => {
    const lease = { role: 'general', slot: 2, leaseId: 'lease-2' };
    const slotStore = (over: Partial<SlotStore> = {}): SlotStore & { calls: string[] } => {
      const calls: string[] = [];
      return {
        calls,
        acquire: () => Promise.resolve(lease),
        renew: () => Promise.resolve(true),
        release: () => {
          calls.push('release');
          return Promise.resolve(true);
        },
        claimOrphan: () => Promise.resolve(undefined),
        finishSweep: () => Promise.resolve(true),
        ...over,
      };
    };

    it('runs DBOS under the slot executor id and gives the slot back only after the engine stops', async () => {
      const store = slotStore();
      const e = engine();
      e.shutdown.mockImplementation(() => {
        store.calls.push('engine-shutdown');
        return Promise.resolve();
      });
      const w = await startWorker({
        env: { ...ENV, WORKER_ROLE: 'general', WORKER_MAX_SLOTS: '4' },
        build: () => full,
        engine: e,
        slots: { store, sweepEveryMs: 3_600_000 },
      });
      expect(e.configure).toHaveBeenCalledWith({
        systemDatabaseUrl: 'postgres://x/y',
        executorId: 'autopilot-workers-general-2',
      });
      await w.stop();
      expect(store.calls).toEqual(['engine-shutdown', 'release']);
    });

    it('slot 0 keeps the role-wide executor id, so workflows already pending under it are recovered', async () => {
      const e = engine();
      const w = await startWorker({
        env: { ...ENV, WORKER_ROLE: 'privacy', WORKER_MAX_SLOTS: '2' },
        build: () => full,
        engine: e,
        slots: {
          store: slotStore({ acquire: () => Promise.resolve({ ...lease, slot: 0 }) }),
          sweepEveryMs: 3_600_000,
        },
      });
      expect(e.configure).toHaveBeenLastCalledWith(
        expect.objectContaining({ executorId: 'autopilot-workers-privacy' }),
      );
      await w.stop();
    });

    it.each(WorkerRole.options)(
      'role %s runs under its own executor id per slot, never under another role id (CO-18)',
      async (role) => {
        for (const slot of [0, 1]) {
          const e = engine();
          const w = await startWorker({
            env: { ...ENV, WORKER_ROLE: role, WORKER_MAX_SLOTS: '2' },
            build: () => full,
            engine: e,
            slots: {
              store: slotStore({ acquire: () => Promise.resolve({ ...lease, slot }) }),
              sweepEveryMs: 3_600_000,
            },
          });
          const id = `autopilot-workers-${role}`;
          expect(e.configure).toHaveBeenLastCalledWith(
            expect.objectContaining({ executorId: slot === 0 ? id : `${id}-${slot}` }),
          );
          await w.stop();
        }
      },
    );

    it('a task that cannot get a slot fails to start, before DBOS is configured or launched', async () => {
      const e = engine();
      await expect(
        startWorker({
          env: { ...ENV, WORKER_ROLE: 'general', WORKER_MAX_SLOTS: '1' },
          build: () => full,
          engine: e,
          slots: { store: slotStore({ acquire: () => Promise.resolve(undefined) }), waitMs: 0 },
        }),
      ).rejects.toThrow(/no worker slot/);
      expect(e.configure).not.toHaveBeenCalled();
      expect(e.launch).not.toHaveBeenCalled();
    });

    it('without WORKER_MAX_SLOTS there is no lease at all (dev and tests)', async () => {
      const store = slotStore({
        acquire: () => Promise.reject(new Error('must not be called')),
      });
      const w = await startWorker({
        env: { ...ENV, WORKER_ROLE: 'general' },
        build: () => full,
        engine: engine(),
        slots: { store },
      });
      await w.stop();
      expect(store.calls).toEqual([]);
    });

    it('a lost lease stops the engine and the process', async () => {
      const store = slotStore({ renew: () => Promise.resolve(false) });
      const e = engine();
      const exit = vi.fn();
      vi.useFakeTimers();
      try {
        await startWorker({
          env: { ...ENV, WORKER_ROLE: 'general', WORKER_MAX_SLOTS: '4' },
          build: () => full,
          engine: e,
          slots: { store, exit, sweepEveryMs: 3_600_000 },
        });
        await vi.advanceTimersByTimeAsync(11_000);
      } finally {
        vi.useRealTimers();
      }
      expect(e.shutdown).toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
    });

    it('the sweep recovers an orphaned slot under that slot executor id', async () => {
      const recovered: string[][] = [];
      const e = {
        ...engine(),
        recover: vi.fn((ids: string[]) => {
          recovered.push(ids);
          return Promise.resolve(3);
        }),
      };
      let claimed = false;
      const store = slotStore({
        claimOrphan: () => {
          if (claimed) return Promise.resolve(undefined);
          claimed = true;
          return Promise.resolve({ role: 'general', slot: 3, leaseId: 'sweep' });
        },
      });
      vi.useFakeTimers();
      try {
        const w = await startWorker({
          env: { ...ENV, WORKER_ROLE: 'general', WORKER_MAX_SLOTS: '4' },
          build: () => full,
          engine: e,
          slots: { store, sweepEveryMs: 1_000 },
        });
        await vi.advanceTimersByTimeAsync(2_000);
        await w.stop();
      } finally {
        vi.useRealTimers();
      }
      expect(recovered).toEqual([['autopilot-workers-general-3']]);
    });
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
    // The first pass found nothing, so the loop is in its 60 s pause (T-814: no clock needed).
    await vi.waitFor(() => {
      expect(drainOnce).toHaveBeenCalledTimes(1);
    });
    await new Promise<void>((r) => setImmediate(r));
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
    // Each notify lands while the loop is paused after a pass (T-814: wait for the pass, not a clock).
    await vi.waitFor(() => {
      expect(drainOnce).toHaveBeenCalledTimes(1);
    });
    await new Promise<void>((r) => setImmediate(r));
    wake.notify();
    await vi.waitFor(() => {
      expect(drainOnce).toHaveBeenCalledTimes(2);
    });
    await new Promise<void>((r) => setImmediate(r));
    wake.notify();
    await done;
    expect(drainOnce).toHaveBeenCalledTimes(3);
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
  });

  it('a wake that arrives during a pass is kept: the next pause returns at once', async () => {
    vi.useFakeTimers();
    try {
      const wake = createWake();
      const never = new AbortController();
      wake.notify();
      // Kept: this pause returns at once, with no time passing.
      await wake.wait(60_000, never.signal);
      // Consumed: the next wait sleeps its full time, and not a millisecond less.
      let slept = false;
      const next = wake.wait(50, never.signal).then(() => (slept = true));
      await vi.advanceTimersByTimeAsync(49);
      expect(slept).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await next;
      expect(slept).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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

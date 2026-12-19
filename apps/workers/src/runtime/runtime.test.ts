import { OUTBOX_TOPICS, type OutboxTopic } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import type { GmailWorker } from '@autopilot/inbox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotifyDeps } from '../notify/index.js';
import {
  defineWorkflow,
  restrictWorkflowRegistration,
  WorkflowNotAllowedError,
  type WorkflowDefinition,
} from '../workflows/define.js';
import { PRIVACY_TOPICS, WorkerRoleError } from '../workflows/roles.js';
import { UNCONSUMED_TOPICS, workerOutboxHandlers, type WorkerWiring } from './compose.js';
import { roleHandlers, runDrainLoop, startWorker } from './start.js';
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
    matchProfile: def('match.profile'),
    prepareAnswers: def('application.prepare_answers'),
    agentRun: def('agent.run'),
    prepPack: def('coach.prep_pack'),
    ghostTimer: def('application.ghost_timer'),
    billingSync: def('billing.sync'),
    dataExport: def('privacy.export'),
    exportDownloadCleanup: def('privacy.export_download_cleanup'),
    practice: def('coach.practice'),
  },
  notify: {} as NotifyDeps,
  gmail: {} as GmailWorker,
};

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
});

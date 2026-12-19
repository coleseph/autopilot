import { OUTBOX_TOPICS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { OutboxHandlers } from './dispatcher.js';
import {
  executorIdFor,
  handlersForRole,
  PRIVACY_TOPICS,
  topicAllowed,
  workerRoleFromEnv,
  workflowAllowed,
  WorkerRoleError,
} from './roles.js';

const noop = async (): Promise<void> => {};

describe('worker roles (T-510 G11, ADR-0026)', () => {
  it('requires WORKER_ROLE; no default', () => {
    expect(() => workerRoleFromEnv({})).toThrow(WorkerRoleError);
    expect(() => workerRoleFromEnv({ WORKER_ROLE: 'admin' })).toThrow(WorkerRoleError);
    expect(workerRoleFromEnv({ WORKER_ROLE: 'privacy' })).toBe('privacy');
    expect(workerRoleFromEnv({ WORKER_ROLE: 'general' })).toBe('general');
  });

  it('splits every outbox topic between exactly one role', () => {
    for (const topic of OUTBOX_TOPICS)
      expect(topicAllowed('general', topic) !== topicAllowed('privacy', topic), topic).toBe(true);
    for (const topic of PRIVACY_TOPICS) expect(OUTBOX_TOPICS).toContain(topic);
  });

  it('the general role cannot claim an export topic', () => {
    const handlers: OutboxHandlers = { 'workflow.draft': noop, 'workflow.export': noop };
    expect(() => handlersForRole('general', handlers)).toThrow(/workflow\.export/);
  });

  it('the privacy role claims only privacy topics', () => {
    expect(() =>
      handlersForRole('privacy', { 'workflow.export': noop, 'notify.export_ready': noop }),
    ).toThrow(/notify\.export_ready/);
    const ok: OutboxHandlers = {
      'workflow.export': noop,
      'workflow.export_download_cleanup': noop,
    };
    expect(handlersForRole('privacy', ok)).toBe(ok);
  });

  it('refuses an empty handler map', () => {
    expect(() => handlersForRole('privacy', {})).toThrow(WorkerRoleError);
  });

  it('keeps export and deletion workflows on the privacy role', () => {
    for (const name of [
      'account.deletion',
      'privacy.export',
      'privacy.export_download_cleanup',
      'privacy.export.test',
    ]) {
      expect(workflowAllowed('privacy', name), name).toBe(true);
      expect(workflowAllowed('general', name), name).toBe(false);
    }
    expect(workflowAllowed('general', 'application.ghost_timer')).toBe(true);
    expect(workflowAllowed('privacy', 'application.ghost_timer')).toBe(false);
  });

  it('gives each role its own DBOS executor id', () => {
    expect(executorIdFor('general')).not.toBe(executorIdFor('privacy'));
  });
});

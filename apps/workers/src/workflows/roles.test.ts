import { readFileSync } from 'node:fs';
import { OUTBOX_TOPICS, SCHEDULED_JOB_NAMES } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { OutboxHandlers } from './dispatcher.js';
import {
  executorIdFor,
  GMAIL_TOPICS,
  handlersForRole,
  jobAllowed,
  PRIVACY_TOPICS,
  topicAllowed,
  workerRoleFromEnv,
  workflowAllowed,
  WorkerRole,
  WorkerRoleError,
} from './roles.js';

const ROLES = WorkerRole.options;
const owners = (allowed: (role: WorkerRole) => boolean): WorkerRole[] => ROLES.filter(allowed);

const noop = async (): Promise<void> => {};

describe('worker roles (T-510 G11, ADR-0026)', () => {
  it("the autopilot_gmail outbox policy names exactly the gmail role's topics (CO-28)", () => {
    const sql = readFileSync(
      new URL('../../../../packages/db/migrations/0089_co28_gmail_group.sql', import.meta.url),
      'utf8',
    );
    const policy = /CREATE POLICY "outbox_drain_gmail"[\s\S]*?;\n/.exec(sql)?.[0] ?? '';
    const lists = [...policy.matchAll(/topic IN \(([^)]*)\)/g)].map((m) =>
      [...(m[1] ?? '').matchAll(/'([^']+)'/g)].map((t) => t[1]).sort(),
    );
    // USING and WITH CHECK both carry the list.
    expect(lists).toHaveLength(2);
    const handlers: OutboxHandlers = Object.fromEntries(GMAIL_TOPICS.map((t) => [t, noop]));
    const served = Object.keys(handlersForRole('gmail', handlers)).sort();
    for (const l of lists) expect(l).toEqual(served);
    expect(served).toEqual([...GMAIL_TOPICS].sort());
  });

  it('requires WORKER_ROLE; no default', () => {
    expect(() => workerRoleFromEnv({})).toThrow(WorkerRoleError);
    expect(() => workerRoleFromEnv({ WORKER_ROLE: 'admin' })).toThrow(WorkerRoleError);
    expect(workerRoleFromEnv({ WORKER_ROLE: 'privacy' })).toBe('privacy');
    expect(workerRoleFromEnv({ WORKER_ROLE: 'general' })).toBe('general');
    expect(workerRoleFromEnv({ WORKER_ROLE: 'gmail' })).toBe('gmail');
  });

  it('splits every outbox topic and scheduled job between exactly one role', () => {
    for (const topic of OUTBOX_TOPICS)
      expect(
        owners((r) => topicAllowed(r, topic)),
        topic,
      ).toHaveLength(1);
    for (const job of SCHEDULED_JOB_NAMES)
      expect(
        owners((r) => jobAllowed(r, job)),
        job,
      ).toHaveLength(1);
    for (const topic of [...PRIVACY_TOPICS, ...GMAIL_TOPICS])
      expect(OUTBOX_TOPICS).toContain(topic);
  });

  it('only the gmail role claims the Gmail topics and runs the Gmail poll (CO-18)', () => {
    for (const topic of GMAIL_TOPICS)
      expect(owners((r) => topicAllowed(r, topic))).toEqual(['gmail']);
    expect(owners((r) => jobAllowed(r, 'inbox.gmail_poll'))).toEqual(['gmail']);
    expect(() =>
      handlersForRole('general', { 'workflow.draft': noop, 'gmail.sync': noop }),
    ).toThrow(/gmail\.sync/);
    expect(() => handlersForRole('gmail', { 'gmail.sync': noop, 'workflow.draft': noop })).toThrow(
      /workflow\.draft/,
    );
    const ok: OutboxHandlers = { 'gmail.sync': noop, 'gmail.undo': noop, 'gmail.disconnect': noop };
    expect(handlersForRole('gmail', ok)).toBe(ok);
    for (const name of ['gmail.sync', 'inbox.gmail_poll'])
      expect(
        owners((r) => workflowAllowed(r, name)),
        name,
      ).toEqual(['gmail']);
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
      expect(
        owners((r) => workflowAllowed(r, name)),
        name,
      ).toEqual(['privacy']);
    }
    expect(workflowAllowed('general', 'application.ghost_timer')).toBe(true);
    expect(workflowAllowed('privacy', 'application.ghost_timer')).toBe(false);
  });

  it('T-969: only the privacy role sends in-app applications, because the answers need the user key', () => {
    expect(PRIVACY_TOPICS).toContain('workflow.deliver_in_app');
    expect(() => handlersForRole('general', { 'workflow.deliver_in_app': noop })).toThrow(
      /workflow\.deliver_in_app/,
    );
    expect(owners((r) => workflowAllowed(r, 'in_app.deliver'))).toEqual(['privacy']);
  });

  it('gives each role its own DBOS executor id', () => {
    expect(new Set(ROLES.map(executorIdFor)).size).toBe(ROLES.length);
  });

  it('T-950 the crawl role claims no topic, registers no workflow and runs no scheduled job', () => {
    expect(ROLES).toContain('crawl');
    expect(workerRoleFromEnv({ WORKER_ROLE: 'crawl' })).toBe('crawl');
    for (const topic of OUTBOX_TOPICS) expect(topicAllowed('crawl', topic), topic).toBe(false);
    for (const name of ['application.ghost_timer', 'account.deletion', 'gmail.sync'])
      expect(workflowAllowed('crawl', name), name).toBe(false);
    for (const job of SCHEDULED_JOB_NAMES) expect(jobAllowed('crawl', job), job).toBe(false);
    expect(handlersForRole('crawl', {})).toEqual({});
    // Every other role still needs a handler, and the crawl role takes none.
    expect(() => handlersForRole('general', {})).toThrow(WorkerRoleError);
    expect(() => handlersForRole('crawl', { 'gmail.sync': noop })).toThrow(/gmail\.sync/);
  });
});

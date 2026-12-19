/**
 * Worker roles (T-510 G11, ADR-0026). One `apps/workers` image runs as two ECS services:
 *
 * - `general`: everything that parses hostile input (email, crawled pages, ATS forms). Its task
 *   role holds no data-key statement, so it can never unwrap a user's DEK.
 * - `privacy`: data export, export-download cleanup and account deletion. Its task role
 *   (`PrivacyWorkers`) is the only worker role with `EnvelopeKeysUnwrapOnly`.
 *
 * `drainOutboxOnce` claims only the topics it has handlers for, so the handler map is the topic
 * allow-list. `handlersForRole` refuses a map that strays outside the role, and each role uses its
 * own DBOS executor id so neither service recovers the other's workflows.
 */
import type { OutboxTopic } from '@autopilot/contracts';
import { z } from 'zod';
import type { OutboxHandlers } from './dispatcher.js';

export const WorkerRole = z.enum(['general', 'privacy']);
export type WorkerRole = z.infer<typeof WorkerRole>;

/** Outbox topics only the privacy service may claim. */
export const PRIVACY_TOPICS = [
  'workflow.export',
  'workflow.export_download_cleanup',
] as const satisfies readonly OutboxTopic[];

/** Workflow name prefixes only the privacy service may register (account deletion, exports). */
export const PRIVACY_WORKFLOW_PREFIXES = ['account.deletion', 'privacy.'] as const;

const isPrivacyTopic = (topic: string): boolean =>
  (PRIVACY_TOPICS as readonly string[]).includes(topic);

export class WorkerRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerRoleError';
  }
}

/**
 * Reads `WORKER_ROLE`. There is no default: a task started without it fails at boot rather than
 * guessing which topics to drain (default deny).
 */
export function workerRoleFromEnv(env: Readonly<Record<string, string | undefined>>): WorkerRole {
  const parsed = WorkerRole.safeParse(env['WORKER_ROLE']);
  if (!parsed.success) throw new WorkerRoleError('WORKER_ROLE must be "general" or "privacy"');
  return parsed.data;
}

/** True when `role` may claim `topic`. */
export function topicAllowed(role: WorkerRole, topic: OutboxTopic): boolean {
  return role === 'privacy' ? isPrivacyTopic(topic) : !isPrivacyTopic(topic);
}

/** True when `role` may register the workflow called `name`. */
export function workflowAllowed(role: WorkerRole, name: string): boolean {
  const privacy = PRIVACY_WORKFLOW_PREFIXES.some((p) => name === p || name.startsWith(p));
  return role === 'privacy' ? privacy : !privacy;
}

/**
 * Returns `handlers` unchanged when every topic belongs to `role`; throws otherwise. Pass the
 * result to `drainOutboxOnce`, which claims exactly these topics.
 */
export function handlersForRole(role: WorkerRole, handlers: OutboxHandlers): OutboxHandlers {
  const stray = (Object.keys(handlers) as OutboxTopic[]).filter((t) => !topicAllowed(role, t));
  if (stray.length > 0)
    throw new WorkerRoleError(`topics not allowed for the ${role} role: ${stray.join(', ')}`);
  if (Object.keys(handlers).length === 0)
    throw new WorkerRoleError(`no outbox handlers for the ${role} role`);
  return handlers;
}

/** DBOS executor id for a role, so a service recovers only workflows it registered. */
export const executorIdFor = (role: WorkerRole): string => `autopilot-workers-${role}`;
